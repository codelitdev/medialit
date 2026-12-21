/**
 * The `app.purge` job (issue #324): removes every file of a deleted app.
 *
 * Deleting an app only marks it deleted. The job then deletes its media
 * through the same path as deleting files one by one, so the changes feed
 * records each delete, every derivative goes with its media row, and the
 * post-delete sweep runs. Unfinished uploads lose their row first, so an
 * upload that finishes later finds no row and removes its own files.
 *
 * A pass walks the app's media in row-ID order. Anything it couldn't delete,
 * or that appeared during the pass, fails the attempt as retryable, and the
 * next attempt starts over on what is left.
 *
 * It does not invalidate the CDN, on purpose, the same as deleting one file:
 * CloudFront bills each invalidation path, two per media, so a large app
 * would cost real money, and cached copies expire on their own (5 minutes
 * by default, see MEDIA_CACHE_CONTROL). Making deletes take effect at once
 * would be a change to every delete, not just this job.
 */
import {
    countAppMediaRows,
    deleteUploadingMediaRecord,
    getAppById,
    listAppMediaForPurge,
} from "@/db";
import { permanentError, retryableError } from "../jobs/errors";
import type { JobDefinition } from "../jobs/runner";
import logger from "../services/log";
import { removeStoredUpload } from "./cleanup";
import {
    APP_PURGE_ATTEMPTS,
    APP_PURGE_JOB,
    type AppPurgePayload,
} from "./purge-queue";
import mediaService from "./service";

/** Rows read per query. `deleteMediaMany` deletes them 10 at a time. */
const PURGE_BATCH = 100;

export type AppPurgeResult = {
    deleted: number;
    failed: number;
};

/**
 * Deletes the media of a deleted app. Throws a retryable error when media
 * is left afterwards.
 */
export async function purgeApp(
    appRowId: string,
    signal?: AbortSignal,
): Promise<AppPurgeResult> {
    const app = await getAppById(appRowId);
    // Gone: deleting the account removed it and its media rows.
    if (!app) return { deleted: 0, failed: 0 };
    if (!app.deleted) {
        throw permanentError("The app is not deleted");
    }

    let deleted = 0;
    let failed = 0;
    let afterId: string | undefined;
    for (;;) {
        signal?.throwIfAborted();
        const batch = await listAppMediaForPurge({
            appRowId,
            afterId,
            limit: PURGE_BATCH,
        });
        if (batch.length === 0) break;
        afterId = batch[batch.length - 1].id;

        const uploaded = batch.filter((media) => media.uploaded !== false);
        if (uploaded.length > 0) {
            const result = await mediaService.deleteMediaMany({
                userId: app.userId,
                appId: app.id,
                mediaIds: uploaded.map((media) => media.mediaId),
                // Trashed media too, and nothing goes to the trash.
                permanent: true,
            });
            deleted += result.deleted;
            failed += result.failed;
        }

        for (const media of batch.filter((row) => row.uploaded === false)) {
            signal?.throwIfAborted();
            try {
                // Row first, as the stale upload cleanup does. False means
                // the upload just finished: the next attempt deletes it.
                if (!(await deleteUploadingMediaRecord(media.mediaId))) {
                    continue;
                }
                await removeStoredUpload(media);
                deleted++;
            } catch (err) {
                failed++;
                logger.error(
                    { err, media_id: media.mediaId, app_id: app.appId },
                    "Failed to remove an unfinished upload of a deleted app",
                );
            }
        }
    }

    const left = await countAppMediaRows(appRowId);
    logger.info(
        { app_id: app.appId, deleted, failed, left },
        "Purged a deleted app's media",
    );
    if (left > 0) {
        throw retryableError(
            `${left} media items of the deleted app are left`,
            "storage",
            { deleted, failed, left },
        );
    }
    return { deleted, failed };
}

export const appPurgeJob: JobDefinition<AppPurgePayload> = {
    type: APP_PURGE_JOB,
    class: "io",
    maxAttempts: APP_PURGE_ATTEMPTS,
    // Ten files at a time, each a few storage calls. A larger app runs
    // into the next attempt, which resumes where this one stopped.
    timeoutMs: 6 * 60 * 60 * 1000,
    handler: async (payload, { job, signal }) => {
        const appRowId = payload?.appId ?? job.appId;
        if (!appRowId) throw permanentError("app.purge needs an app ID");
        return purgeApp(appRowId, signal);
    },
};
