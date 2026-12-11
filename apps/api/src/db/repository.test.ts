import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, setDb, type AppDb } from "./client.js";
import * as schema from "./schema/index.js";
import {
    ApiKeyLimitError,
    countMedia,
    createAccount,
    createApp,
    createMediaRecord,
    createSignature,
    deleteExpiredSignatures,
    findApiKeyByHash,
    findApiKeyForAuth,
    getAppByPublicId,
    getMediaRecord,
    getSignature,
    insertApiKey,
    listActiveApiKeys,
    listApps,
    listMedia,
    revokeApiKey,
    softDeleteApp,
    completeUploadingMediaRecord,
    createUploadingMediaRecord,
    deleteUploadingMediaRecord,
    getUploadingMediaSize,
    listExpiredTempMedia,
    listMediaRecordsByIds,
    listStaleUploadingMedia,
    touchUploadingMediaRecord,
    createTusUploadRecord,
    totalMediaSize,
    syncBootstrapApiKey,
    touchApiKeyLastUsed,
    countMediaHashJobsInFlight,
    getMediaRowForHashing,
    listMediaMissingSha256,
    setMissingMediaSha256,
    claimSeal,
    commitSeal,
    findSealedMediaIdAtPath,
    isPathTakenViolation,
} from "./repository.js";
import { sealForTests } from "./test-records.js";
import { createApiKey, getApiKeyBySecret } from "../apikey/queries.js";
import { hashApiKeySecret } from "../apikey/secret.js";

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

let accountCount = 0;
async function account() {
    accountCount += 1;
    return createAccount({ email: `owner${accountCount}@example.com` });
}

describe("repository", () => {
    test("keeps temp semantics and group prefixes per app", async () => {
        const user = await account();
        const app = await createApp({ userId: user.id, name: "Second" });

        await createMediaRecord({
            fileName: "objects/a",
            mediaId: "media-sealed",
            userId: user.id,
            appId: app.id,
            originalFileName: "a.png",
            mimeType: "image/png",
            size: 10,
            thumbnailGenerated: false,
            accessControl: "private",
            group: "photos/vacation",
            temp: true,
        });
        await createMediaRecord({
            fileName: "objects/b",
            mediaId: "media-listed",
            userId: user.id,
            appId: app.id,
            originalFileName: "b.png",
            mimeType: "image/png",
            size: 20,
            thumbnailGenerated: false,
            accessControl: "private",
            group: "Photos/other",
            temp: false,
        });

        assert.equal(await countMedia({ userId: user.id, appId: app.id }), 1);
        assert.notEqual(
            await getMediaRecord({
                userId: user.id,
                appId: app.id,
                mediaId: "media-sealed",
            }),
            null,
        );

        await sealForTests({
            userId: user.id,
            appId: app.id,
            mediaId: "media-sealed",
        });
        assert.equal(await countMedia({ userId: user.id, appId: app.id }), 2);

        const prefixed = await listMedia({
            userId: user.id,
            appId: app.id,
            group: "photos",
        });
        assert.deepEqual(
            prefixed.map((row) => row.mediaId),
            ["media-sealed"],
        );

        const signature = await createSignature({
            userId: user.id,
            appId: app.id,
            validTill: new Date(Date.now() - 1000),
        });
        assert.notEqual(await getSignature(signature.signature), null);
        await deleteExpiredSignatures(user.id);
        assert.equal(await getSignature(signature.signature), null);
    });

    test("a new account gets a default app with no API key", async () => {
        const user = await account();
        const apps = await listApps(user.id);

        assert.equal(apps.length, 1);
        assert.equal(apps[0].default, true);
        assert.deepEqual(await listActiveApiKeys(apps[0].id), []);
    });
});

describe("API keys", () => {
    test("stores only the hash and display prefix", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey, secret } = await createApiKey({
            appId: app.id,
            name: "Server",
            createdById: user.id,
        });

        assert.match(secret, /^ml_live_[A-Za-z0-9_-]{43}$/);
        assert.match(apiKey.apiKeyId, /^ak_/);
        assert.equal(apiKey.keyPrefix, secret.slice(0, 12));
        assert.equal(apiKey.keyHash, hashApiKeySecret(secret));
        const [row] = await getDb()
            .select()
            .from(schema.apiKeys)
            .where(eq(schema.apiKeys.id, apiKey.id));
        assert.equal(JSON.stringify(row).includes(secret), false);
    });

    test("resolves a secret to its key, app and owner", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey, secret } = await createApiKey({
            appId: app.id,
            name: "Server",
        });

        const found = await getApiKeyBySecret(secret);
        assert.equal(found?.key.id, apiKey.id);
        assert.equal(found?.app.id, app.id);
        assert.equal(found?.ownerActive, true);
        assert.equal(await getApiKeyBySecret(`${secret}x`), null);
    });

    test("revoked keys, expired keys and keys of deleted apps don't resolve", async () => {
        const user = await account();
        const app = await createApp({ userId: user.id, name: "Doomed" });
        const revoked = await createApiKey({ appId: app.id, name: "Revoked" });
        const expired = await insertApiKey({
            appId: app.id,
            name: "Expired",
            keyHash: hashApiKeySecret("expired-secret"),
            keyPrefix: "expi",
            createdByType: "user",
            expiresAt: new Date(Date.now() - 1000),
        });
        const live = await createApiKey({ appId: app.id, name: "Live" });

        assert.equal(await revokeApiKey(app.id, revoked.apiKey.apiKeyId), true);
        assert.equal(await findApiKeyForAuth(revoked.apiKey.keyHash), null);
        assert.equal(await findApiKeyForAuth(expired.keyHash), null);
        assert.notEqual(await findApiKeyForAuth(live.apiKey.keyHash), null);
        assert.deepEqual(
            (await listActiveApiKeys(app.id)).map((key) => key.name),
            ["Live"],
        );

        await softDeleteApp(user.id, app.appId);
        assert.equal(await findApiKeyForAuth(live.apiKey.keyHash), null);
        assert.equal(await getAppByPublicId(user.id, app.appId), null);
        assert.notEqual(
            (await findApiKeyByHash(live.apiKey.keyHash))?.revokedAt,
            undefined,
            "deleting the app revokes its keys",
        );
    });

    test("revoking a missing or already revoked key returns false", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey } = await createApiKey({ appId: app.id, name: "Once" });

        assert.equal(await revokeApiKey(app.id, "ak_missing"), false);
        assert.equal(await revokeApiKey(app.id, apiKey.apiKeyId), true);
        assert.equal(await revokeApiKey(app.id, apiKey.apiKeyId), false);
    });

    test("deactivated owners are reported, not hidden", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { secret } = await createApiKey({ appId: app.id, name: "Key" });
        await getDb()
            .update(schema.profiles)
            .set({ active: false })
            .where(eq(schema.profiles.userId, user.id));

        assert.equal((await getApiKeyBySecret(secret))?.ownerActive, false);
    });

    test("records last use at most every five minutes", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey } = await createApiKey({ appId: app.id, name: "Key" });

        await touchApiKeyLastUsed(apiKey.id);
        const first = (await findApiKeyByHash(apiKey.keyHash))?.lastUsedAt;
        assert.ok(first);
        await touchApiKeyLastUsed(apiKey.id);
        const second = (await findApiKeyByHash(apiKey.keyHash))?.lastUsedAt;
        assert.equal(second?.getTime(), first.getTime());
    });

    test("an app has at most 10 active keys", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const keys = [];
        for (let index = 0; index < 10; index += 1) {
            keys.push(
                await createApiKey({ appId: app.id, name: `Key ${index}` }),
            );
        }

        await assert.rejects(
            createApiKey({ appId: app.id, name: "Eleventh" }),
            ApiKeyLimitError,
        );
        await revokeApiKey(app.id, keys[0].apiKey.apiKeyId);
        await createApiKey({ appId: app.id, name: "Replacement" });
    });

    test("revoking a key deletes the signatures it minted, and only those", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey } = await createApiKey({ appId: app.id, name: "Key" });
        const minted = await createSignature({
            userId: user.id,
            appId: app.id,
            apiKeyId: apiKey.id,
        });
        const dashboard = await createSignature({
            userId: user.id,
            appId: app.id,
        });

        await revokeApiKey(app.id, apiKey.apiKeyId);
        assert.equal(await getSignature(minted.signature), null);
        assert.notEqual(await getSignature(dashboard.signature), null);
    });

    test("deleting an app deletes all of its signatures", async () => {
        const user = await account();
        const app = await createApp({ userId: user.id, name: "Doomed" });
        const signature = await createSignature({
            userId: user.id,
            appId: app.id,
        });

        await softDeleteApp(user.id, app.appId);
        assert.equal(await getSignature(signature.signature), null);
    });
});

describe("bootstrap keys", () => {
    test("syncs the configured key and keeps it on its app", async () => {
        const user = await account();
        const [defaultApp] = await listApps(user.id);
        const other = await createApp({ userId: user.id, name: "Other" });
        const sync = (appId: string, secret: string) =>
            syncBootstrapApiKey({
                appId,
                keyHash: hashApiKeySecret(secret),
                keyPrefix: secret.slice(0, 12),
                name: "Bootstrap",
            });

        assert.equal(await sync(defaultApp.id, "first-secret"), "created");
        assert.equal(await sync(defaultApp.id, "first-secret"), "unchanged");
        // A later default app doesn't move or break the existing key.
        assert.equal(await sync(other.id, "first-secret"), "unchanged");
        assert.equal(
            (await findApiKeyForAuth(hashApiKeySecret("first-secret")))?.app.id,
            defaultApp.id,
        );

        const signature = await createSignature({
            userId: user.id,
            appId: defaultApp.id,
            apiKeyId: (await findApiKeyByHash(
                hashApiKeySecret("first-secret"),
            ))!.id,
        });
        assert.equal(await sync(defaultApp.id, "second-secret"), "created");
        assert.equal(
            await findApiKeyForAuth(hashApiKeySecret("first-secret")),
            null,
            "rotating revokes the old key",
        );
        assert.equal(await getSignature(signature.signature), null);

        assert.equal(await sync(defaultApp.id, "first-secret"), "restored");
        assert.notEqual(
            await findApiKeyForAuth(hashApiKeySecret("first-secret")),
            null,
        );
        assert.equal(
            await findApiKeyForAuth(hashApiKeySecret("second-secret")),
            null,
        );
    });

    test("refuses a value that belongs to a dashboard key", async () => {
        const user = await account();
        const [app] = await listApps(user.id);
        const { apiKey } = await createApiKey({ appId: app.id, name: "Mine" });

        assert.equal(
            await syncBootstrapApiKey({
                appId: app.id,
                keyHash: apiKey.keyHash,
                keyPrefix: apiKey.keyPrefix,
                name: "Bootstrap",
            }),
            "conflict",
        );
    });
});

async function getMediaRowId(mediaId: string): Promise<string | undefined> {
    const [row] = await getDb()
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(eq(schema.media.mediaId, mediaId));
    return row?.id;
}

describe("media hashes", () => {
    const HASH_A = "a".repeat(64);
    const HASH_B = "b".repeat(64);

    async function media(
        mediaId: string,
        input: { sha256?: string | null; createdAt?: Date } = {},
    ) {
        const user = await account();
        const [app] = await listApps(user.id);
        const row = await createMediaRecord({
            fileName: "main.png",
            mediaId,
            userId: user.id,
            appId: app.id,
            originalFileName: `${mediaId}.png`,
            mimeType: "image/png",
            size: 10,
            thumbnailGenerated: false,
            accessControl: "private",
            temp: false,
            sha256: input.sha256,
            createdAt: input.createdAt,
        });
        return { userId: user.id, appId: app.id, mediaId, rowId: row.id };
    }

    test("filters the list and count by hash", async () => {
        const one = await media("hash-filter-a", { sha256: HASH_A });
        await createMediaRecord({
            fileName: "main.png",
            mediaId: "hash-filter-b",
            userId: one.userId,
            appId: one.appId,
            originalFileName: "b.png",
            mimeType: "image/png",
            size: 10,
            thumbnailGenerated: false,
            accessControl: "private",
            temp: false,
            sha256: HASH_B,
        });
        const ids = { userId: one.userId, appId: one.appId };

        const found = await listMedia({ ...ids, sha256: HASH_A });
        assert.deepEqual(
            found.map((row) => [row.mediaId, row.sha256]),
            [["hash-filter-a", HASH_A]],
        );
        assert.equal(await countMedia({ ...ids, sha256: HASH_B }), 1);
        assert.equal(await countMedia({ ...ids, sha256: "c".repeat(64) }), 0);
        assert.equal(await countMedia(ids), 2);
    });

    test("the job fills only a missing hash of the file it read", async () => {
        const ids = await media("hash-fill");
        assert.equal((await getMediaRecord(ids))?.sha256, null);

        // A seal converted the file meanwhile: another name and type.
        assert.equal(
            await setMissingMediaSha256({
                mediaRowId: ids.rowId,
                fileName: "main.webp",
                mimeType: "image/png",
                contentVersion: 0,
                sha256: HASH_A,
            }),
            false,
        );
        assert.equal(
            await setMissingMediaSha256({
                mediaRowId: ids.rowId,
                fileName: "main.png",
                mimeType: "image/webp",
                contentVersion: 0,
                sha256: HASH_A,
            }),
            false,
        );
        // A replacement changed the content meanwhile, same name and type.
        assert.equal(
            await setMissingMediaSha256({
                mediaRowId: ids.rowId,
                fileName: "main.png",
                mimeType: "image/png",
                contentVersion: 1,
                sha256: HASH_A,
            }),
            false,
        );
        assert.equal(
            await setMissingMediaSha256({
                mediaRowId: ids.rowId,
                fileName: "main.png",
                mimeType: "image/png",
                contentVersion: 0,
                sha256: HASH_A,
            }),
            true,
        );
        // Never overwrites a known hash.
        assert.equal(
            await setMissingMediaSha256({
                mediaRowId: ids.rowId,
                fileName: "main.png",
                mimeType: "image/png",
                contentVersion: 0,
                sha256: HASH_B,
            }),
            false,
        );
        assert.equal((await getMediaRecord(ids))?.sha256, HASH_A);
        assert.equal((await getMediaRowForHashing(ids.rowId))?.sha256, HASH_A);
    });

    test("the backfill lists old unhashed media without a hash job", async () => {
        const old = new Date("2001-01-01T00:00:00Z");
        const unhashed = await media("backfill-unhashed", { createdAt: old });
        const queued = await media("backfill-queued", { createdAt: old });
        await media("backfill-hashed", { createdAt: old, sha256: HASH_A });
        await media("backfill-new");

        await getDb()
            .insert(schema.jobs)
            .values({
                id: "hash-job-backfill-queued",
                type: "media.hash",
                payload: { mediaRowId: queued.rowId },
                mediaId: queued.rowId,
                status: "queued",
                maxAttempts: 5,
            });

        const listed = await listMediaMissingSha256({
            createdBefore: new Date("2002-01-01T00:00:00Z"),
            limit: 100,
        });
        const ids = listed.map((row) => row.id);
        assert.ok(ids.includes(unhashed.rowId));
        assert.ok(!ids.includes(queued.rowId));
        assert.equal(listed.length, 1);
        assert.equal(await countMediaHashJobsInFlight(), 1);
    });
});

describe("media paths", () => {
    async function owner() {
        const user = await account();
        const [app] = await listApps(user.id);
        return { userId: user.id, appId: app.id };
    }
    async function media(
        ids: { userId: string; appId: string },
        mediaId: string,
        at: { group?: string; name?: string; unique?: boolean },
        temp: boolean,
    ) {
        return await createMediaRecord({
            fileName: "main.png",
            mediaId,
            userId: ids.userId,
            appId: ids.appId,
            originalFileName: at.name ?? `${mediaId}.png`,
            group: at.group,
            mimeType: "image/png",
            size: 10,
            thumbnailGenerated: false,
            accessControl: "private",
            temp,
            uniquePath: at.unique ?? false,
        });
    }
    async function seal(rowId: string): Promise<string> {
        const [row] = await getDb()
            .select()
            .from(schema.media)
            .where(eq(schema.media.id, rowId));
        const token = `seal-${rowId}`;
        const claim = await claimSeal({
            userId: row.userId,
            appId: row.appId,
            mediaId: row.mediaId,
            token,
            claimMs: 60_000,
        });
        assert.equal(claim.status, "claimed");
        return await commitSeal({
            mediaRowId: rowId,
            token,
            processingStatus: "ready",
            metadata: null,
            inTransaction: async () => {},
        });
    }

    test("finds the sealed media at a path ignoring case, flagged or not", async () => {
        const ids = await owner();
        const beach = { group: "/Trips/2026", name: "Beach.jpg" };
        await media(ids, "path-legacy", beach, false);
        await media(
            ids,
            "path-temp",
            { group: "/drafts", name: "a.jpg", unique: true },
            true,
        );

        assert.equal(
            await findSealedMediaIdAtPath({
                appId: ids.appId,
                folder: "/trips/2026",
                fileName: "beach.JPG",
            }),
            "path-legacy",
            "a file uploaded without uniquePath still occupies its path",
        );
        assert.equal(
            await findSealedMediaIdAtPath({
                appId: ids.appId,
                folder: "/drafts",
                fileName: "a.jpg",
            }),
            null,
            "a temporary upload doesn't hold its path",
        );
        // Another app's paths are its own.
        const other = await owner();
        assert.equal(
            await findSealedMediaIdAtPath({
                appId: other.appId,
                folder: "/Trips/2026",
                fileName: "Beach.jpg",
            }),
            null,
        );
    });

    test("media with no group holds its name at the root", async () => {
        const ids = await owner();
        await media(ids, "root-null", { name: "Photo.jpg" }, false);
        await media(ids, "root-empty", { group: "", name: "notes.txt" }, false);
        await media(ids, "root-slash", { group: "/", name: "a.png" }, false);
        await media(
            ids,
            "root-label",
            { group: "avatars", name: "b.png" },
            false,
        );
        const at = (fileName: string) =>
            findSealedMediaIdAtPath({
                appId: ids.appId,
                folder: "/",
                fileName,
            });
        assert.equal(await at("photo.JPG"), "root-null");
        assert.equal(await at("notes.txt"), "root-empty");
        assert.equal(await at("A.png"), "root-slash");
        assert.equal(await at("b.png"), null, "a label group isn't the root");
        // And a unique-path draft named like one of them can't be sealed.
        const draft = await media(
            ids,
            "root-draft",
            { group: "/", name: "PHOTO.jpg", unique: true },
            true,
        );
        assert.equal(await seal(draft.id), "path_taken");
    });

    test("the unique index refuses a second unique-path media at a path", async () => {
        const ids = await owner();
        await media(
            ids,
            "path-unique-a",
            { group: "/a", name: "b.png", unique: true },
            false,
        );
        await assert.rejects(
            media(
                ids,
                "path-unique-b",
                { group: "/A", name: "B.PNG", unique: true },
                false,
            ),
            (err: unknown) => isPathTakenViolation(err),
        );
        // Uploads without uniquePath, and temporary uploads, may share it.
        await media(
            ids,
            "path-legacy-1",
            { group: "/a", name: "b.png" },
            false,
        );
        await media(
            ids,
            "path-legacy-2",
            { group: "/a", name: "b.png" },
            false,
        );
        await media(
            ids,
            "path-temp-1",
            { group: "/a", name: "b.png", unique: true },
            true,
        );
        await media(
            ids,
            "path-temp-2",
            { group: "/a", name: "b.png", unique: true },
            true,
        );
    });

    test("the second seal at a path is refused and stays temporary", async () => {
        const ids = await owner();
        const first = await media(
            ids,
            "path-seal-1",
            { group: "/x", name: "y.png", unique: true },
            true,
        );
        const second = await media(
            ids,
            "path-seal-2",
            { group: "/X", name: "Y.png", unique: true },
            true,
        );
        assert.equal(await seal(first.id), "committed");
        assert.equal(await seal(second.id), "path_taken");
        const [row] = await getDb()
            .select({ temp: schema.media.temp })
            .from(schema.media)
            .where(eq(schema.media.id, second.id));
        assert.equal(row.temp, true);
    });

    test("a unique-path seal is refused next to a file uploaded without it", async () => {
        const ids = await owner();
        await media(ids, "path-old", { group: "/docs", name: "a.pdf" }, false);
        const draft = await media(
            ids,
            "path-new",
            { group: "/Docs", name: "A.pdf", unique: true },
            true,
        );
        assert.equal(await seal(draft.id), "path_taken");
    });

    test("lists and counts by folder, ignoring case, on folder boundaries", async () => {
        const ids = await owner();
        await media(ids, "folder-1", { group: "/Trips/2026" }, false);
        await media(ids, "folder-2", { group: "/trips/2026/sub" }, false);
        await media(ids, "folder-3", { group: "/trips/2025" }, false);
        await media(ids, "folder-4", { group: "/trips/2026-old" }, false);
        await media(ids, "folder-5", { group: "/trips_2026" }, false);
        await media(ids, "folder-6", { group: "avatars" }, false);
        await media(ids, "folder-7", {}, false);

        const listed = async (folder: string) =>
            (await listMedia({ ...ids, folder, recordsPerPage: 50 }))
                .map((row) => row.mediaId)
                .sort();
        assert.deepEqual(await listed("/TRIPS/2026"), ["folder-1", "folder-2"]);
        // `_` and `%` are matched literally.
        assert.deepEqual(await listed("/trips_2026"), ["folder-5"]);
        await media(ids, "folder-8", { group: "" }, false);
        // Media with no group is at the root; a group that isn't a path
        // ("avatars") is in no folder.
        assert.deepEqual(await listed("/"), [
            "folder-1",
            "folder-2",
            "folder-3",
            "folder-4",
            "folder-5",
            "folder-7",
            "folder-8",
        ]);
        assert.equal(await countMedia({ ...ids, folder: "/" }), 7);
        assert.equal(await countMedia({ ...ids, folder: "/trips" }), 4);
    });
});

describe("uploads in progress", () => {
    async function startUpload(mediaId: string, size: number) {
        const user = await account();
        const [app] = await listApps(user.id);
        await createUploadingMediaRecord({
            mediaId,
            userId: user.id,
            appId: app.id,
            fileName: "main.mp4",
            originalFileName: "clip.mp4",
            mimeType: "video/mp4",
            size,
        });
        return { userId: user.id, appId: app.id, mediaId };
    }

    test("stay hidden but hold their declared size in storage", async () => {
        const ids = await startUpload("uploading-hidden", 5000);

        assert.equal(await getMediaRecord(ids), null);
        assert.deepEqual(
            await listMediaRecordsByIds({ ...ids, mediaIds: [ids.mediaId] }),
            [],
        );
        assert.equal(await countMedia(ids), 0);
        assert.deepEqual(await listMedia(ids), []);
        assert.equal(await totalMediaSize({ userId: ids.userId }), 5000);
        assert.equal(await getUploadingMediaSize(ids.mediaId), 5000);

        // Sealing an unfinished upload does nothing.
        await sealForTests(ids);
        assert.equal(await getMediaRecord(ids), null);
    });

    test("become normal temp media once completed", async () => {
        const ids = await startUpload("uploading-complete", 5000);

        assert.equal(
            await completeUploadingMediaRecord({
                mediaId: ids.mediaId,
                fileName: "main.mp4",
                mimeType: "video/mp4",
                size: 4800,
                sha256: "a".repeat(64),
                thumbnailGenerated: true,
                accessControl: "public",
                group: "clips",
                caption: "hi",
            }),
            (await getMediaRowId(ids.mediaId)) ?? "missing",
        );
        const media = await getMediaRecord(ids);
        assert.ok(media);
        assert.equal(media.size, 4800);
        assert.equal(media.sha256, "a".repeat(64));
        assert.equal(media.temp, true);
        assert.equal(media.accessControl, "public");
        assert.equal(media.group, "clips");
        assert.equal(await getUploadingMediaSize(ids.mediaId), null);

        // Completing twice doesn't touch the finished row.
        assert.equal(
            await completeUploadingMediaRecord({
                mediaId: ids.mediaId,
                fileName: "main.mp4",
                mimeType: "video/mp4",
                size: 1,
                thumbnailGenerated: false,
                accessControl: "private",
            }),
            null,
        );
        assert.equal((await getMediaRecord(ids))?.size, 4800);
    });

    test("can be deleted, which never touches finished media", async () => {
        const ids = await startUpload("uploading-delete", 10);
        await deleteUploadingMediaRecord(ids.mediaId);
        assert.equal(await totalMediaSize({ userId: ids.userId }), 0);
        assert.equal(
            await completeUploadingMediaRecord({
                mediaId: ids.mediaId,
                fileName: "main.mp4",
                mimeType: "video/mp4",
                size: 10,
                thumbnailGenerated: false,
                accessControl: "private",
            }),
            null,
        );

        await createMediaRecord({
            fileName: "main.png",
            mediaId: "finished-keep",
            userId: ids.userId,
            appId: ids.appId,
            originalFileName: "a.png",
            mimeType: "image/png",
            size: 1,
            thumbnailGenerated: false,
            accessControl: "private",
            temp: true,
        });
        await deleteUploadingMediaRecord("finished-keep");
        assert.ok(await getMediaRecord({ ...ids, mediaId: "finished-keep" }));
    });

    test("expire with other temp media, so a crash gets cleaned up", async () => {
        const ids = await startUpload("uploading-expire", 10);
        const expired = await listExpiredTempMedia(new Date(Date.now() + 1000));
        assert.ok(expired.some((m) => m.mediaId === ids.mediaId));
    });
});

describe("stale uploads", () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60 * 1000);

    async function upload(mediaId: string, lastActive: Date) {
        const user = await account();
        const [app] = await listApps(user.id);
        await createUploadingMediaRecord({
            mediaId,
            userId: user.id,
            appId: app.id,
            fileName: "main.bin",
            originalFileName: "a.bin",
            mimeType: "application/octet-stream",
            size: 100,
        });
        await getDb()
            .update(schema.media)
            .set({ updatedAt: lastActive, createdAt: lastActive })
            .where(eq(schema.media.mediaId, mediaId));
        return { userId: user.id, appId: app.id };
    }

    async function tusFor(
        mediaId: string,
        owner: { userId: string; appId: string },
        expiresAt: Date,
    ) {
        await createTusUploadRecord({
            uploadId: `i/${mediaId}/main.bin`,
            mediaId,
            userId: owner.userId,
            appId: owner.appId,
            uploadLength: 100,
            metadata: {
                fileName: "a.bin",
                mimeType: "application/octet-stream",
                accessControl: "private",
            },
            expiresAt,
        });
    }

    const staleIds = async () =>
        (await listStaleUploadingMedia(minutesAgo(30))).map((m) => m.mediaId);

    test("an upload with no activity past the cutoff is stale", async () => {
        await upload("stale-old", minutesAgo(45));
        await upload("stale-fresh", minutesAgo(5));
        const ids = await staleIds();
        assert.ok(ids.includes("stale-old"));
        assert.ok(!ids.includes("stale-fresh"));
    });

    test("a heartbeat keeps a long upload alive", async () => {
        await upload("stale-heartbeat", minutesAgo(45));
        await touchUploadingMediaRecord("stale-heartbeat");
        assert.ok(!(await staleIds()).includes("stale-heartbeat"));
    });

    test("a resumable tus upload is never stale while its tus row lives", async () => {
        const owner = await upload("stale-tus-live", minutesAgo(600));
        await tusFor("stale-tus-live", owner, new Date(Date.now() + 3600e3));
        assert.ok(!(await staleIds()).includes("stale-tus-live"));
        // Nor does the 24-hour temp expiry take it.
        const expired = await listExpiredTempMedia(new Date());
        assert.ok(!expired.some((m) => m.mediaId === "stale-tus-live"));
    });

    test("a tus upload whose tus row expired is stale", async () => {
        const owner = await upload("stale-tus-expired", minutesAgo(600));
        await tusFor("stale-tus-expired", owner, minutesAgo(1));
        assert.ok((await staleIds()).includes("stale-tus-expired"));
    });

    test("finished uploads are never stale", async () => {
        const owner = await upload("stale-finished", minutesAgo(600));
        await completeUploadingMediaRecord({
            mediaId: "stale-finished",
            fileName: "main.bin",
            mimeType: "application/octet-stream",
            size: 100,
            thumbnailGenerated: false,
            accessControl: "private",
        });
        await getDb()
            .update(schema.media)
            .set({ updatedAt: minutesAgo(600) })
            .where(eq(schema.media.mediaId, "stale-finished"));
        assert.ok(!(await staleIds()).includes("stale-finished"));
        assert.equal(await deleteUploadingMediaRecord("stale-finished"), false);
        assert.ok(
            await getMediaRecord({ ...owner, mediaId: "stale-finished" }),
        );
    });
});
