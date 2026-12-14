import { Upload, type UploadOptions } from "tus-js-client";
import { MediaLitUploadError, UploadAbortedError } from "./errors";
import { resolveSignature } from "./signature";
import type { UploadFileOptions, UploadSource, UploadedMedia } from "./types";

const DEFAULT_RETRY_DELAYS = [0, 3000, 5000, 10000];

/**
 * Bytes per request when the caller doesn't choose. Short requests survive
 * proxies and server timeouts that cut off a long one, and an interrupted
 * upload resumes from the last chunk. A multiple of the server's default
 * 8 MiB S3 part size, so chunks map onto whole parts.
 */
export const DEFAULT_CHUNK_SIZE = 48 * 1024 * 1024;

/** See `stallTimeoutMs`. Long enough for MediaLit to store a whole chunk. */
export const DEFAULT_STALL_TIMEOUT_MS = 2 * 60 * 1000;

const RETRYABLE_CLIENT_ERRORS = new Set([408, 409, 423, 429]);

/**
 * tus-js-client's default retry rule, plus 408 (request timeout) and 429
 * (rate limited): both mean "try again", not "this upload is wrong".
 *
 * A 409 on a PATCH is an offset mismatch, which a retry fixes by asking the
 * server for the offset again. A 409 on the POST that creates the upload
 * means the upload's unique path is taken, and retrying can't change that.
 */
export function shouldRetryUpload(err: {
    originalRequest?: { getMethod(): string } | null;
    originalResponse?: { getStatus(): number } | null;
}): boolean {
    const status = err.originalResponse ? err.originalResponse.getStatus() : 0;
    const method = err.originalRequest?.getMethod().toUpperCase();
    const online =
        typeof navigator === "undefined" || navigator.onLine !== false;
    if (status === 409 && method === "POST") return false;
    const retryable =
        status < 400 || status >= 500 || RETRYABLE_CLIENT_ERRORS.has(status);
    return online && retryable;
}

/**
 * Uploads a file to MediaLit with the tus resumable protocol. The upload stays
 * temporary until your backend seals it with the MediaLit SDK.
 */
export async function uploadFile(
    file: UploadSource,
    options: UploadFileOptions,
): Promise<UploadedMedia> {
    const { signal } = options;
    if (signal?.aborted) throw new UploadAbortedError();

    const { signature, endpoint } = await resolveSignature(
        options,
        signal,
    ).catch((err) => {
        throw signal?.aborted ? new UploadAbortedError() : err;
    });
    if (signal?.aborted) throw new UploadAbortedError();

    const blob =
        typeof Blob !== "undefined" && file instanceof Blob ? file : null;
    const fileName = options.fileName || (blob as File | null)?.name;
    if (!fileName) {
        throw new MediaLitUploadError(
            "Pass fileName when uploading a Blob or a stream",
        );
    }
    const { replacesVersion } = options;
    if (replacesVersion !== undefined) {
        if (!options.replaces) {
            throw new MediaLitUploadError("replacesVersion needs replaces");
        }
        if (!Number.isInteger(replacesVersion) || replacesVersion < 1) {
            throw new MediaLitUploadError(
                "replacesVersion must be a version, a whole number from 1",
            );
        }
    }

    return new Promise<UploadedMedia>((resolve, reject) => {
        let settled = false;
        let stallTimer: ReturnType<typeof setTimeout> | undefined;
        const settle = (finish: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(stallTimer);
            signal?.removeEventListener("abort", onAbort);
            finish();
        };

        const tusOptions: UploadOptions = {
            endpoint: `${endpoint.replace(/\/+$/, "")}/media/create/resumable`,
            headers: { "x-medialit-signature": signature },
            metadata: {
                fileName,
                mimeType:
                    options.mimeType ||
                    blob?.type ||
                    "application/octet-stream",
                access: options.access || "private",
                caption: options.caption || "",
                ...(options.uniquePath ? { uniquePath: "true" } : {}),
                ...(options.replaces ? { replaces: options.replaces } : {}),
                ...(replacesVersion !== undefined
                    ? { replacesVersion: String(replacesVersion) }
                    : {}),
            },
            retryDelays: options.retryDelays || DEFAULT_RETRY_DELAYS,
            onShouldRetry: (err) => {
                const retry = shouldRetryUpload(err);
                // Waiting to retry is not a stall: the next request
                // starts the clock again.
                if (retry) clearTimeout(stallTimer);
                return retry;
            },
            onBeforeRequest: () => moved(),
            onAfterResponse: () => moved(),
            onChunkComplete: () => moved(),
            chunkSize: options.chunkSize || DEFAULT_CHUNK_SIZE,
            removeFingerprintOnSuccess: true,
            ...(options.urlStorage ? { urlStorage: options.urlStorage } : {}),
            ...(options.fingerprint
                ? {
                      fingerprint: options.fingerprint as NonNullable<
                          UploadOptions["fingerprint"]
                      >,
                  }
                : {}),
            onProgress: (bytesSent, bytesTotal) => {
                moved();
                // React Native on Android counts a request that OkHttp
                // resends (after a dropped connection) twice, so its
                // progress can pass the file size. The upload itself is
                // fine: tus resumes from the offset the server reports.
                const bytesUploaded = bytesTotal
                    ? Math.min(bytesSent, bytesTotal)
                    : bytesSent;
                options.onProgress?.({
                    bytesUploaded,
                    bytesTotal,
                    percentage: bytesTotal
                        ? (bytesUploaded / bytesTotal) * 100
                        : 0,
                });
            },
            onSuccess: ({ lastResponse }) => {
                const media = parseMedia(lastResponse.getHeader("media"));
                settle(() =>
                    media
                        ? resolve(media)
                        : reject(
                              new MediaLitUploadError(
                                  "The upload finished but MediaLit did not return the media",
                              ),
                          ),
                );
            },
            onError: (err) => settle(() => reject(toUploadError(err))),
        };

        // tus-js-client's Node.js build reads streams; its types only list
        // browser inputs.
        const upload = new Upload(file as Blob, tusOptions);

        const onAbort = () => {
            upload.abort().catch(() => undefined);
            settle(() => reject(new UploadAbortedError()));
        };

        // A connection can hang without closing, and tus-js-client then
        // waits forever. Give up when nothing has moved for a while, the
        // way a lost connection fails, so the caller can try again.
        const stallMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
        function moved() {
            if (!stallMs || settled) return;
            clearTimeout(stallTimer);
            stallTimer = setTimeout(() => {
                upload.abort().catch(() => undefined);
                settle(() =>
                    reject(
                        new MediaLitUploadError(
                            `The upload stalled: nothing moved for ${Math.round(stallMs / 1000)} seconds`,
                        ),
                    ),
                );
            }, stallMs);
        }
        signal?.addEventListener("abort", onAbort, { once: true });

        const start = async () => {
            if (options.resume !== false) {
                const previous = await upload
                    .findPreviousUploads()
                    .catch(() => []);
                if (previous.length) {
                    upload.resumeFromPreviousUpload(previous[0]);
                }
            }
            if (!settled) {
                moved();
                upload.start();
            }
        };
        start();
    });
}

function parseMedia(header: string | undefined): UploadedMedia | null {
    if (!header) return null;
    try {
        const media = JSON.parse(header);
        return media?.mediaId ? media : null;
    } catch {
        return null;
    }
}

function toUploadError(err: Error): MediaLitUploadError {
    const response = (
        err as {
            originalResponse?: {
                getStatus(): number;
                getBody(): string;
            } | null;
        }
    ).originalResponse;
    const body = response?.getBody()?.trim();
    return new MediaLitUploadError(body || err.message, {
        status: response?.getStatus(),
        cause: err,
    });
}
