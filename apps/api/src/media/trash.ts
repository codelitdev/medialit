/**
 * The trash (issue #320). Deleting sealed media moves it here; it can be
 * restored with the same ID, URLs, group and name until it has been here
 * `MEDIA_TRASH_RETENTION_DAYS`, when `media.trash_purge` removes it.
 *
 * A trashed media's public files (its main file, thumbnail and public
 * derivatives) move to the `trash/public/` folder of its private folder, so
 * its public URL stops serving. Its private files stay where they are, and no
 * signed URLs are issued for it. Like deletes (issue #324), trashing doesn't
 * invalidate the CDN: cached copies expire on their own.
 *
 * Moving the files takes the media's claim. The request that trashes or
 * restores moves them at once, and `media.trash_files`, queued in the same
 * transaction, finishes the move if that request failed or died.
 */
import { randomBytes } from "node:crypto";
import { Constants } from "@medialit/models";
import {
    claimSealedMediaFiles,
    claimTrashedMedia,
    deleteClaimedMediaRecord,
    getDb,
    getTrashedMediaRecord,
    isMediaTrashed,
    listAppTrashForEmptying,
    listExpiredTrash,
    listTrashedMedia,
    releaseSealClaim,
    renewSealClaim,
    restoreMediaRecord,
    trashMediaRecord,
    trashSummary,
    type IfVersion,
    type MediaRecord,
} from "@/db";
import type { Executor } from "../db/derivatives";
import {
    cloudBucket,
    cloudPublicBucket,
    MEDIA_TRASH_RETENTION_DAYS,
} from "../config/constants";
import { copyObject, deleteObject, listKeys } from "../services/s3";
import { enqueue } from "../jobs/queue";
import { retryableError } from "../jobs/errors";
import type { JobDefinition } from "../jobs/runner";
import logger from "../services/log";
import { trackEvent } from "../services/events";
import {
    deleteMediaFolders,
    derivativeUrl,
    mediaFolder,
    queuePublishAfterRestore,
} from "./derivatives";
import { mediaKind } from "./kind";
import { joinPath, PathTakenError } from "./media-path";
import { MediaBusyError, PreconditionFailedError } from "./replace";

export const TRASH_FILES_JOB = "media.trash_files";
export const TRASH_PURGE_JOB = "media.trash_purge";
const TRASH_FILES_ATTEMPTS = 10;

/** How long trashing, restoring or deleting for good holds a media while
 * its files move. Renewed while they do. */
const TRASH_CLAIM_MS = 5 * 60 * 1000;

/** How long `media.trash_files` waits before it checks a move: the request
 * usually finishes it first. */
const TRASH_FILES_DELAY_MS = 60 * 1000;

const MOVE_CONCURRENCY = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A media that isn't in the trash. */
export class TrashedMediaNotFoundError extends Error {
    readonly status = 404;
    constructor(mediaId: string) {
        super(`The trash has no media ${mediaId}.`);
        this.name = "TrashedMediaNotFoundError";
    }
}

/** Where a trashed media's public files wait, in the private bucket. */
export function trashFolder(mediaId: string): string {
    return `${mediaFolder(mediaId, Constants.PathKey.PRIVATE)}trash/public/`;
}

/** When a media trashed at `trashedAt` is removed for good. */
export function purgeDate(trashedAt: Date): Date {
    return new Date(trashedAt.getTime() + MEDIA_TRASH_RETENTION_DAYS * DAY_MS);
}

async function inBatches<T>(
    items: T[],
    size: number,
    run: (item: T) => Promise<void>,
): Promise<void> {
    for (let start = 0; start < items.length; start += size) {
        await Promise.all(items.slice(start, start + size).map(run));
    }
}

/** Copies every object under one prefix to another, then deletes the
 * originals. A retry after a failure finishes what is left. */
async function moveObjects(
    from: { bucket: string; prefix: string },
    to: { bucket: string; prefix: string },
): Promise<number> {
    const keys = await listKeys(from.prefix, from.bucket);
    await inBatches(keys, MOVE_CONCURRENCY, async (key) => {
        await copyObject({
            sourceKey: key,
            sourceBucket: from.bucket,
            destinationKey: `${to.prefix}${key.slice(from.prefix.length)}`,
            destinationBucket: to.bucket,
        });
    });
    await inBatches(keys, MOVE_CONCURRENCY, async (key) => {
        await deleteObject({ Key: key, Bucket: from.bucket });
    });
    return keys.length;
}

/** Moves a media's public files to where its trash state says they
 * belong. The caller holds the media's claim. A permanent delete that
 * doesn't wait for the claim (deleting the app) can remove the row while
 * the files move: as anything that writes files after a delete, this then
 * removes what it wrote. */
async function placeFiles(record: MediaRecord): Promise<number> {
    const publicFiles = {
        bucket: cloudPublicBucket,
        prefix: mediaFolder(record.mediaId, Constants.PathKey.PUBLIC),
    };
    const trashed = {
        bucket: cloudBucket,
        prefix: trashFolder(record.mediaId),
    };
    try {
        return record.trashedAt
            ? await moveObjects(publicFiles, trashed)
            : await moveObjects(trashed, publicFiles);
    } finally {
        if ((await isMediaTrashed(getDb(), record.id)) === null) {
            await deleteMediaFolders(record.mediaId);
        }
    }
}

/** Runs `work` while renewing `token`'s claim on the media, then releases
 * the claim. */
async function holdingClaim<T>(
    mediaRowId: string,
    token: string,
    work: () => Promise<T>,
    options: { release?: boolean } = {},
): Promise<T> {
    const renewal = setInterval(() => {
        renewSealClaim({ mediaRowId, token, claimMs: TRASH_CLAIM_MS }).catch(
            (err) =>
                logger.warn(
                    { err, media_row_id: mediaRowId },
                    "Trash claim renewal failed",
                ),
        );
    }, TRASH_CLAIM_MS / 4);
    renewal.unref?.();
    try {
        return await work();
    } finally {
        clearInterval(renewal);
        if (options.release !== false) {
            await releaseSealClaim({ mediaRowId, token }).catch(() => {});
        }
    }
}

/** Moves the files of a media just trashed or restored, which the caller
 * has claimed. A failure is only logged: `media.trash_files` finishes. */
async function placeFilesNow(record: MediaRecord, token: string) {
    await holdingClaim(record.id, token, async () => {
        try {
            await placeFiles(record);
        } catch (err) {
            logger.warn(
                { err, media_id: record.mediaId },
                "Failed to move a trashed media's files; the trash_files job will retry",
            );
        }
    });
}

export async function enqueueTrashFiles(
    db: Executor,
    record: Pick<MediaRecord, "id" | "appId" | "mediaId">,
): Promise<void> {
    // No `mediaId`: a queued job for the media would hold off replacing
    // it, and this one only moves files.
    await enqueue(db, {
        type: TRASH_FILES_JOB,
        // `folderId` lets a retry clean up after a permanent delete.
        payload: { mediaRowId: record.id, folderId: record.mediaId },
        appId: record.appId,
        maxAttempts: TRASH_FILES_ATTEMPTS,
        delayMs: TRASH_FILES_DELAY_MS,
        dedupeKey: `${TRASH_FILES_JOB}:${record.id}`,
    });
}

const SOURCES = {
    "media.trashed": "media.delete",
    "media.restored": "media.restore",
    "media.deleted": "media.trash_delete",
} as const;

function report(
    event: "media.trashed" | "media.restored" | "media.deleted",
    record: MediaRecord,
    appId: string,
    message: string,
): void {
    const fields = {
        media_id: record.mediaId,
        app_id: appId,
        media_kind: mediaKind(record.mimeType),
        temp: false,
        ...(event === "media.deleted" ? { from_trash: true } : {}),
    };
    logger.info(fields, message);
    trackEvent({
        event,
        source: SOURCES[event],
        appId,
        userId: String(record.userId),
        properties: fields,
    });
}

/**
 * Moves a sealed media to the trash. With `ifVersion`, only a media still
 * at that version; a stale or missing one throws `PreconditionFailedError`.
 * A media another write holds throws `MediaBusyError`. Returns false when
 * there was no such media.
 */
export async function trashMedia(input: {
    userId: string;
    appId: string;
    mediaId: string;
    ifVersion?: IfVersion;
}): Promise<boolean> {
    const token = randomBytes(16).toString("hex");
    const result = await trashMediaRecord({
        ...input,
        token,
        claimMs: TRASH_CLAIM_MS,
        inTransaction: (tx, record) => enqueueTrashFiles(tx, record),
    });
    if (result.status === "stale") {
        throw new PreconditionFailedError(input.mediaId, result.version);
    }
    if (result.status === "busy") throw new MediaBusyError(input.mediaId);
    if (result.status === "missing") return false;
    await placeFilesNow(result.record, token);
    report("media.trashed", result.record, input.appId, "media trashed");
    return true;
}

/**
 * Takes a media out of the trash with the same ID, URLs, group and name.
 * Throws `TrashedMediaNotFoundError` when the trash has no such media,
 * `PathTakenError` when another media now holds its unique path, and
 * `MediaBusyError` while another write holds it.
 */
export async function restoreMedia(input: {
    userId: string;
    appId: string;
    mediaId: string;
}): Promise<MediaRecord> {
    const token = randomBytes(16).toString("hex");
    const result = await restoreMediaRecord({
        ...input,
        token,
        claimMs: TRASH_CLAIM_MS,
        inTransaction: async (tx, record) => {
            await enqueueTrashFiles(tx, record);
            await queuePublishAfterRestore(tx, record.id);
        },
    });
    if (result.status === "missing") {
        throw new TrashedMediaNotFoundError(input.mediaId);
    }
    if (result.status === "busy") throw new MediaBusyError(input.mediaId);
    if (result.status === "path_taken") {
        const trashed = await getTrashedMediaRecord(input);
        throw new PathTakenError(
            joinPath(
                trashed?.group || "/",
                trashed?.originalFileName ?? input.mediaId,
            ),
        );
    }
    await placeFilesNow(result.record, token);
    report("media.restored", result.record, input.appId, "media restored");
    return result.record;
}

/** Deletes a claimed trashed media's files and row. False when its claim
 * was lost meanwhile, and the row stays. */
async function removeClaimed(
    record: MediaRecord,
    token: string,
): Promise<boolean> {
    const removed = await holdingClaim(
        record.id,
        token,
        async () => {
            await deleteMediaFolders(record.mediaId);
            return await deleteClaimedMediaRecord({
                mediaRowId: record.id,
                token,
            });
        },
        { release: false },
    );
    if (!removed) {
        await releaseSealClaim({ mediaRowId: record.id, token }).catch(
            () => {},
        );
        return false;
    }
    // A move finishing late may have put files back meanwhile.
    await deleteMediaFolders(record.mediaId).catch((err) =>
        logger.error(
            { err, media_id: record.mediaId },
            "Failed to remove files left after deleting trashed media",
        ),
    );
    return true;
}

/** Deletes one trashed media for good, by its row. */
async function purgeTrashed(record: MediaRecord): Promise<boolean> {
    const token = randomBytes(16).toString("hex");
    const claim = await claimTrashedMedia({
        mediaRowId: record.id,
        token,
        claimMs: TRASH_CLAIM_MS,
    });
    if (claim.status === "missing") return false;
    if (claim.status === "busy") throw new MediaBusyError(record.mediaId);
    if (!(await removeClaimed(claim.record, token))) {
        throw new MediaBusyError(record.mediaId);
    }
    report("media.deleted", claim.record, record.appId, "media deleted");
    return true;
}

/**
 * Deletes a media in the trash for good. Throws `TrashedMediaNotFoundError`
 * when the trash has no such media.
 */
export async function deleteTrashedMedia(input: {
    userId: string;
    appId: string;
    mediaId: string;
}): Promise<void> {
    const record = await getTrashedMediaRecord(input);
    if (!record || !(await purgeTrashed(record))) {
        throw new TrashedMediaNotFoundError(input.mediaId);
    }
}

const EMPTY_BATCH = 100;
const EMPTY_CONCURRENCY = 10;

/** Deletes everything in the app's trash for good. */
export async function emptyTrash(input: {
    userId: string;
    appId: string;
}): Promise<{ deleted: number; failed: number }> {
    let deleted = 0;
    const failedIds = new Set<string>();
    for (;;) {
        const batch = (
            await listAppTrashForEmptying({
                ...input,
                limit: EMPTY_BATCH + failedIds.size,
            })
        ).filter((record) => !failedIds.has(record.id));
        if (batch.length === 0) break;
        await inBatches(batch, EMPTY_CONCURRENCY, async (record) => {
            try {
                if (await purgeTrashed(record)) deleted++;
            } catch (err) {
                failedIds.add(record.id);
                logger.error(
                    { err, media_id: record.mediaId },
                    "Failed to delete trashed media",
                );
            }
        });
    }
    return { deleted, failed: failedIds.size };
}

/** A media in the trash, as the API returns it. */
export type TrashItem = {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    sha256: string | null;
    uniquePath: boolean;
    version: number;
    access: "public" | "private";
    /** A signed URL of its thumbnail, or "". */
    thumbnail: string;
    caption?: string;
    group?: string;
    createdAt: Date;
    trashedAt: Date;
    /** When it will be removed for good. */
    deleteAt: Date;
};

export async function trashItem(record: MediaRecord): Promise<TrashItem> {
    const trashedAt = record.trashedAt ?? new Date();
    return {
        mediaId: record.mediaId,
        originalFileName: record.originalFileName,
        mimeType: record.mimeType,
        size: record.size,
        sha256: record.sha256 ?? null,
        uniquePath: record.uniquePath,
        version: record.version,
        access: record.accessControl === "public" ? "public" : "private",
        thumbnail: record.thumbnailGenerated
            ? await derivativeUrl(
                  record.mediaId,
                  "private",
                  "trash/public/thumb.webp",
              ).catch(() => "")
            : "",
        caption: record.caption,
        group: record.group,
        createdAt: record.createdAt,
        trashedAt,
        deleteAt: purgeDate(trashedAt),
    };
}

/** A page of the app's trash, with how many media it holds and their
 * bytes. */
export async function listTrash(input: {
    userId: string;
    appId: string;
    page?: number;
    limit?: number;
}): Promise<{ items: TrashItem[]; total: number; size: number }> {
    const [items, summary] = await Promise.all([
        listTrashedMedia({
            userId: input.userId,
            appId: input.appId,
            page: input.page,
            recordsPerPage: input.limit,
        }),
        trashSummary(input),
    ]);
    return {
        items: await Promise.all(items.map(trashItem)),
        total: summary.count,
        size: summary.size,
    };
}

const PURGE_BATCH = 100;

/** Deletes for good what has been in the trash longer than
 * `MEDIA_TRASH_RETENTION_DAYS`, in every app. */
export async function purgeExpiredTrash(
    signal?: AbortSignal,
): Promise<{ deleted: number; failed: number }> {
    const before = new Date(Date.now() - MEDIA_TRASH_RETENTION_DAYS * DAY_MS);
    let deleted = 0;
    const failedIds = new Set<string>();
    for (;;) {
        signal?.throwIfAborted();
        const batch = (
            await listExpiredTrash({
                before,
                limit: PURGE_BATCH + failedIds.size,
            })
        ).filter((record) => !failedIds.has(record.id));
        if (batch.length === 0) break;
        await inBatches(batch, EMPTY_CONCURRENCY, async (record) => {
            try {
                if (await purgeTrashed(record)) deleted++;
            } catch (err) {
                failedIds.add(record.id);
                logger.warn(
                    { err, media_id: record.mediaId },
                    "Failed to remove expired trashed media; the next run retries",
                );
            }
        });
    }
    if (deleted > 0 || failedIds.size > 0) {
        logger.info(
            { deleted, failed: failedIds.size },
            "Removed expired trashed media",
        );
    }
    return { deleted, failed: failedIds.size };
}

export const trashJobDefinitions: JobDefinition[] = [
    {
        type: TRASH_FILES_JOB,
        class: "io",
        maxAttempts: TRASH_FILES_ATTEMPTS,
        timeoutMs: 30 * 60 * 1000,
        handler: async (
            payload: { mediaRowId?: string; folderId?: string } | undefined,
        ) => {
            const mediaRowId = payload?.mediaRowId;
            if (!mediaRowId) return { moved: 0 };
            const token = randomBytes(16).toString("hex");
            const record = await claimSealedMediaFiles({
                mediaRowId,
                token,
                claimMs: TRASH_CLAIM_MS,
            });
            if (!record) {
                if ((await isMediaTrashed(getDb(), mediaRowId)) === null) {
                    // Deleted for good, maybe while an earlier attempt
                    // was moving files: remove anything it left.
                    if (payload?.folderId) {
                        await deleteMediaFolders(payload.folderId);
                    }
                    return { moved: 0 };
                }
                throw retryableError(
                    "The media is held by another write",
                    "internal",
                );
            }
            const moved = await holdingClaim(record.id, token, () =>
                placeFiles(record),
            );
            return { moved, trashed: Boolean(record.trashedAt) };
        },
    },
    {
        type: TRASH_PURGE_JOB,
        class: "io",
        maxAttempts: 1,
        timeoutMs: 60 * 60 * 1000,
        handler: async (_payload, { signal }) => purgeExpiredTrash(signal),
    },
];
