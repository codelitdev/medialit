import { createHash, scryptSync } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { freshCredentials, SignInRequiredError } from "@medialit/auth";
import {
    HttpRemote,
    normalizeFolder,
    SyncEngine,
    type Activity,
    type FileIssue,
    type SyncResult,
    type SyncStatus,
} from "@medialit/sync-core";
import { configDir, credentialStore } from "./credentials";
import { resolveEndpoint } from "./session";

export interface SyncFlags {
    endpoint?: string;
    json?: boolean;
    once?: boolean;
    /** The MediaLit folder to sync with; the whole app by default. */
    dir?: string;
    ignore?: string[];
}

const VERBS: Record<Activity["kind"], string> = {
    upload: "uploaded",
    replace: "updated in MediaLit",
    download: "downloaded",
    "move-remote": "moved in MediaLit",
    "move-local": "moved here",
    "trash-remote": "moved to MediaLit's trash",
    "trash-local": "moved to the sync trash",
    conflict: "kept both copies",
};

export function describeActivity(item: Activity): string {
    const from = item.from ? ` (was ${item.from})` : "";
    return `${VERBS[item.kind] ?? item.kind}: ${item.path}${from}`;
}

export function summarize(result: SyncResult): string {
    const failed = result.issues.length
        ? ` ${result.issues.length} ${result.issues.length === 1 ? "file" : "files"} not synced; see above.`
        : "";
    if (!result.activity.length) {
        if (result.pending) {
            return `Nothing to copy yet; some files are still being written.${failed}`;
        }
        return failed ? failed.trim() : "Already in sync.";
    }
    const counts = new Map<string, number>();
    for (const item of result.activity) {
        counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
    const parts = [...counts].map(
        ([kind, n]) => `${n} ${VERBS[kind as Activity["kind"]] ?? kind}`,
    );
    return `Done: ${parts.join(", ")}.${failed}`;
}

/**
 * Where a sync keeps its index and trash: one folder per server, app and
 * pair of folders, so syncing two folders never mixes their state.
 */
export function stateDir(scope: string): string {
    const id = createHash("sha256").update(scope).digest("hex").slice(0, 16);
    return join(configDir(), "sync", id);
}

async function remoteFor(endpoint: string) {
    if (process.env.MEDIALIT_API_KEY) {
        const apiKey = process.env.MEDIALIT_API_KEY;
        return {
            remote: new HttpRemote({ endpoint, auth: { apiKey } }),
            // The key decides the app, so the key stands in for the app ID,
            // through a slow derivation since the result is kept on disk.
            account: `key:${scryptSync(apiKey, "medialit-sync", 16).toString("hex")}`,
        };
    }
    let appId: string | undefined;
    try {
        appId = (await freshCredentials(credentialStore(), endpoint)).appId;
    } catch (err) {
        if (err instanceof SignInRequiredError) {
            throw new Error(
                err.reason === "expired"
                    ? "Your login has expired. Run `medialit login` again."
                    : `Not logged in to ${endpoint}. Run \`medialit login\` first.`,
            );
        }
        throw err;
    }
    return {
        remote: new HttpRemote({
            endpoint,
            auth: {
                accessToken: async () => {
                    const { accessToken } = await freshCredentials(
                        credentialStore(),
                        endpoint,
                    );
                    if (!accessToken) {
                        throw new Error(
                            "Your login has expired. Run `medialit login` again.",
                        );
                    }
                    return accessToken;
                },
            },
        }),
        account: `app:${appId ?? ""}`,
    };
}

export async function sync(args: string[], flags: SyncFlags): Promise<void> {
    if (args.length !== 1) {
        throw new Error(
            "Give one folder to sync: `medialit sync <folder>`. Add --once to sync once and exit.",
        );
    }
    const root = resolve(args[0]);
    if (!(await stat(root).catch(() => null))?.isDirectory()) {
        throw new Error(`Not a folder: ${root}`);
    }
    const remoteFolder = normalizeFolder(flags.dir ?? "/");
    const endpoint = await resolveEndpoint(flags.endpoint);
    const { remote, account } = await remoteFor(endpoint);
    const scope = [endpoint, account, root, remoteFolder.toLowerCase()].join(
        "\n",
    );
    const state = stateDir(scope);
    await mkdir(state, { recursive: true });
    const indexFile = join(state, "index.db");

    const engine = new SyncEngine({
        root,
        remote,
        indexFile,
        scope,
        remoteFolder,
        deviceName: hostname(),
        ignore: flags.ignore,
        watch: !flags.once,
    });

    const print = (event: string, data: object, human: string) => {
        if (flags.json) console.log(JSON.stringify({ event, ...data }));
        else console.log(human);
    };
    const warn = (event: string, data: object, human: string) => {
        if (flags.json) console.log(JSON.stringify({ event, ...data }));
        else console.error(human);
    };
    engine.on("activity", (item) =>
        print("activity", item, describeActivity(item)),
    );
    engine.on("issue", (issue: FileIssue) =>
        warn("issue", issue, `not synced: ${issue.path}: ${issue.message}`),
    );
    const trashDir = join(dirname(indexFile), "trash");
    if (!flags.json) {
        console.error(
            `Syncing ${root} with ${remoteFolder === "/" ? "the whole app" : remoteFolder} on ${endpoint}.`,
        );
        console.error(
            `Files deleted in MediaLit are moved to ${trashDir}, not deleted.`,
        );
    }

    if (flags.once) {
        try {
            const result = await engine.syncOnce();
            print(
                "done",
                {
                    activity: result.activity.length,
                    issues: result.issues.length,
                    pending: result.pending,
                },
                summarize(result),
            );
            if (result.issues.length) process.exitCode = 1;
        } finally {
            await engine.stop();
        }
        return;
    }

    let last = "";
    engine.on("status", (status: SyncStatus) => {
        const line = describeStatus(status);
        if (!line || line === last) return;
        last = line;
        warn("status", status, line);
    });
    engine.start();
    await new Promise<void>((done) => {
        const stop = () => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            if (!flags.json) console.error("Stopping…");
            engine.stop().then(done, done);
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
    });
}

function describeStatus(status: SyncStatus): string | null {
    switch (status.state) {
        case "idle":
            // The engine reports idle as it starts, before its first round.
            return status.lastSyncedAt
                ? "Up to date. Watching for changes (Ctrl+C to stop)."
                : null;
        case "offline":
            return `Offline (${status.message}). Retrying at ${status.retryAt.toLocaleTimeString()}.`;
        case "error":
            return `error: ${status.message}`;
        default:
            return null;
    }
}
