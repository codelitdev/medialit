/** What the engine needs from MediaLit. `HttpRemote` talks to the API; tests
 * use an in-memory one. */

export interface RemoteMedia {
    mediaId: string;
    /** The folder, such as "/photos". Missing for media with no group. */
    group?: string | null;
    originalFileName: string;
    version: number;
    /** Null until the server has hashed the file. */
    sha256: string | null;
    size: number;
    mimeType?: string;
}

export type RemoteChange =
    | { type: "upsert"; media: RemoteMedia }
    | { type: "delete"; mediaId: string; deletedAt?: string };

export interface ChangesPage {
    changes: RemoteChange[];
    cursor: string;
    hasMore: boolean;
}

export interface UploadRequest {
    /** Absolute path of the local file. */
    file: string;
    group: string;
    name: string;
    size: number;
    /** Replace this media's content, keeping its ID and URL. */
    replaces?: string;
    /** With `replaces`: only if it is still at this version. */
    replacesVersion?: number;
    onProgress?: (bytesUploaded: number) => void;
    signal?: AbortSignal;
}

export interface DownloadStream {
    version: number;
    sha256: string | null;
    size: number;
    body: AsyncIterable<Uint8Array>;
}

export interface Remote {
    /** One page of the changes feed. Throws `CursorExpiredError` on 410. */
    changes(cursor: string | undefined, folder: string): Promise<ChangesPage>;
    /** The file's current bytes. */
    download(mediaId: string, signal?: AbortSignal): Promise<DownloadStream>;
    /** Uploads and seals, keeping the bytes exactly as uploaded. */
    upload(request: UploadRequest): Promise<RemoteMedia>;
    /** Moves or renames, only if the media is still at `ifVersion`. */
    move(
        mediaId: string,
        to: { group: string; name: string },
        ifVersion: number,
    ): Promise<RemoteMedia>;
    /** Moves the media to MediaLit's 30-day trash, only if it is still at
     * `ifVersion`. */
    trash(mediaId: string, ifVersion: number): Promise<void>;
}

/** The server refused a request. 409 and 412 mean the other side changed. */
export class RemoteError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly version?: number | null,
    ) {
        super(message);
        this.name = "RemoteError";
    }

    /** Both sides changed: read the feed again and reconcile. */
    get isConflict(): boolean {
        return this.status === 409 || this.status === 412;
    }

    /** Retrying the same request will fail the same way. */
    get isPermanent(): boolean {
        return (
            this.status === 400 ||
            this.status === 403 ||
            this.status === 413 ||
            this.status === 415
        );
    }
}

/** The changes-feed cursor is older than the server keeps. Sync from the
 * start. */
export class CursorExpiredError extends Error {
    constructor() {
        super("The changes cursor has expired");
        this.name = "CursorExpiredError";
    }
}

/** MediaLit could not be reached. The engine retries with backoff. */
export class OfflineError extends Error {
    constructor(
        message: string,
        readonly cause?: unknown,
    ) {
        super(message);
        this.name = "OfflineError";
    }
}
