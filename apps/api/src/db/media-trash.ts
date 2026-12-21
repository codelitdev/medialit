/**
 * The trash (issue #320): a delete moves sealed media to the trash instead
 * of removing it, and it can be restored for `MEDIA_TRASH_RETENTION_DAYS`.
 *
 * Trashing and restoring take the media's seal claim, as a replacement or a
 * conditional delete does, while its files move between the public bucket
 * and its trash folder. So one write touches a media's files at a time.
 */
import {
    and,
    asc,
    desc,
    eq,
    getTableColumns,
    isNotNull,
    isNull,
    lt,
    or,
    sql,
} from "drizzle-orm";
import { getDb, type AppDb } from "./client.js";
import type { Executor } from "./derivatives.js";
import { meetsVersion, type IfVersion } from "./media-replace.js";
import {
    findSealedMediaAtPath,
    isPathTakenViolation,
    mapMedia,
    type MediaRecord,
} from "./repository.js";
import { apps, derivatives, media } from "./schema/index.js";

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

const claimUntil = (claimMs: number) =>
    sql`now() + make_interval(secs => ${claimMs / 1000})`;

/** True while a write other than `token`'s holds the media. */
const heldBy = (token: string) =>
    sql<boolean>`coalesce(${media.sealingUntil} > now() and ${media.sealClaim} is distinct from ${token}, false)`;

const unheldOr = (token: string) =>
    or(
        isNull(media.sealingUntil),
        lt(media.sealingUntil, sql`now()`),
        eq(media.sealClaim, token),
    );

export type TrashResult =
    | { status: "trashed"; record: MediaRecord }
    | { status: "missing" }
    | { status: "busy" }
    | { status: "stale"; version: number | null };

/**
 * Moves a sealed media to the trash and claims it for `token`, so its files
 * can move out of the public bucket. With `ifVersion`, only a media at that
 * version (issue #309). `inTransaction` runs in the same transaction.
 */
export async function trashMediaRecord(input: {
    userId: string;
    appId: string;
    mediaId: string;
    token: string;
    claimMs: number;
    ifVersion?: IfVersion;
    inTransaction?: (tx: Tx, record: MediaRecord) => Promise<void>;
}): Promise<TrashResult> {
    return await getDb().transaction(async (tx): Promise<TrashResult> => {
        const [found] = await tx
            .select({
                id: media.id,
                version: media.version,
                held: heldBy(input.token),
            })
            .from(media)
            .where(
                and(
                    eq(media.userId, input.userId),
                    eq(media.appId, input.appId),
                    eq(media.mediaId, input.mediaId),
                    eq(media.temp, false),
                    eq(media.uploaded, true),
                    isNull(media.trashedAt),
                ),
            )
            .for("update");
        if (!found) {
            return input.ifVersion === undefined
                ? { status: "missing" }
                : { status: "stale", version: null };
        }
        if (!meetsVersion(found.version, input.ifVersion)) {
            return { status: "stale", version: found.version };
        }
        if (found.held) return { status: "busy" };
        const [row] = await tx
            .update(media)
            .set({
                trashedAt: sql`now()`,
                sealClaim: input.token,
                sealingUntil: claimUntil(input.claimMs),
            })
            .where(eq(media.id, found.id))
            .returning();
        const record = mapMedia(row);
        await input.inTransaction?.(tx, record);
        return { status: "trashed", record };
    });
}

export type RestoreResult =
    | { status: "restored"; record: MediaRecord }
    | { status: "missing" }
    | { status: "busy" }
    | {
          status: "path_taken";
          existing: {
              mediaId: string;
              version: number;
              sha256: string | null;
          } | null;
      };

/**
 * Takes a media out of the trash and claims it for `token`, so its files can
 * move back to the public bucket. Its version goes up by one. A media that
 * asked for a unique path can't come back while another holds the path.
 * `inTransaction` runs in the same transaction.
 */
export async function restoreMediaRecord(input: {
    userId: string;
    appId: string;
    mediaId: string;
    token: string;
    claimMs: number;
    inTransaction?: (tx: Tx, record: MediaRecord) => Promise<void>;
}): Promise<RestoreResult> {
    const pathTaken = async (
        row: Pick<MediaRecord, "appId" | "group" | "originalFileName" | "id">,
        db: Pick<AppDb, "select">,
    ) =>
        await findSealedMediaAtPath(
            {
                appId: row.appId,
                folder: row.group || "/",
                fileName: row.originalFileName,
                exceptRowId: row.id,
            },
            db,
        );
    let candidate: MediaRecord | undefined;
    try {
        return await getDb().transaction(async (tx): Promise<RestoreResult> => {
            const [selected] = await tx
                .select({
                    ...getTableColumns(media),
                    held: heldBy(input.token),
                })
                .from(media)
                .where(
                    and(
                        eq(media.userId, input.userId),
                        eq(media.appId, input.appId),
                        eq(media.mediaId, input.mediaId),
                        eq(media.temp, false),
                        isNotNull(media.trashedAt),
                    ),
                )
                .for("update");
            if (!selected) return { status: "missing" };
            const { held, ...found } = selected;
            if (held) return { status: "busy" };
            candidate = mapMedia(found);
            if (found.uniquePath) {
                const existing = await pathTaken(candidate, tx);
                if (existing) return { status: "path_taken", existing };
            }
            const [row] = await tx
                .update(media)
                .set({
                    trashedAt: null,
                    version: sql`${media.version} + 1`,
                    sealClaim: input.token,
                    sealingUntil: claimUntil(input.claimMs),
                })
                .where(eq(media.id, found.id))
                .returning();
            const record = mapMedia(row);
            await input.inTransaction?.(tx, record);
            return { status: "restored", record };
        });
    } catch (err) {
        // Another media took the path while this one was restored.
        if (isPathTakenViolation(err) && candidate) {
            return {
                status: "path_taken",
                existing: await pathTaken(candidate, getDb()),
            };
        }
        throw err;
    }
}

/** What `claimTrashedMedia` found. */
export type TrashedClaim =
    | { status: "claimed"; record: MediaRecord }
    | { status: "missing" }
    | { status: "busy" };

/**
 * Claims a media in the trash for `token`, to delete it for good or to move
 * its files. Refused while another write holds it.
 */
export async function claimTrashedMedia(input: {
    mediaRowId: string;
    token: string;
    claimMs: number;
}): Promise<TrashedClaim> {
    const [row] = await getDb()
        .update(media)
        .set({
            sealClaim: input.token,
            sealingUntil: claimUntil(input.claimMs),
        })
        .where(
            and(
                eq(media.id, input.mediaRowId),
                isNotNull(media.trashedAt),
                unheldOr(input.token),
            ),
        )
        .returning();
    if (row) return { status: "claimed", record: mapMedia(row) };
    const [exists] = await getDb()
        .select({ id: media.id })
        .from(media)
        .where(and(eq(media.id, input.mediaRowId), isNotNull(media.trashedAt)))
        .limit(1);
    return exists ? { status: "busy" } : { status: "missing" };
}

/**
 * Claims a sealed media, in the trash or not, for `token`, to move its files
 * to where its trash state says they belong. Null when another write holds
 * it or it is gone.
 */
export async function claimSealedMediaFiles(input: {
    mediaRowId: string;
    token: string;
    claimMs: number;
}): Promise<MediaRecord | null> {
    const [row] = await getDb()
        .update(media)
        .set({
            sealClaim: input.token,
            sealingUntil: claimUntil(input.claimMs),
        })
        .where(
            and(
                eq(media.id, input.mediaRowId),
                eq(media.temp, false),
                unheldOr(input.token),
            ),
        )
        .returning();
    return row ? mapMedia(row) : null;
}

/** A media in the app's trash, by its public ID, or null. */
export async function getTrashedMediaRecord(input: {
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
                isNotNull(media.trashedAt),
            ),
        )
        .limit(1);
    return row ? mapMedia(row) : null;
}

/** A page of the app's trash, most recently trashed first. */
export async function listTrashedMedia(input: {
    userId: string;
    appId: string;
    page?: number;
    recordsPerPage?: number;
}): Promise<MediaRecord[]> {
    const limit = input.recordsPerPage || 10;
    const offset = input.page ? (input.page - 1) * limit : 0;
    const rows = await getDb()
        .select()
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                eq(media.temp, false),
                isNotNull(media.trashedAt),
            ),
        )
        .orderBy(desc(media.trashedAt), desc(media.mediaId))
        .limit(limit)
        .offset(offset);
    return rows.map(mapMedia);
}

/** How many media the app's trash holds, and their bytes with what was
 * made from them, as storage counts them. */
export async function trashSummary(
    input: { userId: string; appId: string },
    db: Pick<AppDb, "select"> = getDb(),
): Promise<{ count: number; size: number }> {
    const filters = [
        eq(media.userId, input.userId),
        eq(media.appId, input.appId),
        eq(media.temp, false),
        isNotNull(media.trashedAt),
    ];
    const [row] = await db
        .select({
            count: sql<number>`count(*)::int`,
            size: sql<number>`coalesce(sum(${media.size}), 0)::float8`,
        })
        .from(media)
        .where(and(...filters));
    const [derived] = await db
        .select({
            size: sql<number>`coalesce(sum(${derivatives.size}), 0)::float8`,
        })
        .from(derivatives)
        .innerJoin(media, eq(media.id, derivatives.mediaId))
        .where(
            and(
                eq(derivatives.status, "ready"),
                sql`${derivatives.name} <> 'thumbnail'`,
                ...filters,
            ),
        );
    return {
        count: Number(row?.count ?? 0),
        size: Number(row?.size ?? 0) + Number(derived?.size ?? 0),
    };
}

/**
 * Up to `limit` trashed media of the app, oldest in the trash first, for
 * emptying it.
 */
export async function listAppTrashForEmptying(input: {
    userId: string;
    appId: string;
    limit: number;
}): Promise<MediaRecord[]> {
    const rows = await getDb()
        .select()
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                eq(media.temp, false),
                isNotNull(media.trashedAt),
            ),
        )
        .orderBy(asc(media.trashedAt), asc(media.id))
        .limit(input.limit);
    return rows.map(mapMedia);
}

/**
 * Up to `limit` media trashed before `before`, in any app that isn't
 * deleted (the `app.purge` job removes those), oldest first. For the
 * `media.trash_purge` job.
 */
export async function listExpiredTrash(input: {
    before: Date;
    limit: number;
}): Promise<MediaRecord[]> {
    const rows = await getDb()
        .select()
        .from(media)
        .where(
            and(
                isNotNull(media.trashedAt),
                lt(media.trashedAt, input.before),
                sql`not exists (select 1 from ${apps} where ${apps.id} = ${media.appId} and ${apps.deleted})`,
            ),
        )
        .orderBy(asc(media.trashedAt), asc(media.id))
        .limit(input.limit);
    return rows.map(mapMedia);
}

/** Whether a media row is in the trash, or null when it is gone. */
export async function isMediaTrashed(
    db: Executor,
    mediaRowId: string,
): Promise<boolean | null> {
    const result = await db.execute(
        sql`SELECT trashed_at IS NOT NULL AS trashed FROM media
            WHERE id = ${mediaRowId} AND NOT temp`,
    );
    const row = result.rows[0] as { trashed: boolean } | undefined;
    return row ? Boolean(row.trashed) : null;
}
