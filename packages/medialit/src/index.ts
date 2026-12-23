import type { Media, MediaChanges, Trash } from "./types";
import { readFile } from "fs/promises";
import { basename } from "path";
import { Readable } from "stream";
import { lookup } from "mime-types";

const BROWSER_ENVIRONMENT_ERROR =
    "MediaLit SDK is only meant to be used in a server-side Node.js environment";
const API_KEY_REQUIRED = "API Key is required";
const INVALID_MEDIA_ID = "Invalid media ID";

export interface MediaLitConfig {
    apiKey?: string;
    /** An OAuth access token, used instead of an API key. */
    accessToken?: string;
    endpoint?: string;
}

export interface UploadOptions {
    group?: string;
    /** Keep the file at a unique path: `group` is its folder, such as
     * `/photos/2026`, and `fileName` its name. Fails with 409 when a sealed
     * file in the app is already there, ignoring case. Always on when
     * `group` starts with `/`. */
    uniquePath?: boolean;
    access?: "private" | "public";
    caption?: string;
    /** Defaults to the file's name for a path. Its extension sets the type. */
    fileName?: string;
    /** Defaults to the type for the file name's extension. */
    mimeType?: string;
    /** The ID of a sealed file whose content this upload replaces when it is
     * sealed. Prefer `replace`, which uploads and seals in one call. */
    replaces?: string;
    /** With `replaces`: replace only if the file is still at this version.
     * Throws `PreconditionFailedError` otherwise, at upload or at seal. */
    replacesVersion?: number;
}

/** What `replace` accepts. The file keeps its ID, URLs, path, caption and
 * access, so only the new content's name and type can be given. */
export interface ReplaceOptions {
    /** Defaults to the file's name for a path. It must have the same
     * extension as the file it replaces. */
    fileName?: string;
    mimeType?: string;
    processing?: ProcessingOverride;
    /** Replace only if the file is still at this version, its `version`.
     * Throws `PreconditionFailedError` otherwise. */
    ifVersion?: number;
}

/** A conditional write: it happens only if the file is still at
 * `ifVersion`, its `version`; `"*"` only if the file exists. */
export interface WriteCondition {
    ifVersion?: number | "*";
}

/** What `update` changes. A field left out stays as it is. */
export interface MediaUpdate {
    /** The new group. For a file with a unique path, its folder, such as
     * `/photos/2026`; empty or null moves it to `/`. */
    group?: string | null;
    /** The new file name, with the same extension. */
    name?: string;
    /** The new caption; empty or null clears it. */
    caption?: string | null;
}

/** A folder inside another, as `folders` lists it. */
export interface Folder {
    /** Its name, such as `2026`. */
    name: string;
    /** Its path, such as `/photos/2026`. */
    path: string;
    /** Files in it and in the folders below it. */
    files: number;
    /** Their total size in bytes. */
    size: number;
}

export interface FolderListing {
    /** The folder listed, normalized, such as `/photos`. */
    folder: string;
    /** The folders directly inside it, by name. */
    folders: Folder[];
}

export interface MediaStats {
    storage: number;
    maxStorage: number;
    /** This month's video processing minutes. `allowed` is null when there
     * is no limit, as on self-hosted servers. Missing on older servers. */
    processingMinutes?: { used: number; allowed: number | null };
}

export type VideoStreaming = "off" | "hls" | "mp4";
export type HlsRendition = "1080p" | "720p" | "480p" | "360p";

/** What `getSettings` returns. The video fields are missing on servers
 * from before video streaming. */
export interface MediaSettings {
    useWebP?: boolean;
    webpOutputQuality?: number;
    /** How sealed videos are prepared for playback. Apps start `off`. */
    videoStreaming?: VideoStreaming;
    /** HLS sizes to make, largest first. */
    hlsRenditions?: HlsRendition[];
    /** Make captions and a transcript for sealed video and audio. Apps
     * start `false`. */
    generateCaptions?: boolean;
    /** False when the server has no transcription worker. */
    captionsAvailable?: boolean;
}

/** What `updateSettings` accepts: only the fields to change. `null` sets the
 * HLS renditions back to the default sizes. */
export interface MediaSettingsUpdate {
    useWebP?: boolean;
    webpOutputQuality?: number;
    videoStreaming?: VideoStreaming;
    hlsRenditions?: HlsRendition[] | null;
    generateCaptions?: boolean;
}

/** Processing settings for one upload, given when sealing it. A field left
 * out uses the app's setting. Ignored when the media is already sealed. */
export interface ProcessingOverride {
    videoStreaming?: VideoStreaming;
    generateCaptions?: boolean;
    /** Convert a JPEG or PNG image to WebP. `false` keeps the file exactly
     * as uploaded (same bytes, SHA-256 and MIME type), for example for a
     * sync client that compares hashes. It still gets a thumbnail. */
    useWebP?: boolean;
}

export interface SealOptions {
    processing?: ProcessingOverride;
}

export type WebhookEvent =
    | "media.processing.ready"
    | "media.processing.failed"
    | "media.captions.ready"
    | "media.updated";

export interface WebhookEndpoint {
    id: string;
    url: string;
    events: WebhookEvent[];
    enabled: boolean;
    /** The signing secret's last characters. */
    secretHint: string;
    /** Signing secret (Standard Webhooks). Returned only by `createWebhook`
     * and by `updateWebhook` with `rotateSecret`; read it later with
     * `revealWebhookSecret`. */
    secret?: string;
    createdAt: string;
    updatedAt: string;
}

export interface WebhookEndpointInput {
    url: string;
    /** Defaults to every event. */
    events?: WebhookEvent[];
    /** Defaults to true. */
    enabled?: boolean;
}

export interface WebhookEndpointUpdate {
    url?: string;
    events?: WebhookEvent[];
    enabled?: boolean;
    /** Replace the signing secret with a new one. */
    rotateSecret?: boolean;
}

/** A test event's outcome: only a status code or a generic error class. */
export type WebhookTestResult =
    | { result: "delivered"; status: number }
    | { result: "failed"; status?: number; error?: string };

// Type to handle both file paths and buffers/streams
export type FileInput = string | Buffer | Readable;

/** Thrown when the MediaLit API answers a request with an error. `status`
 * is the HTTP status, for example 404 when the file is not there. The more
 * specific errors below extend it. */
export class MediaLitRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
        /** How long to wait before retrying, from the response's
         * `Retry-After` header, or null when it had none. MediaLit sends
         * it with `429` (rate limited) and some `503`s. */
        readonly retryAfterSeconds: number | null = null,
    ) {
        super(message);
        this.name = "MediaLitRequestError";
    }
}

/* Seconds from a `Retry-After` header, which holds seconds or an HTTP
 * date; null when it is missing or unreadable. */
function retryAfterSeconds(response: Response): number | null {
    const value = response.headers?.get("retry-after")?.trim();
    if (!value) return null;
    if (/^\d+$/.test(value)) return Number(value);
    const date = Date.parse(value);
    return Number.isNaN(date)
        ? null
        : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/** Thrown by `changes` when the cursor is older than the server keeps
 * deletes (30 days). Sync again from the start: call `changes` without a
 * cursor. */
export class CursorExpiredError extends MediaLitRequestError {
    constructor(message = "The cursor is too old; sync again without one") {
        super(message, 410);
        this.name = "CursorExpiredError";
    }
}

/** Thrown by a write given `ifVersion` (or `replacesVersion`) when the file
 * has changed since: `version` is its version now, or null when it is
 * gone. Fetch it again, then retry or keep both copies. */
export class PreconditionFailedError extends MediaLitRequestError {
    constructor(
        message: string,
        readonly version: number | null,
    ) {
        super(message, 412);
        this.name = "PreconditionFailedError";
    }
}

/* Throws the error a failed response carries: a `MediaLitRequestError` with
 * the response's status, or a more specific one. The API puts its message
 * in `error`, and a few routes in `message`. A body that isn't JSON falls
 * back to `fallback`. */
async function throwFailure(
    response: Response,
    fallback: string,
): Promise<never> {
    const error = await response.json().catch(() => ({}));
    const message =
        (typeof error?.error === "string" && error.error) ||
        (typeof error?.message === "string" && error.message) ||
        fallback;
    if (response.status === 412) {
        throw new PreconditionFailedError(
            message === fallback ? "The file has changed" : message,
            typeof error?.version === "number" ? error.version : null,
        );
    }
    throw new MediaLitRequestError(
        message,
        response.status,
        retryAfterSeconds(response),
    );
}

/* The If-Match header for a condition. */
function ifMatch(condition: WriteCondition): Record<string, string> {
    const { ifVersion } = condition;
    if (ifVersion === undefined) return {};
    if (ifVersion !== "*" && !(Number.isInteger(ifVersion) && ifVersion > 0)) {
        throw new Error("ifVersion must be a version, a whole number from 1");
    }
    return { "if-match": ifVersion === "*" ? "*" : `"${ifVersion}"` };
}

export class MediaLit {
    private apiKey?: string;
    private accessToken?: string;
    public endpoint: string;

    constructor(config?: MediaLitConfig) {
        this.checkBrowserEnvironment();
        if (config?.accessToken) {
            this.accessToken = config.accessToken;
        } else {
            this.apiKey = config?.apiKey || process.env.MEDIALIT_API_KEY;
            if (!this.apiKey) {
                throw new Error(API_KEY_REQUIRED);
            }
        }
        this.endpoint =
            config?.endpoint ||
            process.env.MEDIALIT_ENDPOINT ||
            "https://api.medialit.cloud";
    }

    /**
     * Media IDs are nanoids. Anything else could change which endpoint the
     * request reaches (for example "../signature/create") when an app passes
     * a user-supplied ID, so it is rejected before any request is made.
     */
    private mediaUrl(
        action: "get" | "seal" | "delete" | null,
        mediaId: string,
    ) {
        if (typeof mediaId !== "string" || !/^[A-Za-z0-9_-]+$/.test(mediaId)) {
            throw new Error(INVALID_MEDIA_ID);
        }
        return action
            ? `${this.endpoint}/media/${action}/${mediaId}`
            : `${this.endpoint}/media/${mediaId}`;
    }

    private trashUrl(action: "restore" | "delete", mediaId: string) {
        if (typeof mediaId !== "string" || !/^[A-Za-z0-9_-]+$/.test(mediaId)) {
            throw new Error(INVALID_MEDIA_ID);
        }
        return `${this.endpoint}/media/trash/${action}/${mediaId}`;
    }

    private authHeaders(): Record<string, string> {
        return this.accessToken
            ? { authorization: `Bearer ${this.accessToken}` }
            : { "x-medialit-apikey": this.apiKey! };
    }

    private checkBrowserEnvironment() {
        if (typeof window !== "undefined" || typeof document !== "undefined") {
            throw new Error(BROWSER_ENVIRONMENT_ERROR);
        }
    }

    private async createFormData(
        file: FileInput,
        options: UploadOptions,
    ): Promise<FormData> {
        // Copied into Uint8Arrays because Node's Buffer type is not a BlobPart.
        const parts: Uint8Array[] = [];
        let name = options.fileName;
        if (typeof file === "string") {
            parts.push(new Uint8Array(await readFile(file)));
            name ??= basename(file);
        } else if (Buffer.isBuffer(file)) {
            parts.push(new Uint8Array(file));
        } else if (file instanceof Readable) {
            for await (const chunk of file) {
                parts.push(new Uint8Array(Buffer.from(chunk)));
            }
            const path = (file as Readable & { path?: unknown }).path;
            if (typeof path === "string") name ??= basename(path);
        } else {
            throw new Error(
                "Invalid file input. Must be a file path, Buffer, or Readable stream",
            );
        }
        name ??= "file";
        const type =
            options.mimeType || lookup(name) || "application/octet-stream";

        // Node's fetch only sends its own FormData, not the form-data package.
        const formData = new FormData();
        formData.append("file", new Blob(parts as BlobPart[], { type }), name);
        return formData;
    }

    async upload(file: FileInput, options: UploadOptions = {}): Promise<Media> {
        const formData = await this.createFormData(file, options);

        if (options.access) formData.append("access", options.access);
        if (options.caption) formData.append("caption", options.caption);
        if (options.group) formData.append("group", options.group);
        if (options.uniquePath) formData.append("uniquePath", "true");
        if (options.replaces) {
            // Checked here too, so a bad ID never reaches the server.
            this.mediaUrl("get", options.replaces);
            formData.append("replaces", options.replaces);
        }
        if (options.replacesVersion !== undefined) {
            if (!options.replaces) {
                throw new Error("replacesVersion needs replaces");
            }
            ifMatch({ ifVersion: options.replacesVersion });
            formData.append("replacesVersion", String(options.replacesVersion));
        }

        const response = await fetch(`${this.endpoint}/media/create`, {
            method: "POST",
            headers: {
                ...this.authHeaders(),
            },
            body: formData,
        });

        if (!response.ok) await throwFailure(response, "Upload failed");

        return response.json();
    }

    /** Replaces a sealed file's content and returns the file. It keeps its
     * ID and URLs; cached copies refresh within minutes. The new file must
     * have the same extension. Fails with 409 while the file is still
     * processing. With `ifVersion`, throws `PreconditionFailedError` when
     * the file changed since that version. */
    async replace(
        mediaId: string,
        file: FileInput,
        options: ReplaceOptions = {},
    ): Promise<Media> {
        const upload = await this.upload(file, {
            fileName: options.fileName,
            mimeType: options.mimeType,
            replaces: mediaId,
            replacesVersion: options.ifVersion,
        });
        return await this.seal(upload.mediaId, {
            processing: options.processing,
        });
    }

    /** Moves, renames or re-captions a sealed file and returns it. Its ID,
     * URLs and content stay. A file with a unique path keeps it unique:
     * moving it where another file is fails with 409. With `ifVersion`,
     * throws `PreconditionFailedError` when the file changed since. */
    async update(
        mediaId: string,
        changes: MediaUpdate,
        condition: WriteCondition = {},
    ): Promise<Media> {
        const response = await fetch(this.mediaUrl(null, mediaId), {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                ...ifMatch(condition),
                ...this.authHeaders(),
            },
            body: JSON.stringify(changes),
        });

        if (!response.ok)
            await throwFailure(response, "Failed to update media");

        return response.json();
    }

    /** Deletes a file: a sealed file moves to the trash, where `restore`
     * brings it back for 30 days. With `ifVersion`, throws
     * `PreconditionFailedError` when the file changed since, or is gone. */
    async delete(
        mediaId: string,
        condition: WriteCondition = {},
    ): Promise<void> {
        const response = await fetch(this.mediaUrl("delete", mediaId), {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                ...ifMatch(condition),
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Deletion failed");
    }

    /** A page of the trash, most recently deleted first, with how many
     * files and bytes it holds. */
    async listTrash(page: number = 1, limit: number = 10): Promise<Trash> {
        const response = await fetch(`${this.endpoint}/media/trash`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            body: JSON.stringify({ page, limit }),
        });

        if (!response.ok) await throwFailure(response, "Failed to list trash");

        return response.json();
    }

    /** Brings a file back from the trash with the same ID, URLs, group and
     * name, and returns it. Fails when its unique path is taken now. */
    async restore(mediaId: string): Promise<Media> {
        const response = await fetch(this.trashUrl("restore", mediaId), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Restore failed");

        return response.json();
    }

    /** Permanently deletes a file in the trash. */
    async deleteFromTrash(mediaId: string): Promise<void> {
        const response = await fetch(this.trashUrl("delete", mediaId), {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Deletion failed");
    }

    /** Permanently deletes everything in the trash. */
    async emptyTrash(): Promise<{ deleted: number; failed: number }> {
        const response = await fetch(`${this.endpoint}/media/trash`, {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Failed to empty trash");

        return response.json();
    }

    /** Seals a temporary upload so it is kept. `options.processing`
     * overrides the app's processing settings for this upload, for example
     * `{ processing: { videoStreaming: "off" } }`, or
     * `{ processing: { useWebP: false } }` to keep an image as uploaded. */
    async seal(mediaId: string, options: SealOptions = {}): Promise<Media> {
        const response = await fetch(this.mediaUrl("seal", mediaId), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            ...(options.processing
                ? { body: JSON.stringify({ processing: options.processing }) }
                : {}),
        });

        if (!response.ok) await throwFailure(response, "Failed to seal media");

        return response.json();
    }

    async get(mediaId: string): Promise<Media> {
        const response = await fetch(this.mediaUrl("get", mediaId), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Failed to get media");

        return response.json();
    }

    async list(
        page: number = 1,
        limit: number = 10,
        filters: {
            access?: "private" | "public";
            group?: string;
            /** Only media whose file has this SHA-256 (hex). */
            sha256?: string;
            /** Only media whose group is this folder or below it, such as
             * `/photos` for `/photos` and `/photos/2026`, ignoring case. */
            folder?: string;
            /** `false`: only media directly in `folder` (`/` when it is
             * left out), not in the folders below it. List those with
             * `folders`. */
            subfolders?: boolean;
        } = {},
    ): Promise<Media[]> {
        // The API reads these from the body, not the query string.
        const response = await fetch(`${this.endpoint}/media/get`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            body: JSON.stringify({ page, limit, ...filters }),
        });

        if (!response.ok) await throwFailure(response, "Failed to list media");

        return response.json();
    }

    /** The folders directly inside `folder` (`/` for the top), by name,
     * with how many files each holds. Folders come from the media groups. To
     * browse a folder, list its folders here and its files with
     * `list(page, limit, { folder, subfolders: false })`. */
    async folders(folder: string = "/"): Promise<FolderListing> {
        const response = await fetch(`${this.endpoint}/media/folders`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            body: JSON.stringify({ folder }),
        });

        if (!response.ok)
            await throwFailure(response, "Failed to list folders");

        return response.json();
    }

    /** What changed in the app since `cursor`, oldest first: files sealed
     * or changed (`upsert`) and deleted (`delete`). Without a cursor, the
     * feed starts with every sealed file. Store the returned cursor and pass
     * it next time; while `hasMore` is true, call again at once. Throws
     * `CursorExpiredError` when the cursor is too old. */
    async changes(
        options: {
            cursor?: string;
            /** Changes per call: 1 to 1000. Defaults to 100. */
            limit?: number;
            /** Only changes in this folder or below it, such as `/photos`,
             * ignoring case. */
            folder?: string;
        } = {},
    ): Promise<MediaChanges> {
        const response = await fetch(`${this.endpoint}/media/changes`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            body: JSON.stringify(options),
        });

        if (response.status === 410) {
            const error = await response.json().catch(() => ({}));
            throw new CursorExpiredError(error.message || undefined);
        }
        if (!response.ok)
            await throwFailure(response, "Failed to list changes");

        return response.json();
    }

    /** A signature for one client-side upload. With `replaces`, the upload
     * may replace that file's content, and nothing else; without it, the
     * signature can't replace files. */
    async getSignature(
        options: { group?: string; replaces?: string } = {},
    ): Promise<string> {
        const response = await fetch(
            `${this.endpoint}/media/signature/create`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...this.authHeaders(),
                },
                body: JSON.stringify({
                    ...(options.group ? { group: options.group } : {}),
                    ...(options.replaces ? { replaces: options.replaces } : {}),
                }),
            },
        );

        if (!response.ok)
            await throwFailure(response, "Failed to get signature");

        const result = await response.json();
        return result.signature;
    }

    async getCount(): Promise<number> {
        const response = await fetch(`${this.endpoint}/media/get/count`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Failed to get count");

        const result = await response.json();
        return result.count;
    }

    async getStats(): Promise<MediaStats> {
        const response = await fetch(`${this.endpoint}/media/get/size`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok) await throwFailure(response, "Failed to get stats");

        return response.json();
    }

    async getSettings(): Promise<MediaSettings> {
        const response = await fetch(`${this.endpoint}/settings/media/get`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
        });

        if (!response.ok)
            await throwFailure(response, "Failed to get media settings");

        return response.json();
    }

    async updateSettings(settings: MediaSettingsUpdate): Promise<void> {
        const response = await fetch(`${this.endpoint}/settings/media/create`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.authHeaders(),
            },
            body: JSON.stringify({
                ...settings,
            }),
        });

        if (!response.ok)
            await throwFailure(response, "Failed to update media settings");
    }

    private async webhookRequest<T>(
        action: "create" | "get" | "update" | "delete" | "test" | "secret",
        body: Record<string, unknown>,
        failure: string,
    ): Promise<T> {
        const response = await fetch(
            `${this.endpoint}/settings/webhooks/${action}`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...this.authHeaders(),
                },
                body: JSON.stringify(body),
            },
        );
        if (!response.ok) await throwFailure(response, failure);
        return response.json();
    }

    /** The app's webhook endpoints. Secrets are left out; see
     * `revealWebhookSecret`. */
    async listWebhooks(): Promise<WebhookEndpoint[]> {
        const result = await this.webhookRequest<{
            endpoints: WebhookEndpoint[];
        }>("get", {}, "Failed to list webhooks");
        return result.endpoints;
    }

    /** Adds an endpoint and returns it with its signing secret. */
    async createWebhook(input: WebhookEndpointInput): Promise<WebhookEndpoint> {
        return this.webhookRequest(
            "create",
            { ...input },
            "Failed to create webhook",
        );
    }

    async updateWebhook(
        id: string,
        update: WebhookEndpointUpdate,
    ): Promise<WebhookEndpoint> {
        return this.webhookRequest(
            "update",
            { ...update, id },
            "Failed to update webhook",
        );
    }

    /** An endpoint's signing secret. Needs write access. */
    async revealWebhookSecret(id: string): Promise<string> {
        const result = await this.webhookRequest<{ secret: string }>(
            "secret",
            { id },
            "Failed to read the webhook secret",
        );
        return result.secret;
    }

    async deleteWebhook(id: string): Promise<void> {
        await this.webhookRequest("delete", { id }, "Failed to delete webhook");
    }

    /** Sends a signed `webhook.test` event to the endpoint now. */
    async testWebhook(id: string): Promise<WebhookTestResult> {
        return this.webhookRequest(
            "test",
            { id },
            "Failed to send a test webhook",
        );
    }
}

export type {
    Media,
    MediaChange,
    MediaChangeItem,
    MediaChanges,
    MediaDerivative,
    CaptionFiles,
    MediaMetadata,
    MediaProcessing,
    ProcessingStatus,
    Trash,
    TrashItem,
} from "./types";
export { createSignatureHandler } from "./signature-handler";
export type {
    SignatureGrant,
    SignatureHandlerOptions,
} from "./signature-handler";
