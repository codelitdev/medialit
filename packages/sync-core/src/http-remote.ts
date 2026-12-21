import { createReadStream } from "node:fs";
import { MediaLitUploadError, uploadFile } from "@medialit/uploader";
import {
    CursorExpiredError,
    OfflineError,
    RemoteError,
    type ChangesPage,
    type DownloadStream,
    type Remote,
    type RemoteMedia,
    type UploadRequest,
} from "./remote";

export interface HttpRemoteOptions {
    /** The MediaLit API, such as "https://api.medialit.cloud". */
    endpoint: string;
    /** An API key, or a function that returns a fresh OAuth access token,
     * such as `freshCredentials` from `@medialit/auth`. */
    auth: { apiKey: string } | { accessToken: () => Promise<string> };
    fetch?: typeof fetch;
    /** Bytes per tus request. */
    chunkSize?: number;
    /** Give up on an API request, or an upload that stops moving, after
     * this many milliseconds, as if the connection were lost, so a hung
     * connection can't stall syncing. Defaults to 2 minutes: long enough
     * for MediaLit to seal a big file. */
    timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;

const MIME_TYPES: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    heic: "image/heic",
    svg: "image/svg+xml",
    bmp: "image/bmp",
    tif: "image/tiff",
    tiff: "image/tiff",
    mp4: "video/mp4",
    m4v: "video/x-m4v",
    mov: "video/quicktime",
    webm: "video/webm",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    wav: "audio/wav",
    ogg: "audio/ogg",
    flac: "audio/flac",
    pdf: "application/pdf",
    zip: "application/zip",
    json: "application/json",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    html: "text/html",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeTypeOf(name: string): string {
    const dot = name.lastIndexOf(".");
    const ext = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
    return MIME_TYPES[ext] ?? "application/octet-stream";
}

const MEDIA_ID = /^[A-Za-z0-9_-]+$/;

/** The engine's `Remote`, over MediaLit's REST API and tus uploads. */
export class HttpRemote implements Remote {
    private readonly endpoint: string;
    private readonly fetch: typeof fetch;
    private readonly timeoutMs: number;

    constructor(private readonly options: HttpRemoteOptions) {
        this.endpoint = trimSlashes(options.endpoint);
        this.fetch = options.fetch ?? fetch;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    async changes(
        cursor: string | undefined,
        folder: string,
    ): Promise<ChangesPage> {
        const response = await this.request("POST", "/media/changes", {
            body: {
                ...(cursor ? { cursor } : {}),
                folder,
                limit: 500,
            },
        });
        if (response.status === 410) throw new CursorExpiredError();
        await this.check(response);
        const page = (await response.json()) as ChangesPage;
        return {
            cursor: page.cursor,
            hasMore: page.hasMore,
            changes: page.changes.map((change) =>
                change.type === "upsert"
                    ? { type: "upsert", media: toMedia(change.media) }
                    : change,
            ),
        };
    }

    async download(
        mediaId: string,
        signal?: AbortSignal,
    ): Promise<DownloadStream> {
        const details = await this.request(
            "POST",
            `/media/get/${id(mediaId)}`,
            { signal },
        );
        await this.check(details);
        const media = (await details.json()) as RemoteMedia & { file: string };
        let file: Response;
        try {
            file = await this.fetch(media.file, { signal });
        } catch (error) {
            throw offline(error);
        }
        if (!file.ok || !file.body) {
            throw new RemoteError(
                `Downloading ${mediaId} failed with ${file.status}`,
                file.status >= 500 ? 503 : file.status,
            );
        }
        return {
            version: media.version,
            sha256: media.sha256 ?? null,
            size: media.size,
            body: file.body as unknown as AsyncIterable<Uint8Array>,
        };
    }

    async upload(request: UploadRequest): Promise<RemoteMedia> {
        let uploaded;
        try {
            uploaded = await uploadFile(createReadStream(request.file), {
                getSignature: async () => ({
                    signature: await this.signature(request),
                    endpoint: this.endpoint,
                }),
                fileName: request.name,
                mimeType: mimeTypeOf(request.name),
                access: "private",
                ...(request.replaces
                    ? {
                          replaces: request.replaces,
                          replacesVersion: request.replacesVersion,
                      }
                    : { uniquePath: true }),
                resume: false,
                chunkSize: this.options.chunkSize,
                stallTimeoutMs: this.timeoutMs,
                signal: request.signal,
                onProgress: ({ bytesUploaded }) =>
                    request.onProgress?.(bytesUploaded),
            });
        } catch (error) {
            if (error instanceof MediaLitUploadError) {
                const status = error.status ?? 0;
                if (!status) throw offline(error);
                throw new RemoteError(error.message, status);
            }
            throw error;
        }
        return this.seal(uploaded.mediaId);
    }

    async move(
        mediaId: string,
        to: { group: string; name: string },
        ifVersion: number,
    ): Promise<RemoteMedia> {
        const response = await this.request("PATCH", `/media/${id(mediaId)}`, {
            body: { group: to.group, name: to.name },
            ifMatch: ifVersion,
        });
        await this.check(response);
        return toMedia(await response.json());
    }

    async trash(mediaId: string, ifVersion: number): Promise<void> {
        const response = await this.request(
            "DELETE",
            `/media/delete/${id(mediaId)}`,
            { ifMatch: ifVersion },
        );
        await this.check(response);
    }

    /** Seals a finished upload, keeping its bytes as uploaded. Removes the
     * temporary upload when the seal is refused. */
    private async seal(mediaId: string): Promise<RemoteMedia> {
        for (let attempt = 0; ; attempt++) {
            const response = await this.request(
                "POST",
                `/media/seal/${id(mediaId)}`,
                { body: { processing: { useWebP: false } } },
            );
            if (response.status === 503 && attempt < 5) {
                const wait = Number(response.headers.get("retry-after")) || 1;
                await new Promise((resolve) =>
                    setTimeout(resolve, wait * 1000),
                );
                continue;
            }
            if (!response.ok && response.status < 500) {
                await this.request("DELETE", `/media/delete/${id(mediaId)}`)
                    .then((r) => r.body?.cancel())
                    .catch(() => undefined);
            }
            await this.check(response);
            return toMedia(await response.json());
        }
    }

    private async signature(request: UploadRequest): Promise<string> {
        const response = await this.request("POST", "/media/signature/create", {
            body: request.replaces
                ? { replaces: request.replaces }
                : { group: request.group },
        });
        await this.check(response);
        const { signature } = (await response.json()) as { signature: string };
        return signature;
    }

    private async headers(): Promise<Record<string, string>> {
        const { auth } = this.options;
        if ("apiKey" in auth) return { "x-medialit-apikey": auth.apiKey };
        return { authorization: `Bearer ${await auth.accessToken()}` };
    }

    private async request(
        method: string,
        path: string,
        options: {
            body?: unknown;
            ifMatch?: number;
            signal?: AbortSignal;
        } = {},
    ): Promise<Response> {
        const headers: Record<string, string> = await this.headers();
        if (options.body !== undefined) {
            headers["content-type"] = "application/json";
        }
        if (options.ifMatch !== undefined) {
            headers["if-match"] = `"${options.ifMatch}"`;
        }
        try {
            return await this.fetch(`${this.endpoint}${path}`, {
                method,
                headers,
                body:
                    options.body === undefined
                        ? undefined
                        : JSON.stringify(options.body),
                signal: this.withTimeout(options.signal),
            });
        } catch (error) {
            // The caller's own abort, as opposed to the timeout's.
            if (options.signal?.aborted) throw error;
            throw offline(error);
        }
    }

    /** The caller's signal, if any, plus the request timeout. */
    private withTimeout(signal?: AbortSignal): AbortSignal | undefined {
        if (!this.timeoutMs) return signal;
        const timeout = AbortSignal.timeout(this.timeoutMs);
        return signal ? AbortSignal.any([signal, timeout]) : timeout;
    }

    private async check(response: Response): Promise<void> {
        if (response.ok) return;
        const text = await response.text().catch(() => "");
        let body: {
            error?: string;
            message?: string;
            version?: number | null;
        } = {};
        try {
            body = JSON.parse(text);
        } catch {
            body = { error: text };
        }
        const reason =
            body.message ||
            body.error ||
            `MediaLit answered ${response.status}`;
        if (response.status >= 500 || response.status === 429) {
            throw new OfflineError(`MediaLit is unavailable: ${reason}`);
        }
        throw new RemoteError(reason, response.status, body.version);
    }
}

/** Drops trailing slashes without a regex that backtracks on many "/". */
function trimSlashes(url: string): string {
    let end = url.length;
    while (end > 0 && url[end - 1] === "/") end--;
    return url.slice(0, end);
}

function id(mediaId: string): string {
    if (!MEDIA_ID.test(mediaId)) throw new Error(`Not a media ID: ${mediaId}`);
    return mediaId;
}

function offline(error: unknown): OfflineError {
    return new OfflineError(
        `Could not reach MediaLit: ${error instanceof Error ? error.message : String(error)}`,
        error,
    );
}

function toMedia(raw: unknown): RemoteMedia {
    const media = raw as RemoteMedia & { group?: string | null };
    return {
        mediaId: media.mediaId,
        group: media.group ?? null,
        originalFileName: media.originalFileName,
        version: media.version,
        sha256: media.sha256 ?? null,
        size: media.size,
        mimeType: media.mimeType,
    };
}
