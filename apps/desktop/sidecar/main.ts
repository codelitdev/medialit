/**
 * The sync sidecar. The desktop shell starts it and talks to it with one JSON
 * message per line: commands on stdin, state and requests on stdout. It holds
 * the sign-in (tokens in the OS keychain), the settings and the sync engine.
 * The shell does what only the OS can: open URLs, the recycle bin or Trash,
 * notifications, the tray.
 *
 *   medialit-sync --data-dir <app data folder>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import {
    accountEmail,
    freshCredentials,
    keychainStore,
    normalizeEndpoint,
    signIn,
    signOut,
    SignInRequiredError,
} from "@medialit/auth";
import {
    HttpRemote,
    SyncEngine,
    type Activity,
    type FileIssue,
    type SyncPreview,
    type SyncStatus,
} from "@medialit/sync-core";
import {
    DEFAULT_ENDPOINT,
    PROTOCOL_VERSION,
    type Account,
    type Command,
    type DesktopState,
    type Settings,
    type SidecarMessage,
} from "./protocol";

const KEYCHAIN_SERVICE = "MediaLit Desktop";
const MAX_ACTIVITY = 20;

const dataDir = argValue("--data-dir");
if (!dataDir) {
    process.stderr.write("Usage: medialit-sync --data-dir <folder>\n");
    process.exit(2);
}
await mkdir(dataDir, { recursive: true });

const settingsFile = join(dataDir, "settings.json");
const store = keychainStore({
    service: KEYCHAIN_SERVICE,
    metadataPath: join(dataDir, "account.json"),
});

let settings: Settings = await loadSettings();
let account: Account | null = null;
let engine: SyncEngine | null = null;
let status: DesktopState["status"] = { state: "signed-out" };
let activity: (Activity & { at: string })[] = [];
let issues: FileIssue[] = [];
let preview: SyncPreview | null = null;
let busy: string | null = null;
let lastError: string | null = null;
const pendingRequests = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void }
>();
let nextRequestId = 1;

function argValue(name: string): string | undefined {
    const index = process.argv.indexOf(name);
    return index === -1 ? undefined : process.argv[index + 1];
}

function send(message: SidecarMessage): void {
    process.stdout.write(JSON.stringify(message) + "\n");
}

function publish(): void {
    send({
        type: "state",
        state: {
            protocol: PROTOCOL_VERSION,
            account,
            settings,
            status,
            activity,
            issues: issues.slice(-50),
            preview,
            busy,
            error: lastError,
        },
    });
}

async function loadSettings(): Promise<Settings> {
    const defaults: Settings = {
        endpoint: DEFAULT_ENDPOINT,
        localFolder: null,
        remoteFolder: "/",
        ignore: [],
        paused: false,
        firstSyncDone: false,
        // Apps started from the Finder or at login on macOS have neither
        // variable; the host name there ends in ".local".
        deviceName:
            process.env.COMPUTERNAME ||
            process.env.HOSTNAME ||
            hostname().replace(/\.local$/, "") ||
            "This computer",
    };
    try {
        return {
            ...defaults,
            ...JSON.parse(await readFile(settingsFile, "utf8")),
        };
    } catch {
        return defaults;
    }
}

async function saveSettings(): Promise<void> {
    await writeFile(settingsFile, JSON.stringify(settings, null, 2));
}

/** Asks the shell to do something only the OS can, and waits for it. */
function request(kind: "trash", path: string): Promise<void> {
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
        pendingRequests.set(id, { resolve, reject });
        send({ type: "request", id, kind, path });
    });
}

async function loadAccount(): Promise<void> {
    const credentials = await store.load();
    const endpoint = credentials.current;
    const server = endpoint ? credentials.servers[endpoint] : undefined;
    account =
        endpoint && server?.refreshToken
            ? {
                  endpoint,
                  email: server.email ?? null,
                  appId: server.appId ?? null,
                  dashboardUrl: dashboardFor(endpoint),
              }
            : null;
    if (account && !account.email) void fillEmail(account);
}

/** Some sign-ins don't carry the email: ask the server, for display only. */
async function fillEmail(target: Account): Promise<void> {
    const email = await accountEmail(store, target.endpoint);
    if (email && account === target) {
        account = { ...target, email };
        publish();
    }
}

/** The web app for an API: api.example.com → app.example.com. */
function dashboardFor(endpoint: string): string {
    const url = new URL(endpoint);
    if (url.hostname.startsWith("api.")) {
        url.hostname = "app." + url.hostname.slice(4);
        return url.origin;
    }
    return settings.dashboardUrl || url.origin;
}

/** `report: false` for a one-off engine whose status and activity are not
 * the app's, such as the one that previews the first sync. */
function makeEngine(report = true): SyncEngine {
    if (!account || !settings.localFolder) {
        throw new Error("Sign in and choose a folder first");
    }
    const endpoint = account.endpoint;
    const remote = new HttpRemote({
        endpoint,
        auth: {
            accessToken: async () => {
                const { accessToken } = await freshCredentials(store, endpoint);
                if (!accessToken)
                    throw new Error("Sign in again to keep syncing.");
                return accessToken;
            },
        },
    });
    const created = new SyncEngine({
        root: settings.localFolder,
        remote,
        indexFile: join(dataDir!, "index.db"),
        // The index starts over if any of these change.
        scope: [endpoint, account.appId ?? "", settings.localFolder].join("\n"),
        remoteFolder: settings.remoteFolder,
        deviceName: settings.deviceName,
        ignore: settings.ignore,
        moveToTrash: (absolutePath) => request("trash", absolutePath),
    });
    if (!report) return created;
    created.on("status", (next: SyncStatus) => {
        status = next;
        if (
            next.state === "error" &&
            /sign in|signed out|expired/i.test(next.message)
        ) {
            status = { state: "signed-out" };
        }
        publish();
    });
    created.on("activity", (item) => {
        activity = [
            { ...item, at: new Date().toISOString() },
            ...activity,
        ].slice(0, MAX_ACTIVITY);
        if (item.kind === "conflict") {
            send({
                type: "notify",
                title: "Both copies kept",
                body: `${item.from ?? item.path} changed here and in MediaLit. Your copy is now ${item.path}.`,
            });
        }
    });
    // Each round reports every file it could not sync, so one that has
    // since synced, been renamed or been deleted drops off the list.
    created.on("issues", (list) => {
        issues = list.slice(0, 200);
        publish();
    });
    return created;
}

async function stopEngine(): Promise<void> {
    const running = engine;
    engine = null;
    await running?.stop();
}

async function startEngine(): Promise<void> {
    await stopEngine();
    if (!account) {
        status = { state: "signed-out" };
        return;
    }
    if (!settings.localFolder || !settings.firstSyncDone) {
        status = { state: "setup" };
        return;
    }
    engine = makeEngine();
    engine.start();
    if (settings.paused) engine.pause();
}

async function handle(command: Command): Promise<unknown> {
    switch (command.cmd) {
        case "state":
            return null;
        case "signIn": {
            const endpoint = normalizeEndpoint(
                command.endpoint || DEFAULT_ENDPOINT,
            );
            busy = "Waiting for you to sign in in your browser…";
            publish();
            try {
                await signIn(store, endpoint, {
                    client: {
                        clientName: "MediaLit Desktop",
                        returnTo: "the MediaLit app",
                    },
                    openUrl: (url) => send({ type: "openUrl", url }),
                });
            } finally {
                busy = null;
            }
            if (settings.endpoint !== endpoint) {
                settings = { ...settings, endpoint, firstSyncDone: false };
            }
            await saveSettings();
            await loadAccount();
            await startEngine();
            return null;
        }
        case "signOut": {
            await stopEngine();
            if (account) await signOut(store, account.endpoint);
            settings = { ...settings, firstSyncDone: false };
            await saveSettings();
            account = null;
            preview = null;
            activity = [];
            issues = [];
            status = { state: "signed-out" };
            return null;
        }
        case "configure": {
            const next = { ...settings, ...command.settings };
            const moved =
                next.localFolder !== settings.localFolder ||
                next.remoteFolder !== settings.remoteFolder;
            settings = moved ? { ...next, firstSyncDone: false } : next;
            await saveSettings();
            if (moved) preview = null;
            await startEngine();
            return null;
        }
        case "preview": {
            await stopEngine();
            busy = "Comparing your folder with MediaLit…";
            publish();
            try {
                await mkdir(settings.localFolder ?? "", { recursive: true });
                const once = makeEngine(false);
                try {
                    preview = await once.preview();
                } finally {
                    await once.stop();
                }
            } finally {
                busy = null;
            }
            return preview;
        }
        case "start": {
            settings = { ...settings, firstSyncDone: true, paused: false };
            await saveSettings();
            preview = null;
            await startEngine();
            return null;
        }
        case "pause":
            settings = { ...settings, paused: true };
            await saveSettings();
            engine?.pause();
            if (!engine) status = { state: "paused" };
            return null;
        case "resume":
            settings = { ...settings, paused: false };
            await saveSettings();
            if (engine) engine.resume();
            else await startEngine();
            return null;
        case "syncNow":
            engine?.syncSoon();
            return null;
        case "reply": {
            const pending = pendingRequests.get(command.id);
            pendingRequests.delete(command.id);
            if (command.ok) pending?.resolve();
            else
                pending?.reject(
                    new Error(command.error || "The shell could not do it"),
                );
            return null;
        }
        case "quit":
            await stopEngine();
            process.exit(0);
    }
}

async function onLine(line: string): Promise<void> {
    if (!line.trim()) return;
    let command: Command;
    try {
        command = JSON.parse(line);
    } catch {
        return;
    }
    const id = "id" in command ? command.id : undefined;
    try {
        const data = await handle(command);
        lastError = null;
        if (command.cmd !== "reply" && id !== undefined) {
            send({ type: "result", id, ok: true, data });
        }
    } catch (error) {
        const message =
            error instanceof SignInRequiredError
                ? "Sign in again to keep syncing."
                : error instanceof Error
                  ? error.message
                  : String(error);
        lastError = message;
        if (command.cmd !== "reply" && id !== undefined) {
            send({ type: "result", id, ok: false, error: message });
        }
    }
    if (command.cmd !== "reply") publish();
}

await loadAccount();
await startEngine().catch((error) => {
    lastError = error instanceof Error ? error.message : String(error);
});
publish();

// Commands run one at a time, except replies, which a running command may be
// waiting for.
let queue = Promise.resolve();
for await (const line of console) {
    let command: { cmd?: string } = {};
    try {
        command = JSON.parse(line);
    } catch {
        continue;
    }
    if (command.cmd === "reply") {
        void onLine(line);
    } else {
        queue = queue.then(() => onLine(line));
    }
}
// The shell closed our stdin: it is gone. Finish what it asked first.
await queue;
await stopEngine();
process.exit(0);
