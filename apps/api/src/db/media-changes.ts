/**
 * The changes feed (issue #307): sealed media created, changed or deleted in
 * an app, in the order the changes committed. The `media_record_change`
 * triggers (migration 0020) number the changes; this module reads them and
 * prunes old deletes.
 */
import { and, asc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { getDb, type AppDb } from "./client.js";
import { folderCondition, mapMedia, type MediaRecord } from "./repository.js";
import { media, mediaChangeCounters, mediaTombstones } from "./schema/index.js";

/** A place in an app's feed: just after the change numbered `seq`, for media
 * `mediaId`. Media unchanged since the feed began share number 0, so the
 * media ID orders them. The start of the feed is seq -1. */
export type MediaChangePosition = { seq: number; mediaId: string };

export type MediaChange =
    | { type: "upsert"; seq: number; media: MediaRecord }
    | {
          type: "delete";
          seq: number;
          mediaId: string;
          /** The path the media left. */
          group: string | null;
          originalFileName: string;
          deletedAt: Date;
      };

export type MediaChangeCounter = { lastSeq: number; prunedSeq: number };

/** The app's counter; zeros before its first change. */
export async function getMediaChangeCounter(
    appId: string,
    db: Pick<AppDb, "select"> = getDb(),
): Promise<MediaChangeCounter> {
    const [row] = await db
        .select({
            lastSeq: mediaChangeCounters.lastSeq,
            prunedSeq: mediaChangeCounters.prunedSeq,
        })
        .from(mediaChangeCounters)
        .where(eq(mediaChangeCounters.appId, appId))
        .limit(1);
    return {
        lastSeq: Number(row?.lastSeq ?? 0),
        prunedSeq: Number(row?.prunedSeq ?? 0),
    };
}

/**
 * Up to `limit` changes after `after`, oldest first, and whether more
 * follow. Deletes numbered `floor` or lower are left out: they happened
 * before the reader started. `folder` keeps changes in it or below it.
 */
export async function listMediaChanges(
    input: {
        userId: string;
        appId: string;
        after: MediaChangePosition;
        floor: number;
        limit: number;
        folder?: string;
    },
    db: Pick<AppDb, "select"> = getDb(),
): Promise<{ changes: MediaChange[]; hasMore: boolean }> {
    const take = input.limit + 1;
    const after = sql`(${input.after.seq}::bigint, ${input.after.mediaId}::text)`;
    const mediaFilters = [
        eq(media.appId, input.appId),
        eq(media.userId, input.userId),
        eq(media.temp, false),
        isNull(media.trashedAt),
        sql`(${media.changeSeq}, ${media.mediaId}) > ${after}`,
    ];
    if (input.folder) mediaFilters.push(folderCondition(input.folder));
    const tombstoneFilters = [
        eq(mediaTombstones.appId, input.appId),
        gt(mediaTombstones.seq, input.floor),
        sql`(${mediaTombstones.seq}, ${mediaTombstones.mediaId}) > ${after}`,
    ];
    if (input.folder) {
        tombstoneFilters.push(
            folderCondition(input.folder, mediaTombstones.group),
        );
    }
    const [rows, tombstones] = await Promise.all([
        db
            .select()
            .from(media)
            .where(and(...mediaFilters))
            .orderBy(asc(media.changeSeq), asc(media.mediaId))
            .limit(take),
        db
            .select()
            .from(mediaTombstones)
            .where(and(...tombstoneFilters))
            .orderBy(asc(mediaTombstones.seq))
            .limit(take),
    ]);
    // Every change has its own number, except media unchanged since the
    // feed began (0), which come in the database's order. Deletes are
    // never 0, so merging by number keeps both orders.
    const merged: MediaChange[] = [];
    let r = 0;
    let t = 0;
    while (merged.length < take && (r < rows.length || t < tombstones.length)) {
        const row = rows[r];
        const tombstone = tombstones[t];
        if (
            row &&
            (!tombstone || Number(row.changeSeq) < Number(tombstone.seq))
        ) {
            merged.push({
                type: "upsert",
                seq: Number(row.changeSeq),
                media: mapMedia(row),
            });
            r++;
        } else if (tombstone) {
            merged.push({
                type: "delete",
                seq: Number(tombstone.seq),
                mediaId: tombstone.mediaId,
                group: tombstone.group,
                originalFileName: tombstone.originalFileName,
                deletedAt: tombstone.deletedAt,
            });
            t++;
        }
    }
    const hasMore = merged.length > input.limit;
    return { changes: merged.slice(0, input.limit), hasMore };
}

/**
 * Deletes tombstones recorded before `before`, `batchSize` at a time, and
 * raises each app's `pruned_seq` past them, so a cursor that could have
 * missed one is refused. Returns how many it deleted.
 */
export async function pruneMediaTombstones(
    before: Date,
    batchSize = 5000,
    db: AppDb = getDb(),
): Promise<number> {
    let total = 0;
    for (;;) {
        const deleted = await db.transaction(async (tx) => {
            const old = await tx
                .select({
                    appId: mediaTombstones.appId,
                    seq: mediaTombstones.seq,
                })
                .from(mediaTombstones)
                .where(lt(mediaTombstones.deletedAt, before))
                .orderBy(asc(mediaTombstones.deletedAt))
                .limit(batchSize);
            if (old.length === 0) return 0;
            const highest = new Map<string, number>();
            for (const row of old) {
                const seq = Number(row.seq);
                highest.set(
                    row.appId,
                    Math.max(highest.get(row.appId) ?? 0, seq),
                );
            }
            for (const [appId, seq] of highest) {
                await tx
                    .update(mediaChangeCounters)
                    .set({
                        prunedSeq: sql`greatest(${mediaChangeCounters.prunedSeq}, ${seq}::bigint)`,
                    })
                    .where(eq(mediaChangeCounters.appId, appId));
                const seqs = old
                    .filter((row) => row.appId === appId)
                    .map((row) => Number(row.seq));
                await tx
                    .delete(mediaTombstones)
                    .where(
                        and(
                            eq(mediaTombstones.appId, appId),
                            inArray(mediaTombstones.seq, seqs),
                        ),
                    );
            }
            return old.length;
        });
        total += deleted;
        if (deleted < batchSize) return total;
    }
}
