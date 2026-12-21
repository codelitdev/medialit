/**
 * The changes feed against real Postgres: concurrent writers in one app get
 * numbers in commit order, so a reader never skips a change that commits
 * late. PGlite has one connection and can't show this.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
    createTestPostgres,
    testPostgresUrl,
    type TestPostgres,
} from "../jobs/test-postgres.js";
import { setDb } from "./client.js";
import { createMediaRecord } from "./repository.js";
import { listMediaChanges } from "./media-changes.js";
import { createOwner, sealForTests } from "./test-records.js";

const skip = testPostgresUrl
    ? false
    : "JOBS_TEST_DATABASE_URL is not set; run bun run test:integration:stack";

describe("changes feed on Postgres", { skip }, () => {
    let postgres: TestPostgres;
    let pool: pg.Pool;

    before(async () => {
        postgres = await createTestPostgres(testPostgresUrl!);
        setDb(postgres.db);
        pool = new pg.Pool({ connectionString: postgres.url, max: 4 });
    });

    after(async () => {
        await pool?.end();
        await postgres?.drop();
    });

    async function sealed(
        owner: Awaited<ReturnType<typeof createOwner>>,
        mediaId: string,
    ) {
        await createMediaRecord({
            fileName: "main.png",
            mediaId,
            userId: owner.user.id,
            appId: owner.app.id,
            originalFileName: `${mediaId}.png`,
            mimeType: "image/png",
            size: 10,
            thumbnailGenerated: false,
            accessControl: "private",
            temp: true,
        });
        await sealForTests({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId,
        });
    }

    test("a change that commits late is never skipped", async () => {
        const owner = await createOwner();
        await sealed(owner, "pg-first");
        await sealed(owner, "pg-second");
        const read = (after: { seq: number; mediaId: string }) =>
            listMediaChanges({
                userId: owner.user.id,
                appId: owner.app.id,
                after,
                floor: 0,
                limit: 100,
            });
        const start = await read({ seq: -1, mediaId: "" });
        const last = start.changes[start.changes.length - 1]!;
        const cursor = { seq: last.seq, mediaId: "pg-second" };

        const slow = await pool.connect();
        const fast = await pool.connect();
        try {
            await slow.query("BEGIN");
            await slow.query(
                "UPDATE media SET caption = 'slow' WHERE media_id = 'pg-first'",
            );
            // The fast writer waits for the slow one's number to commit.
            const fastWrite = fast.query(
                "UPDATE media SET caption = 'fast' WHERE media_id = 'pg-second'",
            );
            await new Promise((resolve) => setTimeout(resolve, 300));
            const waiting = await pool.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
            );
            assert.equal(waiting.rows[0].n, 1);
            assert.deepEqual((await read(cursor)).changes, []);

            await slow.query("COMMIT");
            await fastWrite;
        } finally {
            slow.release();
            fast.release();
        }

        const changes = (await read(cursor)).changes;
        assert.deepEqual(
            changes.map((change) =>
                change.type === "upsert" ? change.media.caption : change.type,
            ),
            ["slow", "fast"],
        );
        assert.equal(changes[1]!.seq, changes[0]!.seq + 1);
    });

    test("a rolled-back change gives its number back", async () => {
        const owner = await createOwner();
        await sealed(owner, "pg-rollback");
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(
                "UPDATE media SET caption = 'never' WHERE media_id = 'pg-rollback'",
            );
            await client.query("ROLLBACK");
        } finally {
            client.release();
        }
        await pool.query(
            "UPDATE media SET caption = 'kept' WHERE media_id = 'pg-rollback'",
        );
        const { changes } = await listMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            after: { seq: -1, mediaId: "" },
            floor: 0,
            limit: 100,
        });
        // Sealing took 1; the rolled-back update's 2 went to the next.
        assert.deepEqual(
            changes.map((change) => change.seq),
            [2],
        );
    });
});
