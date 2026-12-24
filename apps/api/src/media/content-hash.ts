/**
 * SHA-256 of each media's main file (issue #305), so clients can tell
 * whether a local file changed, is already uploaded, or downloaded intact.
 *
 * Uploads hash their bytes as they stream. When that isn't possible (a tus
 * upload resumed on another replica or after a restart) or the hash doesn't
 * cover exactly the stored bytes, the `media.hash` job reads the file back.
 * The `media.hash_backfill` job queues it for rows from before hashes.
 */
import { createHash, type Hash } from "crypto";
import { createReadStream } from "fs";
import { Transform, type Readable } from "stream";
import {
    getDb,
    countMediaHashJobsInFlight,
    getMediaRowForHashing,
    listMediaMissingSha256,
    setMissingMediaSha256,
} from "@/db";
import type { Executor } from "../db/derivatives";
import { enqueue } from "../jobs/queue";
import type { JobDefinition, PeriodicJob } from "../jobs/runner";
import { retryableError } from "../jobs/errors";
import { hashObject } from "../services/s3";
import logger from "../services/log";
import mainFileLocation from "./utils/main-file-location";

/** A hash as stored and returned: 64 lowercase hex characters. */
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** Hashes bytes as they pass and counts them. */
export class StreamingSha256 {
    private readonly hash: Hash = createHash("sha256");
    bytes = 0;

    update(chunk: Buffer | Uint8Array): void {
        this.hash.update(chunk);
        this.bytes += chunk.length;
    }

    digest(): string {
        return this.hash.digest("hex");
    }
}

export function sha256Of(body: Buffer | Uint8Array): string {
    return createHash("sha256").update(body).digest("hex");
}

export async function sha256OfFile(filePath: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(filePath)) hash.update(chunk);
    return hash.digest("hex");
}

/** What an upload hashed: kept only when it covers exactly `size` bytes. */
export interface UploadHash {
    sha256: string;
    bytes: number;
}

export function hashForStoredSize(
    hash: UploadHash | undefined,
    size: number,
): string | null {
    return hash && hash.bytes === size ? hash.sha256 : null;
}

// --- tus ---------------------------------------------------------------

interface TusHashState {
    hasher: StreamingSha256;
    lastWriteAt: number;
}

/** In-progress tus hashes in this process, by upload ID. A tus upload's
 * PATCH requests carry its bytes in order, so one hash can follow them as
 * long as they all reach this process. */
const tusHashes = new Map<string, TusHashState>();

type TusWrite = (src: Readable, id: string, offset: number) => Promise<number>;

/**
 * Hashes the bytes of each tus upload as the store writes them. The hash
 * continues only while each write starts where the last one ended; a write
 * that fails, or one that starts elsewhere (a resume on another replica or
 * after a restart), drops it, and the upload is hashed after it finishes.
 */
export function hashTusWrites(
    store: { write: TusWrite },
    { idleMs }: { idleMs: number },
): void {
    const write = store.write.bind(store);
    store.write = async (src, id, offset) => {
        dropIdleTusHashes(idleMs);
        let state = tusHashes.get(id);
        if (state && state.hasher.bytes !== offset) {
            tusHashes.delete(id);
            state = undefined;
        }
        if (!state && offset === 0) {
            state = { hasher: new StreamingSha256(), lastWriteAt: Date.now() };
            tusHashes.set(id, state);
        }
        if (!state) return await write(src, id, offset);

        const hasher = state.hasher;
        const tap = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                hasher.update(chunk);
                done(null, chunk);
            },
        });
        // Without its own listener, destroying tap with the source error would
        // surface as an uncaught 'error' event and stop the process; the store
        // write still rejects when it reads the destroyed stream.
        tap.on("error", () => {});
        src.on("error", (err) => tap.destroy(err));
        src.pipe(tap);
        try {
            const newOffset = await write(tap, id, offset);
            state.lastWriteAt = Date.now();
            if (hasher.bytes !== newOffset) tusHashes.delete(id);
            return newOffset;
        } catch (err) {
            tusHashes.delete(id);
            throw err;
        }
    };
}

/** Takes the finished hash of a tus upload, or undefined when this process
 * didn't see all of it. */
export function takeTusHash(id: string): UploadHash | undefined {
    const state = tusHashes.get(id);
    tusHashes.delete(id);
    if (!state) return undefined;
    return { sha256: state.hasher.digest(), bytes: state.hasher.bytes };
}

function dropIdleTusHashes(idleMs: number): void {
    const cutoff = Date.now() - idleMs;
    for (const [id, state] of tusHashes) {
        if (state.lastWriteAt < cutoff) tusHashes.delete(id);
    }
}

/** For tests. */
export function tusHashCount(): number {
    return tusHashes.size;
}

// --- jobs --------------------------------------------------------------

export const MEDIA_HASH_JOB = "media.hash";
export const MEDIA_HASH_BACKFILL_JOB = "media.hash_backfill";

/** Lower priority than uploads' derivative jobs (100). */
const HASH_PRIORITY = 200;
/** At most this many backfill hashes are queued or running at once, so a
 * large backlog drains at the workers' pace without flooding the queue. */
const BACKFILL_IN_FLIGHT = 500;
/** Leaves uploads that just finished to the job their upload queued. */
const BACKFILL_MIN_AGE_MS = 10 * 60 * 1000;

type HashPayload = { mediaRowId: string };

/** Queues the `media.hash` job for a media row, once. */
export async function queueMediaHash(
    db: Executor,
    input: { mediaRowId: string; appId: string; delayMs?: number },
): Promise<string | null> {
    return await enqueue(db, {
        type: MEDIA_HASH_JOB,
        payload: { mediaRowId: input.mediaRowId } satisfies HashPayload,
        mediaId: input.mediaRowId,
        appId: input.appId,
        maxAttempts: 5,
        priority: HASH_PRIORITY,
        delayMs: input.delayMs,
        dedupeKey: `${MEDIA_HASH_JOB}:${input.mediaRowId}`,
    });
}

/** Reads a media's main file back and records its hash. */
export async function hashStoredMedia(
    mediaRowId: string,
    signal?: AbortSignal,
): Promise<{ sha256: string | null; reason?: string }> {
    const row = await getMediaRowForHashing(mediaRowId);
    if (!row) return { sha256: null, reason: "missing" };
    if (row.sha256) return { sha256: row.sha256, reason: "already_hashed" };
    if (!row.uploaded) return { sha256: null, reason: "not_uploaded" };

    let result: { sha256: string; size: number };
    try {
        result = await hashObject({
            ...mainFileLocation(row),
            abortSignal: signal,
        });
    } catch (err: any) {
        // A seal may have moved the file meanwhile; the next attempt reads
        // it from where the row says it is then.
        throw retryableError(
            `Couldn't read the file to hash it: ${err?.name ?? "error"}`,
            "storage",
        );
    }
    const stored = await setMissingMediaSha256({
        mediaRowId,
        fileName: row.fileName,
        mimeType: row.mimeType,
        contentVersion: row.contentVersion,
        sha256: result.sha256,
    });
    if (!stored) {
        // A seal converted the file, which records its own hash, or a
        // replacement changed it, and queued a hash of the new content.
        const now = await getMediaRowForHashing(mediaRowId);
        return { sha256: now?.sha256 ?? null, reason: "changed" };
    }
    return { sha256: result.sha256 };
}

export const mediaHashJob: JobDefinition<HashPayload> = {
    type: MEDIA_HASH_JOB,
    class: "io",
    maxAttempts: 5,
    timeoutMs: 2 * 60 * 60 * 1000,
    handler: async (payload, { signal }) =>
        await hashStoredMedia(payload.mediaRowId, signal),
};

/** Tops the queued and running `media.hash` jobs up to a batch, from rows
 * with no hash. */
export async function backfillMediaHashes(): Promise<{ queued: number }> {
    const inFlight = await countMediaHashJobsInFlight();
    const limit = BACKFILL_IN_FLIGHT - inFlight;
    if (limit <= 0) return { queued: 0 };
    const rows = await listMediaMissingSha256({
        createdBefore: new Date(Date.now() - BACKFILL_MIN_AGE_MS),
        limit,
    });
    let queued = 0;
    for (const row of rows) {
        const id = await queueMediaHash(getDb(), {
            mediaRowId: row.id,
            appId: row.appId,
        });
        if (id) queued++;
    }
    if (queued > 0) logger.info({ count: queued }, "media hashes queued");
    return { queued };
}

export const mediaHashBackfillJob: JobDefinition = {
    type: MEDIA_HASH_BACKFILL_JOB,
    class: "io",
    maxAttempts: 1,
    timeoutMs: 10 * 60 * 1000,
    handler: async () => await backfillMediaHashes(),
};

export const mediaHashBackfillPeriodic: PeriodicJob = {
    type: MEDIA_HASH_BACKFILL_JOB,
    everyMs: 5 * 60 * 1000,
};
