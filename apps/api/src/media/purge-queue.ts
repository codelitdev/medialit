/**
 * Queues the `app.purge` job (issue #324). Kept apart from `app-purge.ts`,
 * which needs the media service, so the repository can queue the job in the
 * soft delete's transaction without importing it.
 */
import { enqueue, type Executor } from "../jobs/queue";

export const APP_PURGE_JOB = "app.purge";

/** A purge resumes where the last attempt stopped, so attempts are cheap. */
export const APP_PURGE_ATTEMPTS = 10;

export type AppPurgePayload = { appId: string };

/**
 * Queues a purge of a deleted app's files, unless one is already queued or
 * running. `appRowId` is the app's internal ID.
 */
export async function enqueueAppPurge(
    db: Executor,
    appRowId: string,
): Promise<string | null> {
    return enqueue(db, {
        type: APP_PURGE_JOB,
        payload: { appId: appRowId } satisfies AppPurgePayload,
        appId: appRowId,
        maxAttempts: APP_PURGE_ATTEMPTS,
        dedupeKey: `${APP_PURGE_JOB}:${appRowId}`,
    });
}
