/**
 * Updating media in place (issue #308): replacing a sealed media's content
 * with a replacement upload's, and changing its path or caption. The media
 * keeps its ID, and with it its URLs.
 */
import { and, eq, getTableColumns, isNull, lt, or, sql } from "drizzle-orm";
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

/**
 * A write's precondition on a media's version (issue #309): a version
 * number the media must still have, or "*" for any version, as long as the
 * media still exists. Undefined: no precondition.
 */
export type IfVersion = number | "*";

/** True when a media at `version` (null: gone) meets `ifVersion`. */
export function meetsVersion(
    version: number | null,
    ifVersion: IfVersion | undefined,
): boolean {
    if (ifVersion === undefined) return true;
    if (version === null) return false;
    return ifVersion === "*" || ifVersion === version;
}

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
                isNull(media.trashedAt),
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

/** What `claimReplaceTarget` found. `stale` carries the media's version. */
export type TargetClaim =
    | { status: "claimed" }
    | { status: "busy" }
    | { status: "stale"; version: number | null };

/**
 * Claims a sealed media for one write to its files: a replacement seal
 * before it copies the new content, or a conditional delete before it
 * removes the files. Sets the media's `seal_claim` to the write's `token` and
 * `sealing_until` to `claimMs` from now, unless another write holds an
 * unexpired claim. One write touches a media's files at a time, and a PATCH
 * waits for it too; the claim is renewed with `renewSealClaim` and cleared by
 * `commitReplace` or the delete. With `ifVersion`, only a media at that
 * version is claimed (issue #309).
 */
export async function claimReplaceTarget(input: {
    targetRowId: string;
    token: string;
    claimMs: number;
    ifVersion?: IfVersion;
}): Promise<TargetClaim> {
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
                isNull(media.trashedAt),
                eq(media.uploaded, true),
                or(
                    isNull(media.sealingUntil),
                    lt(media.sealingUntil, sql`now()`),
                    eq(media.sealClaim, input.token),
                ),
                typeof input.ifVersion === "number"
                    ? eq(media.version, input.ifVersion)
                    : undefined,
            ),
        )
        .returning({ id: media.id });
    if (rows.length > 0) return { status: "claimed" };
    const [row] = await getDb()
        .select({ version: media.version })
        .from(media)
        .where(
            and(
                eq(media.id, input.targetRowId),
                eq(media.temp, false),
                isNull(media.trashedAt),
                eq(media.uploaded, true),
            ),
        )
        .limit(1);
    if (!row) return { status: "stale", version: null };
    if (!meetsVersion(row.version, input.ifVersion)) {
        return { status: "stale", version: row.version };
    }
    return { status: "busy" };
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
    | { status: "lost" | "missing" | "target_gone" | "busy" }
    /** The upload named a version the media no longer has (issue #309). */
    | { status: "stale"; version: number };

/**
 * Commits a replacement upload's seal in one transaction: checks the
 * upload's seal claim, locks the media it replaces and checks the seal
 * still holds its claim too, gives that media the new content's details
 * and a new content version, and drops its old derivatives. The upload's own
 * row stays, marked replaced, so a retried seal answers with the replaced
 * media; it no longer counts toward storage. `inTransaction` runs last, in
 * the same transaction, with the replaced media's row ID and its locked row
 * as it is before the new content (its new version is one more).
 */
export async function commitReplace(input: {
    uploadRowId: string;
    token: string;
    content: ReplaceContent;
    inTransaction: (
        tx: Tx,
        targetRowId: string,
        target: MediaRecord,
    ) => Promise<void>;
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
                    isNull(media.trashedAt),
                    eq(media.uploaded, true),
                ),
            )
            .for("update");
        if (!target) return { status: "target_gone" };
        // Another replacement took over an expired claim, and may have
        // written to the media's files since.
        if (target.sealClaim !== input.token) return { status: "busy" };
        if (await isMediaBusy(tx, target.id)) return { status: "busy" };
        // Checked when the seal claimed the media; while it holds the claim
        // nothing else can change the version, so this only guards.
        if (
            !meetsVersion(target.version, upload.replacesVersion ?? undefined)
        ) {
            return { status: "stale", version: target.version };
        }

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
                version: sql`${media.version} + 1`,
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

        await input.inTransaction(tx, target.id, mapMedia(target));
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
    /** Give the media a unique path, when it moves into a folder group. */
    uniquePath?: true;
};

export type MediaDetailsResult =
    | { status: "updated"; before: MediaRecord; after: MediaRecord }
    | { status: "missing" }
    | { status: "path_taken" }
    /** A replacement or a delete is writing to its files. */
    | { status: "busy" }
    /** It isn't at the version `ifVersion` asked for; null when gone. */
    | { status: "stale"; version: number | null };

/**
 * Changes a sealed media's group, name or caption, and its version with
 * them. A media with a unique path keeps it unique: 409 when another sealed
 * media in the app is at the new path, ignoring case. With `ifVersion`, only
 * a media at that version changes. Refused while a replacement or a delete
 * holds the media. `inTransaction` runs in the same transaction when
 * something changed.
 */
export async function updateMediaDetails(input: {
    userId: string;
    appId: string;
    mediaId: string;
    update: MediaDetailsUpdate;
    ifVersion?: IfVersion;
    inTransaction?: (
        tx: Tx,
        change: { before: MediaRecord; after: MediaRecord },
    ) => Promise<void>;
}): Promise<MediaDetailsResult> {
    try {
        return await getDb().transaction(
            async (tx): Promise<MediaDetailsResult> => {
                const [found] = await tx
                    .select({
                        ...getTableColumns(media),
                        held: sql<boolean>`coalesce(${media.sealingUntil} > now(), false)`,
                    })
                    .from(media)
                    .where(
                        and(
                            eq(media.userId, input.userId),
                            eq(media.appId, input.appId),
                            eq(media.mediaId, input.mediaId),
                            eq(media.temp, false),
                            isNull(media.trashedAt),
                            eq(media.uploaded, true),
                        ),
                    )
                    .for("update");
                if (!found) {
                    return input.ifVersion === undefined
                        ? { status: "missing" }
                        : { status: "stale", version: null };
                }
                const { held, ...row } = found;
                if (!meetsVersion(row.version, input.ifVersion)) {
                    return { status: "stale", version: row.version };
                }
                if (held) return { status: "busy" };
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
                const uniquePath = row.uniquePath || update.uniquePath === true;
                if (
                    moved &&
                    uniquePath &&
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
                        ...(moved ? { uniquePath } : {}),
                        version: sql`${media.version} + 1`,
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
