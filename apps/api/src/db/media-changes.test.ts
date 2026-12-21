import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, setDb, type AppDb } from "./client.js";
import * as schema from "./schema/index.js";
import { createMediaRecord, deleteMediaRecord } from "./repository.js";
import {
    getMediaChangeCounter,
    listMediaChanges,
    pruneMediaTombstones,
    type MediaChange,
} from "./media-changes.js";
import { createOwner, sealForTests } from "./test-records.js";
import {
    CursorExpiredError,
    InvalidCursorError,
    getMediaChanges,
} from "../media/changes.js";

before(async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, {
        migrationsFolder: path.resolve(
            path.dirname(fileURLToPath(import.meta.url)),
            "../../drizzle",
        ),
    });
    setDb(db as unknown as AppDb);
});

type Owner = Awaited<ReturnType<typeof createOwner>>;

let mediaCount = 0;
/** Uploaded media, sealed unless `temp`. */
async function upload(
    owner: Owner,
    options: { name?: string; group?: string; temp?: boolean } = {},
) {
    mediaCount += 1;
    const mediaId = `change-${mediaCount}`;
    await createMediaRecord({
        fileName: "main.png",
        mediaId,
        userId: owner.user.id,
        appId: owner.app.id,
        originalFileName: options.name ?? `${mediaId}.png`,
        mimeType: "image/png",
        size: 10,
        thumbnailGenerated: false,
        accessControl: "private",
        group: options.group,
        temp: true,
    });
    if (!options.temp) {
        await sealForTests({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId,
        });
    }
    return mediaId;
}

/** Every change after `after`, paging `limit` at a time. */
async function allChanges(
    owner: Owner,
    options: {
        after?: { seq: number; mediaId: string };
        floor?: number;
        limit?: number;
        folder?: string;
    } = {},
): Promise<MediaChange[]> {
    const found: MediaChange[] = [];
    let after = options.after ?? { seq: -1, mediaId: "" };
    for (;;) {
        const page = await listMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            after,
            floor: options.floor ?? 0,
            limit: options.limit ?? 100,
            folder: options.folder,
        });
        found.push(...page.changes);
        const last = page.changes[page.changes.length - 1];
        if (!page.hasMore || !last) return found;
        after = {
            seq: last.seq,
            mediaId: last.type === "upsert" ? last.media.mediaId : last.mediaId,
        };
    }
}

function summary(changes: MediaChange[]): string[] {
    return changes.map((change) =>
        change.type === "upsert"
            ? `upsert ${change.media.mediaId}`
            : `delete ${change.mediaId}`,
    );
}

/** Every page of the feed through the service, following its cursors. */
async function feed(owner: Owner, cursor?: string, folder?: string) {
    const changes = [];
    for (;;) {
        const page = await getMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            cursor,
            limit: 2,
            folder,
        });
        changes.push(...page.changes);
        cursor = page.cursor;
        if (!page.hasMore) return { changes, cursor };
    }
}

function names(changes: Awaited<ReturnType<typeof feed>>["changes"]): string[] {
    return changes.map((change) =>
        change.type === "upsert"
            ? `upsert ${change.media.originalFileName}`
            : `delete ${change.originalFileName}`,
    );
}

describe("changes feed", () => {
    test("sealing adds media to the feed in order; temp media stays out", async () => {
        const owner = await createOwner();
        const first = await upload(owner);
        await upload(owner, { temp: true });
        const second = await upload(owner);

        const changes = await allChanges(owner, { limit: 1 });
        assert.deepEqual(summary(changes), [
            `upsert ${first}`,
            `upsert ${second}`,
        ]);
        assert.ok(changes[0]!.seq < changes[1]!.seq);
        assert.equal((await getMediaChangeCounter(owner.app.id)).lastSeq, 2);
    });

    test("a change to a returned field moves the media to the end; others don't", async () => {
        const owner = await createOwner();
        const first = await upload(owner);
        const second = await upload(owner);
        const [before] = await allChanges(owner);
        const db = getDb();

        // Processing status isn't in the feed.
        await db
            .update(schema.media)
            .set({ processingStatus: "failed" })
            .where(eq(schema.media.mediaId, first));
        assert.deepEqual(summary(await allChanges(owner)), [
            `upsert ${first}`,
            `upsert ${second}`,
        ]);

        await db
            .update(schema.media)
            .set({ sha256: "a".repeat(64) })
            .where(eq(schema.media.mediaId, first));
        const after = await allChanges(owner);
        assert.deepEqual(summary(after), [
            `upsert ${second}`,
            `upsert ${first}`,
        ]);
        const moved = after[1] as Extract<MediaChange, { type: "upsert" }>;
        assert.equal(moved.media.sha256, "a".repeat(64));
        assert.ok(
            moved.media.updatedAt.getTime() >=
                (before as any).media.updatedAt.getTime(),
        );
        // A reader that saw both sees only the change.
        const seen = { seq: after[0]!.seq, mediaId: second };
        assert.deepEqual(summary(await allChanges(owner, { after: seen })), [
            `upsert ${first}`,
        ]);
    });

    test("deleting sealed media records a delete with its path; temp media doesn't", async () => {
        const owner = await createOwner();
        const kept = await upload(owner, { name: "Kept.png", group: "/a" });
        const gone = await upload(owner, { name: "Gone.png", group: "/a" });
        const temp = await upload(owner, { temp: true });
        await deleteMediaRecord(owner.user.id, gone);
        await deleteMediaRecord(owner.user.id, temp);

        const changes = await allChanges(owner);
        assert.deepEqual(summary(changes), [
            `upsert ${kept}`,
            `delete ${gone}`,
        ]);
        const deleted = changes[1] as Extract<MediaChange, { type: "delete" }>;
        assert.equal(deleted.group, "/a");
        assert.equal(deleted.originalFileName, "Gone.png");
        assert.ok(deleted.deletedAt instanceof Date);
    });

    test("deletes before a reader started are left out", async () => {
        const owner = await createOwner();
        const early = await upload(owner);
        await deleteMediaRecord(owner.user.id, early);
        const kept = await upload(owner);

        const first = await feed(owner);
        assert.deepEqual(
            first.changes.map((change) =>
                change.type === "upsert" ? change.media.mediaId : "",
            ),
            [kept],
        );

        await deleteMediaRecord(owner.user.id, kept);
        const next = await feed(owner, first.cursor);
        assert.deepEqual(
            next.changes.map((change) => change.type),
            ["delete"],
        );
        // Nothing new: the same cursor comes back.
        const quiet = await feed(owner, next.cursor);
        assert.deepEqual(quiet.changes, []);
        assert.equal(quiet.cursor, next.cursor);
    });

    test("media unchanged since the feed began comes first, ordered by ID", async () => {
        const owner = await createOwner();
        const a = await upload(owner);
        const b = await upload(owner);
        const c = await upload(owner);
        // As if a and c were sealed before the feed existed.
        await getDb()
            .update(schema.media)
            .set({ changeSeq: 0 })
            .where(sql`${schema.media.mediaId} in (${a}, ${c})`);

        const changes = await allChanges(owner, { limit: 1 });
        assert.deepEqual(summary(changes), [
            `upsert ${a}`,
            `upsert ${c}`,
            `upsert ${b}`,
        ]);
        assert.deepEqual(
            changes.map((change) => change.seq),
            [0, 0, changes[2]!.seq],
        );
    });

    test("a feed for a folder sees media move out of it", async () => {
        const owner = await createOwner();
        const inside = await upload(owner, {
            name: "In.png",
            group: "/Photos/2026",
        });
        await upload(owner, { name: "Out.png", group: "/docs" });
        const start = await feed(owner, undefined, "/photos");
        assert.deepEqual(names(start.changes), ["upsert In.png"]);

        await getDb()
            .update(schema.media)
            .set({ group: "/docs" })
            .where(eq(schema.media.mediaId, inside));

        const moved = await feed(owner, start.cursor, "/photos");
        assert.deepEqual(names(moved.changes), ["delete In.png"]);
        // The whole app sees it leave the old path, then arrive at the new.
        const all = await allChanges(owner);
        assert.deepEqual(summary(all.slice(-2)), [
            `delete ${inside}`,
            `upsert ${inside}`,
        ]);
    });

    test("pruned deletes expire the cursors that could have missed them", async () => {
        const owner = await createOwner();
        const a = await upload(owner);
        const b = await upload(owner);
        const reader = await feed(owner);
        await deleteMediaRecord(owner.user.id, a);
        const caughtUp = await feed(owner, reader.cursor);
        await deleteMediaRecord(owner.user.id, b);
        const latest = await feed(owner, caughtUp.cursor);

        // Every tombstone is older than this cutoff.
        const pruned = await pruneMediaTombstones(
            new Date(Date.now() + 60_000),
            1,
        );
        assert.ok(pruned >= 2);
        const counter = await getMediaChangeCounter(owner.app.id);
        assert.equal(counter.prunedSeq, counter.lastSeq);

        await assert.rejects(feed(owner, reader.cursor), CursorExpiredError);
        await assert.rejects(feed(owner, caughtUp.cursor), CursorExpiredError);
        // A new reader starts again with what's left.
        assert.deepEqual((await feed(owner)).changes, []);
        // A reader that saw the last delete before the prune keeps going.
        const kept = await upload(owner);
        assert.deepEqual(names((await feed(owner, latest.cursor)).changes), [
            `upsert ${kept}.png`,
        ]);
    });

    test("cursors that the feed didn't make are refused", async () => {
        const owner = await createOwner();
        for (const cursor of [
            "nonsense",
            Buffer.from(JSON.stringify({ v: 2, s: 0, i: "", f: 0 })).toString(
                "base64url",
            ),
            Buffer.from(JSON.stringify({ v: 1, s: "1", i: "", f: 0 })).toString(
                "base64url",
            ),
        ]) {
            await assert.rejects(feed(owner, cursor), InvalidCursorError);
        }
    });

    test("deleting an app or its owner deletes its media and feed", async () => {
        const owner = await createOwner();
        await upload(owner);
        const gone = await upload(owner);
        await deleteMediaRecord(owner.user.id, gone);
        const db = getDb();

        await db.delete(schema.apps).where(eq(schema.apps.id, owner.app.id));
        const tombstones = await db
            .select()
            .from(schema.mediaTombstones)
            .where(eq(schema.mediaTombstones.appId, owner.app.id));
        assert.deepEqual(tombstones, []);

        const other = await createOwner();
        await upload(other);
        await db.delete(schema.user).where(eq(schema.user.id, other.user.id));
        const left = await db
            .select()
            .from(schema.mediaChangeCounters)
            .where(eq(schema.mediaChangeCounters.appId, other.app.id));
        assert.deepEqual(left, []);
    });
});
