/**
 * Deleting an app removes its files (issue #324), against real Postgres and
 * S3 storage.
 */
import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import { sql } from "drizzle-orm";
import {
    createApp,
    createMediaRecord,
    createUploadingMediaRecord,
    setDb,
    softDeleteApp,
    totalMediaSize,
    upsertDerivative,
} from "@/db";
import {
    createOwner,
    createProcessingMedia,
    sealForTests,
} from "../db/test-records.js";
import type { AppDb } from "../db/client.js";
import { enqueue, type JobRow } from "../jobs/queue.js";
import { JobError } from "../jobs/errors.js";
import { runJobsCli } from "../jobs/operator-cli.js";
import {
    createTestPostgres,
    testPostgresUrl,
    type TestPostgres,
} from "../jobs/test-postgres.js";
import { cloudBucket, cloudPublicBucket } from "../config/constants.js";
import { listKeys, putObject } from "../services/s3.js";
import { mediaFolder } from "./derivatives.js";
import { appPurgeJob } from "./app-purge.js";
import { APP_PURGE_JOB } from "./purge-queue.js";
import mediaService from "./service.js";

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
        Body: Buffer.from("bytes"),
        ContentType: "application/octet-stream",
        Bucket: bucket === "public" ? cloudPublicBucket : cloudBucket,
    });
}

async function storedKeys(mediaId: string): Promise<string[]> {
    return [
        ...(await listKeys(mediaFolder(mediaId, "i"), cloudBucket)),
        ...(await listKeys(mediaFolder(mediaId, "p"), cloudPublicBucket)),
    ];
}

async function count(query: ReturnType<typeof sql>): Promise<number> {
    const result = await db.execute(query);
    return Number((result.rows[0] as { n: string | number }).n);
}

/**
 * Files of every kind in `app`: sealed public media with an HLS rendition,
 * temp media, a video still processing, and an unfinished upload. Returns
 * their media IDs and the bytes storage usage counts for them.
 */
async function seedFiles(owner: Owner) {
    const { user, app } = owner;

    // Sealed: uploaded as temp, then sealed, so the changes feed has it.
    const sealedId = newMediaId();
    await createMediaRecord({
        fileName: "main.png",
        mediaId: sealedId,
        userId: user.id,
        appId: app.id,
        originalFileName: "photo.png",
        mimeType: "image/png",
        size: 1000,
        thumbnailGenerated: true,
        accessControl: "public",
        temp: true,
    });
    await sealForTests({ userId: user.id, appId: app.id, mediaId: sealedId });
    await put(sealedId, "public", "main.png");
    await put(sealedId, "private", "thumb.webp");

    const temp = await createMediaRecord({
        fileName: "main.pdf",
        mediaId: newMediaId(),
        userId: user.id,
        appId: app.id,
        originalFileName: "doc.pdf",
        mimeType: "application/pdf",
        size: 200,
        thumbnailGenerated: false,
        accessControl: "private",
        temp: true,
    });
    await put(temp.mediaId, "private", "main.pdf");

    const { media: video } = await createProcessingMedia({
        owner,
        access: "public",
        size: 5000,
        queued: "mp4",
    });
    await upsertDerivative(db, {
        mediaRowId: video.id,
        name: "hls",
        status: "ready",
        bucket: "public",
        key: "hls/",
        size: 300,
    });
    await put(video.mediaId, "public", "main.mp4");
    await put(video.mediaId, "public", "hls/master.m3u8");
    await put(video.mediaId, "public", "hls/720p/0.ts");
    await put(video.mediaId, "private", "work/partial.mp4");
    await enqueue(db, {
        type: "media.mp4",
        payload: {},
        maxAttempts: 3,
        mediaId: video.id,
        appId: app.id,
    });

    const uploadingId = newMediaId();
    await createUploadingMediaRecord({
        mediaId: uploadingId,
        userId: user.id,
        appId: app.id,
        fileName: "main.mov",
        originalFileName: "clip.mov",
        mimeType: "video/quicktime",
        size: 700,
    });
    await put(uploadingId, "private", "main.mov");

    return {
        mediaIds: [sealedId, temp.mediaId, video.mediaId, uploadingId],
        sealedId,
        bytes: 1000 + 200 + 5000 + 300 + 700,
    };
}

function context(appRowId: string) {
    return {
        job: { appId: appRowId, attempts: 1, maxAttempts: 10 } as JobRow,
        signal: new AbortController().signal,
        workerId: "test",
    };
}

describe("purging a deleted app (Postgres and S3 storage)", { skip }, () => {
    test("deleting an app removes all of its files, rows and storage usage", async () => {
        const owner = await createOwner();
        const { user, app } = owner;
        const kept = await createApp({ userId: user.id, name: "Kept" });
        const keptFiles = await seedFiles({ user, app: kept });
        const files = await seedFiles(owner);

        assert.equal(
            await totalMediaSize({ userId: user.id }),
            files.bytes + keptFiles.bytes,
        );

        await softDeleteApp(user.id, app.appId);

        // Usage drops as soon as the app is deleted, before the purge runs.
        assert.equal(
            await totalMediaSize({ userId: user.id }),
            keptFiles.bytes,
        );
        const queued = await db.execute(
            sql`SELECT payload, status FROM jobs
                WHERE type = ${APP_PURGE_JOB} AND app_id = ${app.id}`,
        );
        assert.equal(queued.rows.length, 1);
        assert.equal((queued.rows[0] as { status: string }).status, "queued");
        assert.deepEqual((queued.rows[0] as { payload: unknown }).payload, {
            appId: app.id,
        });
        // The app's other jobs were cancelled, not the purge.
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM jobs WHERE app_id = ${app.id}
                    AND type <> ${APP_PURGE_JOB} AND status <> 'cancelled'`,
            ),
            0,
        );

        const result = await appPurgeJob.handler(
            { appId: app.id },
            context(app.id),
        );
        assert.deepEqual(result, { deleted: 4, failed: 0 });

        for (const mediaId of files.mediaIds) {
            assert.deepEqual(await storedKeys(mediaId), [], mediaId);
        }
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM media WHERE app_id = ${app.id}`,
            ),
            0,
        );
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM derivatives d
                    WHERE NOT EXISTS (SELECT 1 FROM media m WHERE m.id = d.media_id)`,
            ),
            0,
        );
        // The changes feed records the sealed media's delete.
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM media_tombstones
                    WHERE app_id = ${app.id} AND media_id = ${files.sealedId}`,
            ),
            1,
        );

        // The other app is untouched.
        for (const mediaId of keptFiles.mediaIds) {
            assert.notDeepEqual(await storedKeys(mediaId), [], mediaId);
        }
        assert.equal(
            await count(
                sql`SELECT count(*) AS n FROM media WHERE app_id = ${kept.id}`,
            ),
            4,
        );
        assert.equal(
            await totalMediaSize({ userId: user.id }),
            keptFiles.bytes,
        );

        // Running it again is harmless.
        assert.deepEqual(
            await appPurgeJob.handler({ appId: app.id }, context(app.id)),
            { deleted: 0, failed: 0 },
        );
    });

    test("a purge that couldn't delete everything fails as retryable and the next attempt finishes", async () => {
        const owner = await createOwner();
        const files = await seedFiles(owner);
        await softDeleteApp(owner.user.id, owner.app.appId);

        const original = mediaService.removeStoredFiles;
        let failures = 1;
        const stub = mock.method(
            mediaService,
            "removeStoredFiles",
            async (media: Parameters<typeof original>[0]) => {
                if (failures-- > 0) throw new Error("bucket unreachable");
                return original(media);
            },
        );
        try {
            await assert.rejects(
                appPurgeJob.handler(
                    { appId: owner.app.id },
                    context(owner.app.id),
                ),
                (error: unknown) =>
                    error instanceof JobError &&
                    error.retryable &&
                    /1 media items/.test(error.message),
            );
            assert.deepEqual(
                await appPurgeJob.handler(
                    { appId: owner.app.id },
                    context(owner.app.id),
                ),
                { deleted: 1, failed: 0 },
            );
        } finally {
            stub.mock.restore();
        }
        for (const mediaId of files.mediaIds) {
            assert.deepEqual(await storedKeys(mediaId), [], mediaId);
        }
    });

    test("refuses to purge an app that isn't deleted", async () => {
        const owner = await createOwner();
        const files = await seedFiles(owner);
        await assert.rejects(
            appPurgeJob.handler({ appId: owner.app.id }, context(owner.app.id)),
            (error: unknown) => error instanceof JobError && !error.retryable,
        );
        assert.notDeepEqual(await storedKeys(files.sealedId), []);
    });

    test("the jobs command finds apps deleted before the fix and queues their purge", async () => {
        const owner = await createOwner();
        await seedFiles(owner);
        // Deleted the old way: marked deleted, nothing queued.
        await db.execute(
            sql`UPDATE apps SET deleted = true WHERE id = ${owner.app.id}`,
        );
        const run = async (...argv: string[]) => {
            const out: string[] = [];
            const code = await runJobsCli(argv, {
                db,
                out: (line) => out.push(line),
                err: (line) => out.push(line),
            });
            return { code, out: out.join("\n") };
        };
        const purgeJobs = () =>
            count(
                sql`SELECT count(*) AS n FROM jobs WHERE type = ${APP_PURGE_JOB}
                    AND app_id = ${owner.app.id} AND status = 'queued'`,
            );

        const dryRun = await run("purge-deleted-apps");
        assert.equal(dryRun.code, 0);
        assert.match(
            dryRun.out,
            new RegExp(`${owner.app.appId}\\s+\\S+\\s+4\\s+7\\.0 KB`),
        );
        assert.match(dryRun.out, /--yes/);
        assert.equal(await purgeJobs(), 0);

        const queued = await run("purge-deleted-apps", "--yes");
        assert.equal(queued.code, 0);
        assert.equal(await purgeJobs(), 1);
        await run("purge-deleted-apps", "--yes");
        assert.equal(await purgeJobs(), 1, "never queues a second purge");

        await appPurgeJob.handler(
            { appId: owner.app.id },
            context(owner.app.id),
        );
        assert.doesNotMatch(
            (await run("purge-deleted-apps")).out,
            new RegExp(owner.app.appId),
        );
    });
});
