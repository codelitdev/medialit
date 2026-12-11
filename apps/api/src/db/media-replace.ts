/**
 * Updating media in place (issue #308): replacing a sealed media's content
 * with a replacement upload's, and changing its path or caption. The media
 * keeps its ID, and with it its URLs.
 */
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, type AppDb } from "./client.js";
import {
    listDerivatives,
    upsertDerivative,
    type DerivativeRecord,
    type Executor,
} from "./derivatives.js";
import {
    findSealedMediaIdAtPath,
    isPathTakenViolation,
    mapMedia,
    type MediaRecord,
} from "./repository.js";
import { media, type MediaMetadata } from "./schema/index.js";

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

/** The sealed media in the app that a replacement upload names, or null. */
export async function findReplaceTarget(input: {
    userId: string;
    appId: string;
    mediaId: string;
}): Promise<MediaRecord | null> {
    const [row] = await getDb()
        .select()
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                eq(media.mediaId, input.mediaId),
                eq(media.temp, false),
                eq(media.uploaded, true),
            ),
        )
        .limit(1);
    return row ? mapMedia(row) : null;
}

/**
 * True while anything still works on the media: a job queued or running
 * for it (a derivative, publishing), or a derivative not finished.
 * Its content can't be replaced until then, so nothing made from the old
 * content lands after the new content.
 */
export async function isMediaBusy(
    db: Executor,
    mediaRowId: string,
): Promise<boolean> {
    const result = await db.execute(
        // A hash job only fills in a missing SHA-256, so it doesn't count.
        sql`SELECT 1 FROM jobs WHERE media_id = ${mediaRowId}
                AND status IN ('queued', 'running') AND type <> 'media.hash'
            UNION ALL
            SELECT 1 FROM derivatives WHERE media_id = ${mediaRowId}
                AND status IN ('queued', 'processing')
            LIMIT 1`,
    );
    return result.rows.length > 0;
}

/**
 * Claims a sealed media for one replacement seal before it writes to the
 * media's files: sets the media's `seal_claim` to the seal's `token` and
 * `sealing_until` to `claimMs` from now, unless another replacement holds an
 * unexpired claim. One replacement writes to a media's files at a time; the
 * seal renews the claim with `renewSealClaim` before each write, and
 * `commitReplace` clears it. False when another replacement holds it or the
 * media is gone.
 */
export async function claimReplaceTarget(input: {
    targetRowId: string;
    token: string;
    claimMs: number;
}): Promise<boolean> {
    const rows = await getDb()
        .update(media)
        .set({
            sealClaim: input.token,
            sealingUntil: sql`now() + make_interval(secs => ${input.claimMs / 1000})`,
        })
        .where(
            and(
                eq(media.id, input.targetRowId),
                eq(media.temp, false),
                eq(media.uploaded, true),
                or(
                    isNull(media.sealingUntil),
                    lt(media.sealingUntil, sql`now()`),
                    eq(media.sealClaim, input.token),
                ),
            ),
        )
        .returning({ id: media.id });
    return rows.length > 0;
}

export type ReplaceContent = {
    /** `main.{ext}`, or `main.webp` when seal converted it. */
    fileName: string;
    mimeType: string;
    size: number;
    sha256: string | null;
    thumbnailGenerated: boolean;
    /** The thumbnail's size, recorded as its `thumbnail` derivative. */
    thumbnailSize: number;
    metadata: MediaMetadata | null;
    processingStatus: "ready" | "failed" | "processing";
    processingError?: string;
};

export type ReplaceCommit =
    | {
          status: "committed";
          /** The replaced media's row ID. */
          targetRowId: string;
          /** The replaced media as it was before. */
          before: MediaRecord;
          /** Its derivatives before, now deleted; their files are next. */
          oldDerivatives: DerivativeRecord[];
      }
    | { status: "lost" | "missing" | "target_gone" | "busy" };

/**
 * Commits a replacement upload's seal in one transaction: checks the
 * upload's seal claim, locks the media it replaces and checks the seal
 * still holds its claim too, gives that media the new content's details
 * and a new content version, and drops its old derivatives. The upload's own
 * row stays, marked replaced, so a retried seal answers with the replaced
 * media; it no longer counts toward storage. `inTransaction` runs last, in
 * the same transaction, with the replaced media's row ID.
 */
export async function commitReplace(input: {
    uploadRowId: string;
    token: string;
    content: ReplaceContent;
    inTransaction: (tx: Tx, targetRowId: string) => Promise<void>;
}): Promise<ReplaceCommit> {
    return await getDb().transaction(async (tx): Promise<ReplaceCommit> => {
        const [upload] = await tx
            .select()
            .from(media)
            .where(eq(media.id, input.uploadRowId))
            .for("update");
        if (!upload) return { status: "missing" };
        if (
            !upload.temp ||
            upload.replacedAt ||
            upload.sealClaim !== input.token ||
            !upload.replacesMediaId
        ) {
            return { status: "lost" };
        }
        const [target] = await tx
            .select()
            .from(media)
            .where(
                and(
                    eq(media.appId, upload.appId),
                    eq(media.userId, upload.userId),
                    eq(media.mediaId, upload.replacesMediaId),
                    eq(media.temp, false),
                    eq(media.uploaded, true),
                ),
            )
            .for("update");
        if (!target) return { status: "target_gone" };
        // Another replacement took over an expired claim, and may have
        // written to the media's files since.
        if (target.sealClaim !== input.token) return { status: "busy" };
        if (await isMediaBusy(tx, target.id)) return { status: "busy" };

        const oldDerivatives = await listDerivatives(tx, target.id);
        await tx.execute(
            sql`DELETE FROM derivatives WHERE media_id = ${target.id}`,
        );
        const { content } = input;
        await tx
            .update(media)
            .set({
                fileName: content.fileName,
                mimeType: content.mimeType,
                size: content.size,
                sha256: content.sha256,
                thumbnailGenerated: content.thumbnailGenerated,
                metadata: content.metadata,
                processingStatus: content.processingStatus,
                processingError: content.processingError ?? null,
                contentVersion: sql`${media.contentVersion} + 1`,
                sealClaim: null,
                sealingUntil: null,
                updatedAt: new Date(),
            })
            .where(eq(media.id, target.id));
        if (content.thumbnailGenerated) {
            // Seal copied it to the public bucket.
            await upsertDerivative(tx, {
                mediaRowId: target.id,
                name: "thumbnail",
                status: "ready",
                key: "thumb.webp",
                mimeType: "image/webp",
                size: content.thumbnailSize,
                bucket: "public",
            });
        }

        await tx
            .update(media)
            .set({
                replacedAt: new Date(),
                sealClaim: null,
                sealingUntil: null,
                size: 0,
                thumbnailGenerated: false,
                updatedAt: new Date(),
            })
            .where(eq(media.id, upload.id));
        await tx.execute(
            sql`DELETE FROM derivatives WHERE media_id = ${upload.id}`,
        );
        // A hash queued for the upload; the replaced media gets its own.
        await tx.execute(
            sql`UPDATE jobs SET status = 'cancelled', finished_at = now()
                WHERE media_id = ${upload.id} AND status = 'queued'`,
        );

        await input.inTransaction(tx, target.id);
        return {
            status: "committed",
            targetRowId: target.id,
            before: mapMedia(target),
            oldDerivatives,
        };
    });
}

export type MediaDetailsUpdate = {
    /** The new group; null clears it. With a unique path, the folder. */
    group?: string | null;
    /** The new name. */
    originalFileName?: string;
    /** The new caption; null clears it. */
    caption?: string | null;
};

export type MediaDetailsResult =
    | { status: "updated"; before: MediaRecord; after: MediaRecord }
    | { status: "missing" }
    | { status: "path_taken" };

/**
 * Changes a sealed media's group, name or caption. A media with a unique
 * path keeps it unique: 409 when another sealed media in the app is at the
 * new path, ignoring case. `inTransaction` runs in the same transaction
 * when something changed.
 */
export async function updateMediaDetails(input: {
    userId: string;
    appId: string;
    mediaId: string;
    update: MediaDetailsUpdate;
    inTransaction?: (
        tx: Tx,
        change: { before: MediaRecord; after: MediaRecord },
    ) => Promise<void>;
}): Promise<MediaDetailsResult> {
    try {
        return await getDb().transaction(
            async (tx): Promise<MediaDetailsResult> => {
                const [row] = await tx
                    .select()
                    .from(media)
                    .where(
                        and(
                            eq(media.userId, input.userId),
                            eq(media.appId, input.appId),
                            eq(media.mediaId, input.mediaId),
                            eq(media.temp, false),
                            eq(media.uploaded, true),
                        ),
                    )
                    .for("update");
                if (!row) return { status: "missing" };
                const before = mapMedia(row);
                const { update } = input;
                const group =
                    update.group === undefined ? row.group : update.group;
                const originalFileName =
                    update.originalFileName ?? row.originalFileName;
                const caption =
                    update.caption === undefined ? row.caption : update.caption;
                const moved =
                    group !== row.group ||
                    originalFileName !== row.originalFileName;
                if (
                    moved &&
                    row.uniquePath &&
                    (await findSealedMediaIdAtPath(
                        {
                            appId: row.appId,
                            folder: group || "/",
                            fileName: originalFileName,
                            exceptRowId: row.id,
                        },
                        tx,
                    ))
                ) {
                    return { status: "path_taken" };
                }
                if (!moved && caption === row.caption) {
                    return { status: "updated", before, after: before };
                }
                const [updated] = await tx
                    .update(media)
                    .set({
                        group,
                        originalFileName,
                        caption,
                        updatedAt: new Date(),
                    })
                    .where(eq(media.id, row.id))
                    .returning();
                const after = mapMedia(updated);
                await input.inTransaction?.(tx, { before, after });
                return { status: "updated", before, after };
            },
        );
    } catch (err) {
        // Two moves to one path committed at once.
        if (isPathTakenViolation(err)) return { status: "path_taken" };
        throw err;
    }
}
