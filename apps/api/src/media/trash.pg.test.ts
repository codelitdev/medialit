/**
 * The trash (issue #320), against real Postgres and S3 storage.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import {
    createMediaRecord,
    findSealedMediaAtPath,
    getMediaRecord,
    getTrashedMediaRecord,
    listMedia,
    listMediaChanges,
    setDb,
    softDeleteApp,
    totalMediaSize,
    unpublishedDerivatives,
    upsertDerivative,
    lockMedia,
} from "@/db";
import { createOwner, sealForTests } from "../db/test-records.js";
import type { AppDb } from "../db/client.js";
import type { JobRow } from "../jobs/queue.js";
import {
    createTestPostgres,
    testPostgresUrl,
    type TestPostgres,
} from "../jobs/test-postgres.js";
import { cloudBucket, cloudPublicBucket } from "../config/constants.js";
import { listKeys, putObject } from "../services/s3.js";
import { mediaFolder } from "./derivatives.js";
import { purgeApp } from "./app-purge.js";
import mediaService from "./service.js";
import { MediaBusyError, PreconditionFailedError } from "./replace.js";
import { PathTakenError } from "./media-path.js";
import {
    TRASH_FILES_JOB,
    TrashedMediaNotFoundError,
    deleteTrashedMedia,
    emptyTrash,
    listTrash,
    purgeExpiredTrash,
    restoreMedia,
    trashFolder,
    trashJobDefinitions,
} from "./trash.js";

const skip = !testPostgresUrl
    ? "set JOBS_TEST_DATABASE_URL to run against real Postgres"
    : process.env.CLOUD_ENDPOINT && process.env.CLOUD_BUCKET_NAME
      ? false
      : "set CLOUD_ENDPOINT and the bucket names to run against S3 storage";

let pgTest: TestPostgres;
let db: AppDb;

before(async () => {
    if (skip) return;
    pgTest = await createTestPostgres(testPostgresUrl!);
    db = pgTest.db;
    setDb(db);
});

after(async () => {
    await pgTest?.drop();
});

type Owner = Awaited<ReturnType<typeof createOwner>>;

const newMediaId = () => `media-${Math.random().toString(36).slice(2)}`;

async function put(
    mediaId: string,
    bucket: "private" | "public",
    name: string,
) {
    await putObject({
        Key: `${mediaFolder(mediaId, bucket === "public" ? "p" : "i")}${name}`,
        Body: Buffer.from(`bytes of ${name}`),
        ContentType: "application/octet-stream",
        Bucket: bucket === "public" ? cloudPublicBucket : cloudBucket,
    });
}

const publicKeys = (mediaId: string) =>
    listKeys(mediaFolder(mediaId, "p"), cloudPublicBucket);
const trashKeys = (mediaId: string) =>
    listKeys(trashFolder(mediaId), cloudBucket);
const privateKeys = (mediaId: string) =>
    listKeys(mediaFolder(mediaId, "i"), cloudBucket);

async function count(query: ReturnType<typeof sql>): Promise<number> {
    const result = await db.execute(query);
    return Number((result.rows[0] as { n: string | number }).n);
}

const tombstones = (mediaId: string) =>
    count(
        sql`SELECT count(*) AS n FROM media_tombstones WHERE media_id = ${mediaId}`,
    );

/** A sealed media with its files: public ones get the main file in the
 * public bucket, private ones in the private bucket; both a thumbnail in
 * the public bucket. */
async function sealedMedia(
    owner: Owner,
    options: {
        access?: "public" | "private";
        group?: string;
        name?: string;
        uniquePath?: boolean;
    } = {},
) {
    const { user, app } = owner;
    const access = options.access ?? "public";
    const mediaId = newMediaId();
    await createMediaRecord({
        fileName: "main.png",
        mediaId,
        userId: user.id,
        appId: app.id,
        originalFileName: options.name ?? `${mediaId}.png`,
        mimeType: "image/png",
        size: 1000,
        thumbnailGenerated: true,
        accessControl: access,
        group: options.group,
        uniquePath: options.uniquePath,
        temp: true,
    });
    await sealForTests({ userId: user.id, appId: app.id, mediaId });
    await put(mediaId, access, "main.png");
    await put(mediaId, "public", "thumb.webp");
    const record = await getMediaRecord({
        userId: user.id,
        appId: app.id,
        mediaId,
    });
    assert.ok(record);
    return record;
}

const ids = (owner: Owner) => ({ userId: owner.user.id, appId: owner.app.id });

describe("trash", { skip }, () => {
    test("a delete moves sealed media to the trash", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner, {
            group: "/photos",
            name: "a.png",
            uniquePath: true,
        });
        const before = await totalMediaSize({ userId: owner.user.id });

        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });

        // Gone from get, lists and path lookups.
        assert.equal(
            await getMediaRecord({ ...ids(owner), mediaId: media.mediaId }),
            null,
        );
        assert.deepEqual(await listMedia(ids(owner)), []);
        assert.equal(
            await findSealedMediaAtPath({
                appId: owner.app.id,
                folder: "/photos",
                fileName: "a.png",
            }),
            null,
        );
        // Its public files moved to its trash folder.
        assert.deepEqual(await publicKeys(media.mediaId), []);
        assert.deepEqual((await trashKeys(media.mediaId)).sort(), [
            `${trashFolder(media.mediaId)}main.png`,
            `${trashFolder(media.mediaId)}thumb.webp`,
        ]);
        // The feed reports a delete; storage still counts it.
        assert.equal(await tombstones(media.mediaId), 1);
        const feed = await listMediaChanges({
            ...ids(owner),
            after: { seq: -1, mediaId: "" },
            floor: 0,
            limit: 10,
        });
        assert.deepEqual(
            feed.changes.map((c) => c.type),
            ["delete"],
        );
        assert.equal(await totalMediaSize({ userId: owner.user.id }), before);

        const listed = await listTrash(ids(owner));
        assert.equal(listed.total, 1);
        assert.equal(listed.size, 1000);
        assert.equal(listed.items[0].mediaId, media.mediaId);
        assert.ok(listed.items[0].thumbnail.includes("thumb.webp"));
        assert.ok(
            listed.items[0].deleteAt.getTime() >
                listed.items[0].trashedAt.getTime(),
        );

        // A second delete finds nothing.
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        await assert.rejects(
            mediaService.deleteMedia({
                ...ids(owner),
                mediaId: media.mediaId,
                ifVersion: "*",
            }),
            (err: unknown) =>
                err instanceof PreconditionFailedError && err.version === null,
        );
    });

    test("a restore brings it back with the same ID and files", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner, { group: "/docs" });
        const privateMedia = await sealedMedia(owner, { access: "private" });
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: privateMedia.mediaId,
        });
        // A private file's main file stays where it is.
        assert.deepEqual(
            await privateKeys(privateMedia.mediaId).then((k) => k.sort()),
            [
                `${mediaFolder(privateMedia.mediaId, "i")}main.png`,
                `${trashFolder(privateMedia.mediaId)}thumb.webp`,
            ],
        );

        const restored = await restoreMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        assert.equal(restored.mediaId, media.mediaId);
        assert.equal(restored.version, media.version + 1);
        assert.equal(restored.group, "/docs");
        assert.equal(restored.trashedAt, undefined);
        assert.deepEqual((await publicKeys(media.mediaId)).sort(), [
            `${mediaFolder(media.mediaId, "p")}main.png`,
            `${mediaFolder(media.mediaId, "p")}thumb.webp`,
        ]);
        assert.deepEqual(await trashKeys(media.mediaId), []);

        // The feed reports it as an upsert, after its delete.
        const feed = await listMediaChanges({
            ...ids(owner),
            after: { seq: -1, mediaId: "" },
            floor: 0,
            limit: 10,
        });
        const forMedia = feed.changes.filter((c) =>
            c.type === "upsert"
                ? c.media.mediaId === media.mediaId
                : c.mediaId === media.mediaId,
        );
        assert.deepEqual(
            forMedia.map((c) => c.type),
            ["delete", "upsert"],
        );

        await restoreMedia({ ...ids(owner), mediaId: privateMedia.mediaId });
        assert.deepEqual(await trashKeys(privateMedia.mediaId), []);
        assert.deepEqual(await publicKeys(privateMedia.mediaId), [
            `${mediaFolder(privateMedia.mediaId, "p")}thumb.webp`,
        ]);

        await assert.rejects(
            restoreMedia({ ...ids(owner), mediaId: media.mediaId }),
            TrashedMediaNotFoundError,
        );
    });

    test("a restore fails while another file holds its unique path", async () => {
        const owner = await createOwner();
        const first = await sealedMedia(owner, {
            group: "/a",
            name: "same.png",
            uniquePath: true,
        });
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: first.mediaId,
        });
        // The path is free, so another file takes it.
        const second = await sealedMedia(owner, {
            group: "/a",
            name: "SAME.png",
            uniquePath: true,
        });
        assert.ok(
            await getMediaRecord({ ...ids(owner), mediaId: second.mediaId }),
        );

        await assert.rejects(
            restoreMedia({ ...ids(owner), mediaId: first.mediaId }),
            (err: unknown) =>
                err instanceof PathTakenError && err.path === "/a/same.png",
        );
        // Still in the trash, files and all.
        assert.ok(
            await getTrashedMediaRecord({
                ...ids(owner),
                mediaId: first.mediaId,
            }),
        );
        assert.equal((await trashKeys(first.mediaId)).length, 2);
    });

    test("a delete with a stale version or while held is refused", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        await assert.rejects(
            mediaService.deleteMedia({
                ...ids(owner),
                mediaId: media.mediaId,
                ifVersion: media.version + 1,
            }),
            (err: unknown) =>
                err instanceof PreconditionFailedError &&
                err.version === media.version,
        );
        await db.execute(
            sql`UPDATE media SET seal_claim = 'other',
                    sealing_until = now() + interval '1 minute'
                WHERE id = ${media.id}`,
        );
        await assert.rejects(
            mediaService.deleteMedia({
                ...ids(owner),
                mediaId: media.mediaId,
                ifVersion: media.version,
            }),
            MediaBusyError,
        );
        await db.execute(
            sql`UPDATE media SET seal_claim = NULL, sealing_until = NULL
                WHERE id = ${media.id}`,
        );
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
            ifVersion: media.version,
        });
        assert.ok(
            await getTrashedMediaRecord({
                ...ids(owner),
                mediaId: media.mediaId,
            }),
        );
    });

    test("deleting from the trash removes files and row, with no second delete in the feed", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        const other = await sealedMedia(owner);
        const third = await sealedMedia(owner);
        for (const m of [media, other, third]) {
            await mediaService.deleteMedia({
                ...ids(owner),
                mediaId: m.mediaId,
            });
        }
        await deleteTrashedMedia({ ...ids(owner), mediaId: media.mediaId });
        assert.deepEqual(await privateKeys(media.mediaId), []);
        assert.deepEqual(await publicKeys(media.mediaId), []);
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM media WHERE media_id = ${media.mediaId}`,
            ),
            0,
        );
        assert.equal(await tombstones(media.mediaId), 1);
        await assert.rejects(
            deleteTrashedMedia({ ...ids(owner), mediaId: media.mediaId }),
            TrashedMediaNotFoundError,
        );

        assert.deepEqual(await emptyTrash(ids(owner)), {
            deleted: 2,
            failed: 0,
        });
        assert.equal((await listTrash(ids(owner))).total, 0);
        assert.equal(await totalMediaSize({ userId: owner.user.id }), 0);
        assert.equal(await tombstones(other.mediaId), 1);
    });

    test("the purge removes what has been in the trash too long", async () => {
        const owner = await createOwner();
        const old = await sealedMedia(owner);
        const recent = await sealedMedia(owner);
        for (const m of [old, recent]) {
            await mediaService.deleteMedia({
                ...ids(owner),
                mediaId: m.mediaId,
            });
        }
        await db.execute(
            sql`UPDATE media SET trashed_at = now() - interval '31 days'
                WHERE id = ${old.id}`,
        );
        const result = await purgeExpiredTrash();
        assert.ok(result.deleted >= 1);
        assert.equal(
            await getTrashedMediaRecord({
                ...ids(owner),
                mediaId: old.mediaId,
            }),
            null,
        );
        assert.deepEqual(await privateKeys(old.mediaId), []);
        assert.ok(
            await getTrashedMediaRecord({
                ...ids(owner),
                mediaId: recent.mediaId,
            }),
        );
    });

    test("trashed media publishes nothing until it is restored", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        await upsertDerivative(db, {
            mediaRowId: media.id,
            name: "poster",
            status: "ready",
            bucket: "private",
            key: "poster.webp",
            size: 10,
        });
        const locked = await lockMedia(db, media.id, { lock: false });
        assert.ok(locked?.trashed);
        assert.deepEqual(await unpublishedDerivatives(db, locked!), []);

        await restoreMedia({ ...ids(owner), mediaId: media.mediaId });
        const unlocked = await lockMedia(db, media.id, { lock: false });
        assert.equal(unlocked?.trashed, false);
        assert.equal((await unpublishedDerivatives(db, unlocked!)).length, 1);
        // The restore queued the publish.
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM jobs
                    WHERE media_id = ${media.id} AND type = 'media.publish'`,
            ),
            1,
        );
    });

    test("media.trash_files finishes a move the request left", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        // A file that reached the public folder after the move.
        await put(media.mediaId, "public", "late.webp");
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM jobs WHERE type = ${TRASH_FILES_JOB}
                    AND payload->>'mediaRowId' = ${media.id}`,
            ),
            1,
        );
        const job = trashJobDefinitions.find(
            (d) => d.type === TRASH_FILES_JOB,
        )!;
        const result = await job.handler({ mediaRowId: media.id }, {
            job: { id: "j", attempts: 1, maxAttempts: 10 } as JobRow,
            signal: new AbortController().signal,
        } as never);
        assert.deepEqual(result, { moved: 1, trashed: true });
        assert.deepEqual(await publicKeys(media.mediaId), []);
        assert.ok(
            (await trashKeys(media.mediaId)).includes(
                `${trashFolder(media.mediaId)}late.webp`,
            ),
        );
    });

    test("deleting an app removes its trash for good", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        await softDeleteApp(owner.user.id, owner.app.appId);
        await purgeApp(owner.app.id);
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM media WHERE id = ${media.id}`,
            ),
            0,
        );
        assert.deepEqual(await privateKeys(media.mediaId), []);
        assert.equal(await tombstones(media.mediaId), 1);
    });

    test("media.trash_files removes what a move left after the app was deleted", async () => {
        const owner = await createOwner();
        const media = await sealedMedia(owner);
        await mediaService.deleteMedia({
            ...ids(owner),
            mediaId: media.mediaId,
        });
        const jobs = await db.execute(
            sql`SELECT payload FROM jobs WHERE type = ${TRASH_FILES_JOB}
                AND payload->>'mediaRowId' = ${media.id}`,
        );
        const payload = (jobs.rows[0] as { payload: Record<string, string> })
            .payload;
        assert.equal(payload.folderId, media.mediaId);
        await softDeleteApp(owner.user.id, owner.app.appId);
        await purgeApp(owner.app.id);
        // Copies a move was still making when the purge swept the folders.
        await putObject({
            Key: `${trashFolder(media.mediaId)}late.webp`,
            Body: Buffer.from("late"),
            ContentType: "image/webp",
            Bucket: cloudBucket,
        });
        await put(media.mediaId, "public", "late.webp");
        const job = trashJobDefinitions.find(
            (d) => d.type === TRASH_FILES_JOB,
        )!;
        const result = await job.handler(payload, {
            job: { id: "j", attempts: 2, maxAttempts: 10 } as JobRow,
            signal: new AbortController().signal,
        } as never);
        assert.deepEqual(result, { moved: 0 });
        assert.deepEqual(await privateKeys(media.mediaId), []);
        assert.deepEqual(await publicKeys(media.mediaId), []);
    });
});
