import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { lookup } from "mime-types";
import { uploadFile, type UploadedMedia } from "@medialit/uploader";
import type {
    HlsRendition,
    MediaSettings,
    MediaSettingsUpdate,
    SealOptions,
    VideoStreaming,
    WebhookEndpoint,
    WebhookEvent,
} from "medialit";
import { signIn, signOut } from "@medialit/auth";
import { credentialStore, loadCredentials } from "./credentials";
import { getClient, resolveEndpoint } from "./session";

export interface Flags {
    endpoint?: string;
    json?: boolean;
    public?: boolean;
    private?: boolean;
    caption?: string;
    group?: string;
    path?: string;
    dir?: string;
    temp?: boolean;
    yes?: boolean;
    page?: string;
    limit?: string;
    browser?: boolean;
    url?: string;
    events?: string;
    enable?: boolean;
    disable?: boolean;
    videoStreaming?: string;
    hlsRenditions?: string;
    webp?: string;
    webpQuality?: string;
    captions?: string;
    replace?: string;
    name?: string;
    ifVersion?: string;
}

export async function login(flags: Flags): Promise<void> {
    const endpoint = await resolveEndpoint(flags.endpoint);
    const tokens = await signIn(credentialStore(), endpoint, {
        openUrl: (url) => {
            log(`Opening your browser to log in to ${endpoint}.`);
            log(`If it doesn't open, visit:\n\n  ${url}\n`);
            if (flags.browser !== false) openBrowser(url);
        },
    });

    output(flags, { endpoint, email: tokens.email, appId: tokens.appId }, () =>
        [
            `Logged in${tokens.email ? ` as ${tokens.email}` : ""}.`,
            tokens.appId ? `Uploads go to app ${tokens.appId}.` : "",
            "Run `medialit login` again to choose a different app.",
        ]
            .filter(Boolean)
            .join("\n"),
    );
}

export async function logout(flags: Flags): Promise<void> {
    const endpoint = await resolveEndpoint(flags.endpoint);
    await signOut(credentialStore(), endpoint);
    output(flags, { endpoint }, () => `Logged out of ${endpoint}.`);
}

export async function whoami(flags: Flags): Promise<void> {
    const { client, endpoint } = await getClient(flags.endpoint);
    const server = (await loadCredentials()).servers[endpoint];
    const usingApiKey = !!process.env.MEDIALIT_API_KEY;
    const [stats, count] = await Promise.all([
        client.getStats(),
        client.getCount(),
    ]);
    const info = {
        endpoint,
        auth: usingApiKey ? "api-key" : "login",
        email: usingApiKey ? undefined : server?.email,
        appId: usingApiKey ? undefined : server?.appId,
        files: count,
        storage: stats.storage,
        maxStorage: stats.maxStorage,
        processingMinutes: stats.processingMinutes,
    };
    output(flags, info, () =>
        [
            `Server:  ${endpoint}`,
            usingApiKey
                ? "Using:   MEDIALIT_API_KEY"
                : `Account: ${info.email || "unknown"}`,
            info.appId ? `App:     ${info.appId}` : "",
            `Files:   ${count}`,
            `Storage: ${formatBytes(stats.storage)} of ${formatBytes(stats.maxStorage)}`,
            stats.processingMinutes
                ? `Video minutes this month: ${stats.processingMinutes.used}${
                      stats.processingMinutes.allowed === null
                          ? " (no limit)"
                          : ` of ${stats.processingMinutes.allowed}`
                  }`
                : "",
        ]
            .filter(Boolean)
            .join("\n"),
    );
}

const VIDEO_STREAMING: readonly VideoStreaming[] = ["off", "hls", "mp4"];

/** `--video-streaming`, `--captions` and `--webp` on upload and seal override the
 * app's settings for these files only. Checked here, not only by the server, so `upload`
 * refuses a bad value before sending any file. */
export function sealOptions(flags: Flags): SealOptions {
    const processing: NonNullable<SealOptions["processing"]> = {};
    if (flags.videoStreaming !== undefined) {
        const value = flags.videoStreaming
            .trim()
            .toLowerCase() as VideoStreaming;
        if (!VIDEO_STREAMING.includes(value)) {
            throw new Error("--video-streaming must be off, hls or mp4.");
        }
        processing.videoStreaming = value;
    }
    if (flags.captions !== undefined) {
        processing.generateCaptions = onOff(flags.captions, "--captions");
    }
    if (flags.webp !== undefined) {
        processing.useWebP = onOff(flags.webp, "--webp");
    }
    return Object.keys(processing).length > 0 ? { processing } : {};
}

export async function upload(paths: string[], flags: Flags): Promise<void> {
    const options = sealOptions(flags);
    if (flags.temp && options.processing) {
        throw new Error(
            "--video-streaming, --captions and --webp apply when a file is sealed. Pass them to `medialit seal` instead of using --temp.",
        );
    }
    if (!paths.length) throw new Error("Pass at least one file to upload.");
    if (flags.replace !== undefined) checkReplaceFlags(paths, flags);
    if (flags.ifVersion !== undefined && flags.replace === undefined) {
        throw new Error(
            "--if-version applies to upload with --replace, update and rm.",
        );
    }
    const replacesVersion = versionFlag(flags);
    if (flags.path !== undefined && flags.dir !== undefined) {
        throw new Error("Pass --path or --dir, not both.");
    }
    if (flags.path !== undefined && paths.length > 1) {
        throw new Error(
            "--path names one file. To upload several into a folder, use --dir.",
        );
    }
    if (
        flags.group !== undefined &&
        (flags.path !== undefined || flags.dir !== undefined)
    ) {
        throw new Error(
            "--path and --dir set the files' group. Leave out --group.",
        );
    }
    const { client, endpoint } = await getClient(flags.endpoint);
    const results: UploadedMedia[] = [];

    for (const path of paths) {
        const info = await stat(path).catch(() => null);
        if (!info?.isFile()) throw new Error(`${path} is not a file`);

        const target = uploadTarget(basename(path), flags);
        const fileName = target.fileName;
        const replaces = flags.replace;
        const media = await uploadFile(createReadStream(path), {
            getSignature: async () => ({
                signature: await client.getSignature(
                    replaces ? { replaces } : { group: target.group },
                ),
                endpoint,
            }),
            fileName,
            mimeType: lookup(fileName) || undefined,
            access: flags.public ? "public" : "private",
            caption: flags.caption,
            uniquePath: target.uniquePath,
            replaces,
            replacesVersion,
            // Chunks let a dropped connection resume instead of restarting.
            chunkSize: 8 * 1024 * 1024,
            onProgress: ({ percentage }) =>
                progress(`${fileName}  ${Math.floor(percentage)}%`),
        });
        progress("");

        const kept = flags.temp
            ? media
            : ((await client.seal(
                  media.mediaId,
                  options,
              )) as unknown as UploadedMedia);
        results.push(kept);
        if (!flags.json) {
            log(`${displayName(kept)}  ${kept.mediaId}`);
            console.log(kept.file);
        }
    }

    if (flags.json) console.log(JSON.stringify(results, null, 2));
    else if (flags.temp) {
        log(
            "\nThese uploads are temporary. Seal them with `medialit seal <id>` or they are deleted after 24 hours.",
        );
    }
}

/** `--if-version <n>`: the version a write needs the file to still have. */
export function versionFlag(flags: Flags): number | undefined {
    if (flags.ifVersion === undefined) return undefined;
    const text = flags.ifVersion.trim();
    if (!/^[1-9][0-9]{0,8}$/.test(text)) {
        throw new Error(
            "--if-version takes a file's version, a whole number from 1.",
        );
    }
    return Number(text);
}

/** `--replace <id>` replaces one file's content, which keeps its ID, URL,
 * path, caption and access, so the flags that set those don't apply. */
export function checkReplaceFlags(paths: string[], flags: Flags): void {
    if (!flags.replace?.trim()) {
        throw new Error("--replace takes the ID of the file to replace.");
    }
    if (paths.length !== 1) {
        throw new Error("--replace replaces one file. Pass one file.");
    }
    const conflicting = (
        [
            ["--path", flags.path],
            ["--dir", flags.dir],
            ["--group", flags.group],
            ["--caption", flags.caption],
            ["--public", flags.public],
        ] as const
    ).find(([, value]) => value !== undefined && value !== false);
    if (conflicting) {
        throw new Error(
            `${conflicting[0]} doesn't apply with --replace: the file keeps its path, caption and access. Change them with \`medialit update\`.`,
        );
    }
}

/**
 * Where `upload` puts a file. `--path photos/beach.jpg` uploads it as
 * `beach.jpg` in group `/photos`, and `--dir photos` keeps its own name in
 * group `photos`; both ask for a unique path. The server normalizes and
 * checks the folder and name.
 */
export function uploadTarget(
    localName: string,
    flags: Flags,
): { group?: string; fileName: string; uniquePath: boolean } {
    if (flags.path !== undefined) {
        const path = flags.path.replace(/\\/g, "/");
        const slash = path.lastIndexOf("/");
        const fileName = path.slice(slash + 1);
        if (!fileName) {
            throw new Error(
                "--path must end with a file name, such as photos/beach.jpg.",
            );
        }
        return {
            group: slash > 0 ? path.slice(0, slash) : "/",
            fileName,
            uniquePath: true,
        };
    }
    if (flags.dir !== undefined) {
        return { group: flags.dir, fileName: localName, uniquePath: true };
    }
    return { group: flags.group, fileName: localName, uniquePath: false };
}

/** A unique-path file shows as its path, such as `/photos/beach.jpg`. */
function displayName(m: {
    uniquePath?: boolean;
    group?: string;
    originalFileName: string;
}): string {
    if (!m.uniquePath) return m.originalFileName;
    const group = m.group && m.group !== "/" ? m.group : "";
    return `${group}/${m.originalFileName}`;
}

export async function list(flags: Flags): Promise<void> {
    const { client } = await getClient(flags.endpoint);
    const access = flags.public
        ? "public"
        : flags.private
          ? "private"
          : undefined;
    const media = (await client.list(
        Number(flags.page || 1),
        Number(flags.limit || 20),
        {
            access,
            group: flags.group,
            ...(flags.dir !== undefined ? { folder: flags.dir } : {}),
        },
    )) as unknown as UploadedMedia[];

    output(flags, media, () =>
        media.length
            ? table(
                  media.map((m) => [
                      m.mediaId,
                      m.access,
                      formatBytes(m.size),
                      displayName(m),
                  ]),
              )
            : "No files.",
    );
}

/** Browses one folder: the folders in it, then the files directly in it. */
export async function folders(args: string[], flags: Flags): Promise<void> {
    const { client } = await getClient(flags.endpoint);
    const at = args[0] ?? flags.dir ?? "/";
    const [listing, files] = await Promise.all([
        client.folders(at),
        client.list(Number(flags.page || 1), Number(flags.limit || 20), {
            folder: at,
            subfolders: false,
        }) as unknown as Promise<UploadedMedia[]>,
    ]);
    output(flags, { ...listing, files }, () => {
        const parts: string[] = [listing.folder];
        if (listing.folders.length) {
            parts.push(
                table(
                    listing.folders.map((folder) => [
                        `${folder.name}/`,
                        `${folder.files} ${folder.files === 1 ? "file" : "files"}`,
                        formatBytes(folder.size),
                    ]),
                ),
            );
        }
        if (files.length) {
            parts.push(
                table(
                    files.map((m) => [
                        m.mediaId,
                        m.access,
                        formatBytes(m.size),
                        m.originalFileName,
                    ]),
                ),
            );
        }
        if (parts.length === 1) parts.push("Empty.");
        return parts.join("\n\n");
    });
}

export async function get(ids: string[], flags: Flags): Promise<void> {
    const { client } = await getClient(flags.endpoint);
    const media = (await client.get(
        requireId(ids),
    )) as unknown as UploadedMedia;
    output(flags, media, () => media.file);
    if (!flags.json) {
        const note = captionsNote(media);
        if (note) log(note);
    }
}

/** A line about the file's captions, or null when it has none. On stderr,
 * so `medialit get` still prints only the URL to stdout. */
export function captionsNote(media: unknown): string | null {
    const captions = (
        media as {
            derivatives?: Record<
                string,
                | {
                      status?: string;
                      url?: string;
                      language?: string;
                      error?: string;
                  }
                | undefined
            >;
        }
    ).derivatives?.captions;
    if (!captions) return null;
    if (captions.status === "ready" && captions.url) {
        return `Captions (${captions.language ?? "unknown language"}): ${captions.url}`;
    }
    if (captions.status === "failed") {
        return `Captions failed: ${captions.error ?? "unknown error"}`;
    }
    return `Captions: ${captions.status ?? "unknown"}`;
}

export async function seal(ids: string[], flags: Flags): Promise<void> {
    const { client } = await getClient(flags.endpoint);
    const media = (await client.seal(
        requireId(ids),
        sealOptions(flags),
    )) as unknown as UploadedMedia;
    output(flags, media, () => media.file);
}

/** `medialit update <id>` moves, renames or re-captions a file. Its ID,
 * URL and content stay. */
export async function update(ids: string[], flags: Flags): Promise<void> {
    const id = requireId(ids);
    const changes = mediaUpdate(flags);
    const ifVersion = versionFlag(flags);
    const { client } = await getClient(flags.endpoint);
    const media = (await client.update(id, changes, {
        ifVersion,
    })) as unknown as UploadedMedia;
    output(flags, media, () => `${displayName(media)}  ${media.mediaId}`);
}

/** The update flags as the changes to send. `--path` sets the folder and
 * name; `--dir` or `--group` the folder or group; `--name` the name;
 * `--caption ""` clears the caption. */
export function mediaUpdate(flags: Flags): {
    group?: string | null;
    name?: string;
    caption?: string | null;
} {
    const given = [flags.path, flags.dir, flags.group].filter(
        (value) => value !== undefined,
    );
    if (given.length > 1) {
        throw new Error("Pass one of --path, --dir and --group.");
    }
    if (flags.path !== undefined && flags.name !== undefined) {
        throw new Error("--path sets the name too. Leave out --name.");
    }
    const changes: {
        group?: string | null;
        name?: string;
        caption?: string | null;
    } = {};
    if (flags.path !== undefined) {
        const target = uploadTarget("", { path: flags.path });
        changes.group = target.group;
        changes.name = target.fileName;
    }
    if (flags.dir !== undefined) changes.group = flags.dir;
    if (flags.group !== undefined) changes.group = flags.group;
    if (flags.name !== undefined) changes.name = flags.name;
    if (flags.caption !== undefined) changes.caption = flags.caption || null;
    if (Object.keys(changes).length === 0) {
        throw new Error("Pass --path, --dir, --group, --name or --caption.");
    }
    return changes;
}

export async function remove(ids: string[], flags: Flags): Promise<void> {
    const id = requireId(ids);
    const ifVersion = versionFlag(flags);
    const { client } = await getClient(flags.endpoint);
    await client.delete(id, { ifVersion });
    output(
        flags,
        { deleted: true, mediaId: id },
        () =>
            `Moved ${id} to the trash. \`medialit trash restore ${id}\` brings it back.`,
    );
}

const TRASH_USAGE =
    "Usage: medialit trash [ls|restore <id>|rm <id>|empty --yes]. Run `medialit --help`.";

/** `medialit trash` lists deleted files; `restore` brings one back, and
 * `rm` and `empty` delete permanently. */
export async function trash(args: string[], flags: Flags): Promise<void> {
    const [action = "ls", ...rest] = args;
    const { client } = await getClient(flags.endpoint);
    switch (action) {
        case "ls":
        case "list": {
            if (rest.length > 0) throw new Error(TRASH_USAGE);
            const page = await client.listTrash(
                Number(flags.page || 1),
                Number(flags.limit || 20),
            );
            output(flags, page, () =>
                page.items.length
                    ? [
                          table(
                              page.items.map((m) => [
                                  m.mediaId,
                                  m.access,
                                  formatBytes(m.size),
                                  `deleted ${m.trashedAt.slice(0, 10)}`,
                                  displayName(m),
                              ]),
                          ),
                          `${page.total} in the trash, ${formatBytes(page.size)}. Each is permanently deleted 30 days after it was deleted.`,
                      ].join("\n")
                    : "The trash is empty.",
            );
            return;
        }
        case "restore": {
            const id = requireId(rest);
            const media = await client.restore(id);
            output(flags, media, () => `Restored ${id}: ${media.file}`);
            return;
        }
        case "rm":
        case "delete": {
            const id = requireId(rest);
            await client.deleteFromTrash(id);
            output(
                flags,
                { deleted: true, mediaId: id },
                () => `Permanently deleted ${id}.`,
            );
            return;
        }
        case "empty": {
            if (rest.length > 0) throw new Error(TRASH_USAGE);
            if (!flags.yes) {
                throw new Error(
                    "This permanently deletes everything in the trash. Pass --yes to go ahead.",
                );
            }
            const result = await client.emptyTrash();
            output(flags, result, () =>
                result.failed
                    ? `Permanently deleted ${result.deleted} files; ${result.failed} could not be deleted.`
                    : `Permanently deleted ${result.deleted} files.`,
            );
            return;
        }
        default:
            throw new Error(
                `Unknown trash command "${action}". ${TRASH_USAGE}`,
            );
    }
}

const SETTINGS_USAGE =
    "Usage: medialit settings [get|set]. Run `medialit --help`.";

/** `medialit settings` shows the app's media settings; `settings set`
 * changes only the options given. */
export async function settings(args: string[], flags: Flags): Promise<void> {
    const [action = "get", ...rest] = args;
    if (rest.length > 0) throw new Error(SETTINGS_USAGE);
    const { client } = await getClient(flags.endpoint);
    if (action === "get" || action === "show") {
        const current = await client.getSettings();
        output(flags, current, () => describeSettings(current));
        return;
    }
    if (action !== "set") {
        throw new Error(
            `Unknown settings command "${action}". ${SETTINGS_USAGE}`,
        );
    }
    const update = settingsUpdate(flags);
    if (Object.keys(update).length === 0) {
        throw new Error(
            "Pass --video-streaming, --hls-renditions, --webp, --webp-quality or --captions.",
        );
    }
    await client.updateSettings(update);
    const current = await client.getSettings();
    output(flags, current, () => describeSettings(current));
}

/** The settings flags as an update. `default` sets the HLS renditions back
 * to the default sizes. The server checks the values. */
export function settingsUpdate(flags: Flags): MediaSettingsUpdate {
    const update: MediaSettingsUpdate = {};
    if (flags.videoStreaming !== undefined) {
        update.videoStreaming = flags.videoStreaming
            .trim()
            .toLowerCase() as VideoStreaming;
    }
    if (flags.hlsRenditions !== undefined) {
        const value = flags.hlsRenditions.trim();
        update.hlsRenditions =
            value.toLowerCase() === "default"
                ? null
                : (value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean) as HlsRendition[]);
    }
    if (flags.webp !== undefined) {
        update.useWebP = onOff(flags.webp, "--webp");
    }
    if (flags.webpQuality !== undefined) {
        update.webpOutputQuality = Number(flags.webpQuality);
    }
    if (flags.captions !== undefined) {
        update.generateCaptions = onOff(flags.captions, "--captions");
    }
    return update;
}

/** `on` or `off`, as a boolean. */
function onOff(value: string, flag: string): boolean {
    const normalized = value.trim().toLowerCase();
    if (normalized !== "on" && normalized !== "off") {
        throw new Error(`${flag} takes on or off.`);
    }
    return normalized === "on";
}

function describeSettings(settings: MediaSettings): string {
    const lines = [
        `WebP:            ${settings.useWebP ? `on (quality ${settings.webpOutputQuality})` : "off"}`,
    ];
    if (settings.videoStreaming) {
        lines.push(
            `Video streaming: ${settings.videoStreaming}`,
            `HLS renditions:  ${(settings.hlsRenditions ?? []).join(", ")}`,
        );
    }
    if (settings.generateCaptions !== undefined) {
        lines.push(
            `Captions:        ${settings.generateCaptions ? "on" : "off"}${
                settings.captionsAvailable === false
                    ? " (this server has no transcription worker)"
                    : ""
            }`,
        );
    }
    return lines.join("\n");
}

const WEBHOOKS_USAGE =
    "Usage: medialit webhooks <ls|create|update|rotate|secret|test|rm>. Run `medialit --help`.";

export async function webhooks(args: string[], flags: Flags): Promise<void> {
    const [action, ...rest] = args;
    switch (action) {
        case "ls":
        case "list":
            return webhooksList(flags);
        case "create":
            return webhooksCreate(rest, flags);
        case "update":
            return webhooksUpdate(rest, flags);
        case "rotate":
            return webhooksRotate(rest, flags);
        case "secret":
            return webhooksSecret(rest, flags);
        case "test":
            return webhooksTest(rest, flags);
        case "rm":
        case "delete":
            return webhooksRemove(rest, flags);
        default:
            throw new Error(
                action
                    ? `Unknown webhooks command "${action}". ${WEBHOOKS_USAGE}`
                    : WEBHOOKS_USAGE,
            );
    }
}

function parseEvents(value: string | undefined): WebhookEvent[] | undefined {
    if (value === undefined) return undefined;
    return value
        .split(",")
        .map((event) => event.trim())
        .filter(Boolean) as WebhookEvent[];
}

function enabledFlag(flags: Flags): boolean | undefined {
    if (flags.enable && flags.disable) {
        throw new Error("Pass --enable or --disable, not both.");
    }
    if (flags.enable) return true;
    if (flags.disable) return false;
    return undefined;
}

function describeEndpoint(endpoint: WebhookEndpoint): string {
    return [
        `ID:      ${endpoint.id}`,
        `URL:     ${endpoint.url}`,
        `Events:  ${endpoint.events.join(", ")}`,
        `Enabled: ${endpoint.enabled ? "yes" : "no"}`,
        endpoint.secret
            ? `Secret:  ${endpoint.secret}`
            : `Secret:  ${endpoint.secretHint} (show it with \`medialit webhooks secret ${endpoint.id}\`)`,
    ].join("\n");
}

async function webhooksList(flags: Flags): Promise<void> {
    const { client } = await getClient(flags.endpoint);
    const endpoints = await client.listWebhooks();
    output(flags, endpoints, () =>
        endpoints.length
            ? table(
                  endpoints.map((endpoint) => [
                      endpoint.id,
                      endpoint.enabled ? "enabled" : "disabled",
                      endpoint.events.join(","),
                      endpoint.url,
                  ]),
              )
            : "No webhook endpoints.",
    );
}

async function webhooksCreate(args: string[], flags: Flags): Promise<void> {
    if (args.length !== 1) throw new Error("Pass the endpoint's URL.");
    const { client } = await getClient(flags.endpoint);
    const endpoint = await client.createWebhook({
        url: args[0],
        events: parseEvents(flags.events),
        enabled: enabledFlag(flags),
    });
    output(flags, endpoint, () => describeEndpoint(endpoint));
}

async function webhooksUpdate(args: string[], flags: Flags): Promise<void> {
    const id = requireWebhookId(args);
    const update = {
        url: flags.url,
        events: parseEvents(flags.events),
        enabled: enabledFlag(flags),
    };
    if (Object.values(update).every((value) => value === undefined)) {
        throw new Error("Pass --url, --events, --enable or --disable.");
    }
    const { client } = await getClient(flags.endpoint);
    const endpoint = await client.updateWebhook(id, update);
    output(flags, endpoint, () => describeEndpoint(endpoint));
}

async function webhooksRotate(args: string[], flags: Flags): Promise<void> {
    const id = requireWebhookId(args);
    const { client } = await getClient(flags.endpoint);
    const endpoint = await client.updateWebhook(id, { rotateSecret: true });
    output(flags, endpoint, () => endpoint.secret ?? "");
}

async function webhooksSecret(args: string[], flags: Flags): Promise<void> {
    const id = requireWebhookId(args);
    const { client } = await getClient(flags.endpoint);
    const secret = await client.revealWebhookSecret(id);
    output(flags, { id, secret }, () => secret);
}

async function webhooksTest(args: string[], flags: Flags): Promise<void> {
    const id = requireWebhookId(args);
    const { client } = await getClient(flags.endpoint);
    const result = await client.testWebhook(id);
    output(flags, result, () =>
        result.result === "delivered"
            ? `Delivered (HTTP ${result.status}).`
            : `Failed (${result.status !== undefined ? `HTTP ${result.status}` : result.error}).`,
    );
}

async function webhooksRemove(args: string[], flags: Flags): Promise<void> {
    const id = requireWebhookId(args);
    const { client } = await getClient(flags.endpoint);
    await client.deleteWebhook(id);
    output(flags, { deleted: true, id }, () => `Deleted ${id}.`);
}

function requireWebhookId(ids: string[]): string {
    if (ids.length !== 1) throw new Error("Pass one webhook endpoint ID.");
    return ids[0];
}

function requireId(ids: string[]): string {
    if (ids.length !== 1) throw new Error("Pass one media ID.");
    return ids[0];
}

function output(flags: Flags, data: unknown, human: () => string) {
    console.log(flags.json ? JSON.stringify(data, null, 2) : human());
}

/** Messages go to stderr so stdout stays clean for piping. */
function log(message: string) {
    console.error(message);
}

function progress(message: string) {
    if (!process.stderr.isTTY) return;
    process.stderr.write(`\r\x1b[2K${message}`);
}

function table(rows: string[][]): string {
    const widths = rows[0].map((_, i) =>
        Math.max(...rows.map((row) => row[i].length)),
    );
    return rows
        .map((row) =>
            row
                .map((cell, i) =>
                    i === row.length - 1 ? cell : cell.padEnd(widths[i]),
                )
                .join("  "),
        )
        .join("\n");
}

export function formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    const rounded =
        value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1);
    return `${rounded} ${units[unit]}`;
}

function openBrowser(url: string) {
    const [command, args] =
        process.platform === "darwin"
            ? ["open", [url]]
            : process.platform === "win32"
              ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
              : ["xdg-open", [url]];
    try {
        spawn(command, args, { stdio: "ignore", detached: true })
            .on("error", () => undefined)
            .unref();
    } catch {
        // The URL is printed, so the user can open it themselves.
    }
}
