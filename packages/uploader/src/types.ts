import type { UrlStorage } from "tus-js-client";

export type Access = "public" | "private";

/**
 * A `File` or `Blob` in the browser. In Node.js, a stream from
 * `fs.createReadStream`, which can be resumed after a dropped connection.
 */
export type UploadSource =
    | Blob
    | { readonly path: unknown; pipe(destination: never): unknown };

/** The media object MediaLit returns once an upload finishes. */
export interface UploadedMedia {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    /** SHA-256 of the file's bytes, lowercase hex. Null when the server
     * hashes it in the background; missing on older servers. */
    sha256?: string | null;
    /** Uploaded with `uniquePath`. Missing on older servers. */
    uniquePath?: boolean;
    access: Access;
    /** Signed URL until the media is sealed and public. */
    file: string;
    /** Empty when MediaLit did not generate a thumbnail. */
    thumbnail: string;
    caption?: string;
    group?: string;
}

/** What your backend returns after asking MediaLit for an upload signature. */
export interface UploadSignature {
    signature: string;
    /** MediaLit API URL that the browser can reach. */
    endpoint: string;
}

export interface UploadProgress {
    bytesUploaded: number;
    bytesTotal: number;
    /** 0 to 100. */
    percentage: number;
}

export interface SignatureOptions {
    /**
     * Your backend route that returns `{ signature, endpoint }`. It is called
     * with `POST` and the browser's cookies.
     */
    signatureEndpoint?: string;
    /** Use instead of `signatureEndpoint` when you need to fetch it yourself. */
    getSignature?: () => Promise<UploadSignature>;
}

export interface UploadFileOptions extends SignatureOptions {
    /** Defaults to `private`. */
    access?: Access;
    caption?: string;
    /** Keep the file at a unique path: the signature's group is its folder,
     * such as `/photos/2026`, and the file name its name. An upload to a
     * path a sealed file already has fails with a 409. Always on when the
     * signature's group starts with `/`. */
    uniquePath?: boolean;
    /** The ID of a sealed file whose content this upload replaces when it is
     * sealed. The signature must be created with `replaces` set to the same
     * ID. The file keeps its ID, URLs, path, caption and access, and the new
     * file must have the same extension. */
    replaces?: string;
    /** With `replaces`: replace only if the file is still at this version,
     * its `version`. Otherwise the upload fails with a
     * `MediaLitUploadError` with status 412, when it starts or when it is
     * sealed. */
    replacesVersion?: number;
    /** Required for a `Blob` that is not a `File`, and for a Node.js stream. */
    fileName?: string;
    /** Defaults to the `Blob`'s type. */
    mimeType?: string;
    /** Bytes per request. Defaults to 48 MiB, so big files go up in short,
     * resumable requests. */
    chunkSize?: number;
    /** Milliseconds to wait before each retry. */
    retryDelays?: number[];
    /** Fail the upload when nothing moves for this many milliseconds: no
     * bytes sent and no answer from MediaLit, as when a connection hangs
     * without closing. It fails like a lost connection, so the caller can
     * try again. Defaults to 2 minutes; 0 waits forever. */
    stallTimeoutMs?: number;
    /** Resume an interrupted upload of the same file. Defaults to `true`. */
    resume?: boolean;
    /** Where unfinished uploads are remembered, so `resume` can find them:
     * a tus-js-client `UrlStorage`. Defaults to `localStorage` in the
     * browser. Pass one in React Native, which has no `localStorage`, to
     * resume after the app restarts. */
    urlStorage?: UrlStorage;
    /** The key an upload is remembered under in `urlStorage`: a
     * tus-js-client `fingerprint`. The default suits browser files and, in
     * React Native, `{ uri, name, size }` file objects. */
    fingerprint?: (
        file: UploadSource,
        options: unknown,
    ) => Promise<string | null>;
    signal?: AbortSignal;
    onProgress?: (progress: UploadProgress) => void;
}
