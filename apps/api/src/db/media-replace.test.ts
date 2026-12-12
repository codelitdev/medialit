import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, setDb, type AppDb } from "./client.js";
import * as schema from "./schema/index.js";
import {
    claimSeal,
    completeUploadingMediaRecord,
    createMediaRecord,
    createUploadingMediaRecord,
    deleteClaimedMediaRecord,
    deleteMediaRecord,
    findSealedMediaAtPath,
    getMediaRecord,
    totalMediaSize,
} from "./repository.js";
import { listDerivatives, upsertDerivative } from "./derivatives.js";
import {
    claimReplaceTarget,
    commitReplace,
    findReplaceTarget,
    isMediaBusy,
    updateMediaDetails,
    type ReplaceContent,
} from "./media-replace.js";
import { listMediaChanges } from "./media-changes.js";
import { createOwner, sealForTests } from "./test-records.js";
import { enqueue } from "../jobs/queue.js";
import { InvalidPathError } from "../media/media-path.js";
import { planUpdate, changedFields } from "../media/update.js";
import {
    ReplaceRejectedError,
    ReplaceTargetGoneError,
    checkSignatureUse,
    extensionOf,
    resolveReplacement,
} from "../media/replace.js";
import { mediaInvalidationPaths } from "../services/cdn.js";
import { InvalidIfMatchError, parseIfMatch } from "../media/preconditions.js";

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

let count = 0;

/** A sealed media with a thumbnail derivative. */
async function sealed(
    owner: Owner,
    options: {
        name?: string;
        group?: string;
        caption?: string;
        uniquePath?: boolean;
    } = {},
) {
    count += 1;
    const mediaId = `replace-${count}`;
    const record = await createMediaRecord({
        fileName: "main.png",
        mediaId,
        userId: owner.user.id,
        appId: owner.app.id,
        originalFileName: options.name ?? `photo-${count}.png`,
        mimeType: "image/png",
        size: 100,
        sha256: "a".repeat(64),
        thumbnailGenerated: true,
        accessControl: "public",
        group: options.group,
        caption: options.caption,
        uniquePath: options.uniquePath,
        temp: true,
    });
    await sealForTests({
        userId: owner.user.id,
        appId: owner.app.id,
        mediaId,
    });
    await upsertDerivative(getDb(), {
        mediaRowId: record.id,
        name: "thumbnail",
        status: "ready",
        key: "thumb.webp",
        size: 7,
        bucket: "public",
    });
    return { mediaId, rowId: record.id };
}

/** A finished replacement upload for `replaces`, claimed for seal, with
 * the media it replaces claimed for it as seal does before writing. */
async function replacement(
    owner: Owner,
    replaces: string,
    size = 40,
    replacesVersion?: number,
) {
    count += 1;
    const mediaId = `upload-${count}`;
    await createUploadingMediaRecord({
        mediaId,
        userId: owner.user.id,
        appId: owner.app.id,
        fileName: "main.png",
        originalFileName: "new.png",
        mimeType: "image/png",
        size,
    });
    await completeUploadingMediaRecord({
        mediaId,
        fileName: "main.png",
        mimeType: "image/png",
        size,
        sha256: "b".repeat(64),
        thumbnailGenerated: true,
        thumbnailSize: 5,
        accessControl: "public",
        replacesMediaId: replaces,
        replacesVersion,
    });
    const token = `token-${count}`;
    const claim = await claimSeal({
        userId: owner.user.id,
        appId: owner.app.id,
        mediaId,
        token,
        claimMs: 60_000,
    });
    assert.equal(claim.status, "claimed");
    const target = await findReplaceTarget({
        userId: owner.user.id,
        appId: owner.app.id,
        mediaId: replaces,
    });
    if (target) {
        assert.equal(
            (
                await claimReplaceTarget({
                    targetRowId: target.id,
                    token,
                    claimMs: 60_000,
                })
            ).status,
            "claimed",
        );
    }
    return {
        mediaId,
        token,
        rowId: (claim as { mediaRowId: string }).mediaRowId,
    };
}

const content: ReplaceContent = {
    fileName: "main.png",
    mimeType: "image/png",
    size: 40,
    sha256: "b".repeat(64),
    thumbnailGenerated: true,
    thumbnailSize: 5,
    metadata: { width: 2, height: 2 } as any,
    processingStatus: "ready",
};

describe("commitReplace", () => {
    test("gives the media the new content and keeps its ID and path", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, {
            name: "beach.png",
            group: "/photos",
            caption: "Beach",
        });
        await upsertDerivative(getDb(), {
            mediaRowId: target.rowId,
            name: "poster",
            status: "ready",
            key: "poster.webp",
            size: 3,
        });
        const upload = await replacement(owner, target.mediaId);
        const { changes: before } = await listMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            after: { seq: -1, mediaId: "" },
            floor: -1,
            limit: 100,
        });
        let ranWith: string | undefined;

        const result = await commitReplace({
            uploadRowId: upload.rowId,
            token: upload.token,
            content,
            inTransaction: async (_tx, rowId) => {
                ranWith = rowId;
            },
        });

        assert.equal(result.status, "committed");
        if (result.status !== "committed") return;
        assert.equal(ranWith, target.rowId);
        assert.equal(result.before.size, 100);
        assert.deepEqual(result.oldDerivatives.map((d) => d.name).sort(), [
            "poster",
            "thumbnail",
        ]);
        const media = await getMediaRecord({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
        });
        assert.equal(media?.size, 40);
        assert.equal(media?.sha256, "b".repeat(64));
        assert.equal(media?.originalFileName, "beach.png");
        assert.equal(media?.group, "/photos");
        assert.equal(media?.caption, "Beach");
        assert.equal(media?.accessControl, "public");
        const derivatives = await listDerivatives(getDb(), target.rowId);
        assert.deepEqual(
            derivatives.map((d) => [d.name, d.bucket, d.size]),
            [["thumbnail", "public", 5]],
        );

        // The upload stays, replaced, and no longer counts toward storage.
        const uploadRow = await getMediaRecord({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: upload.mediaId,
        });
        assert.ok(uploadRow?.replacedAt);
        assert.equal(uploadRow?.temp, true);
        assert.equal(uploadRow?.size, 0);
        // Thumbnails don't count toward storage.
        assert.equal(await totalMediaSize({ userId: owner.user.id }), 40);

        // A retried seal answers with the replaced media.
        const again = await claimSeal({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: upload.mediaId,
            token: "retry",
            claimMs: 60_000,
        });
        assert.deepEqual(again, {
            status: "replaced",
            mediaId: target.mediaId,
        });

        // The feed has the media again, with the new hash.
        const { changes: after } = await listMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            after: { seq: -1, mediaId: "" },
            floor: -1,
            limit: 100,
        });
        const upserts = after.filter((c) => c.type === "upsert");
        assert.equal(upserts.length, 1);
        assert.equal(
            upserts[0].type === "upsert" && upserts[0].media.sha256,
            "b".repeat(64),
        );
        assert.ok(after[after.length - 1].seq > before[before.length - 1].seq);
        assert.ok(after.every((c) => c.type !== "delete"));
    });

    test("refuses while the media is processing", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        await upsertDerivative(getDb(), {
            mediaRowId: target.rowId,
            name: "hls",
            status: "processing",
        });
        assert.equal(await isMediaBusy(getDb(), target.rowId), true);
        const upload = await replacement(owner, target.mediaId);
        const result = await commitReplace({
            uploadRowId: upload.rowId,
            token: upload.token,
            content,
            inTransaction: async () => {},
        });
        assert.equal(result.status, "busy");
        const media = await getMediaRecord({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
        });
        assert.equal(media?.size, 100);
    });

    test("a queued job makes the media busy, but a hash job doesn't", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        await enqueue(getDb(), {
            type: "media.hash",
            payload: {},
            mediaId: target.rowId,
            maxAttempts: 1,
        });
        assert.equal(await isMediaBusy(getDb(), target.rowId), false);
        await enqueue(getDb(), {
            type: "media.publish",
            payload: {},
            mediaId: target.rowId,
            maxAttempts: 1,
        });
        assert.equal(await isMediaBusy(getDb(), target.rowId), true);
    });

    test("one replacement at a time holds the media, and commit frees it", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        const first = await replacement(owner, target.mediaId);
        // The second upload can't claim the media while the first holds it.
        assert.equal(
            (
                await claimReplaceTarget({
                    targetRowId: target.rowId,
                    token: "second",
                    claimMs: 60_000,
                })
            ).status,
            "busy",
        );
        const result = await commitReplace({
            uploadRowId: first.rowId,
            token: first.token,
            content,
            inTransaction: async () => {},
        });
        assert.equal(result.status, "committed");
        const [row] = await getDb()
            .select()
            .from(schema.media)
            .where(eq(schema.media.id, target.rowId));
        assert.equal(row.sealClaim, null);
        assert.equal(row.sealingUntil, null);
        assert.equal(row.contentVersion, 1);
        assert.equal(
            (
                await claimReplaceTarget({
                    targetRowId: target.rowId,
                    token: "second",
                    claimMs: 60_000,
                })
            ).status,
            "claimed",
        );
    });

    test("a replacement whose claim on the media was taken over can't commit", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        const stale = await replacement(owner, target.mediaId);
        // Its claim expires, and another replacement takes the media.
        await getDb()
            .update(schema.media)
            .set({ sealingUntil: new Date(Date.now() - 1000) })
            .where(eq(schema.media.id, target.rowId));
        assert.equal(
            (
                await claimReplaceTarget({
                    targetRowId: target.rowId,
                    token: "winner",
                    claimMs: 60_000,
                })
            ).status,
            "claimed",
        );
        const result = await commitReplace({
            uploadRowId: stale.rowId,
            token: stale.token,
            content,
            inTransaction: async () => {},
        });
        assert.equal(result.status, "busy");
        const media = await getMediaRecord({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
        });
        assert.equal(media?.size, 100);
    });

    test("reports a deleted target and a lost claim", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        const upload = await replacement(owner, target.mediaId);
        assert.equal(
            (
                await commitReplace({
                    uploadRowId: upload.rowId,
                    token: "someone-else",
                    content,
                    inTransaction: async () => {},
                })
            ).status,
            "lost",
        );
        await deleteMediaRecord(owner.user.id, target.mediaId);
        assert.equal(
            (
                await commitReplace({
                    uploadRowId: upload.rowId,
                    token: upload.token,
                    content,
                    inTransaction: async () => {},
                })
            ).status,
            "target_gone",
        );
    });
});

describe("updateMediaDetails", () => {
    test("moves, renames and re-captions; the feed sees the move", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, {
            name: "a.png",
            group: "/old",
            caption: "Old",
        });
        const result = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
            update: {
                group: "/new",
                originalFileName: "b.png",
                caption: null,
            },
        });
        assert.equal(result.status, "updated");
        if (result.status !== "updated") return;
        assert.equal(result.after.group, "/new");
        assert.equal(result.after.originalFileName, "b.png");
        assert.equal(result.after.caption, undefined);
        assert.deepEqual(changedFields(result.before, result.after), [
            "path",
            "caption",
        ]);
        const { changes } = await listMediaChanges({
            userId: owner.user.id,
            appId: owner.app.id,
            after: { seq: -1, mediaId: "" },
            floor: -1,
            limit: 100,
        });
        const deleted = changes.find((c) => c.type === "delete");
        assert.equal(deleted?.type === "delete" && deleted.group, "/old");
    });

    test("keeps unique paths unique", async () => {
        const owner = await createOwner();
        await sealed(owner, {
            name: "taken.png",
            group: "/a",
            uniquePath: true,
        });
        const moving = await sealed(owner, {
            name: "free.png",
            group: "/a",
            uniquePath: true,
        });
        const result = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: moving.mediaId,
            update: { originalFileName: "TAKEN.png" },
        });
        assert.equal(result.status, "path_taken");
    });

    test("a media moved into a folder group gets a unique path", async () => {
        const owner = await createOwner();
        await sealed(owner, {
            name: "taken.png",
            group: "/a",
            uniquePath: true,
        });
        const labelled = await sealed(owner, {
            name: "taken.png",
            group: "labels",
        });
        const refused = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: labelled.mediaId,
            update: { group: "/a", uniquePath: true },
        });
        assert.equal(refused.status, "path_taken");

        const moved = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: labelled.mediaId,
            update: { group: "/b", uniquePath: true },
        });
        assert.equal(moved.status, "updated");
        assert.equal(
            moved.status === "updated" && moved.after.uniquePath,
            true,
        );
    });

    test("a missing or unsealed media is missing", async () => {
        const owner = await createOwner();
        const result = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: "nope",
            update: { caption: "x" },
        });
        assert.equal(result.status, "missing");
    });
});

describe("versions (issue #309)", () => {
    async function versionOf(rowId: string): Promise<number> {
        const [row] = await getDb()
            .select({ version: schema.media.version })
            .from(schema.media)
            .where(eq(schema.media.id, rowId));
        return row.version;
    }

    test("an update that changes something goes up one; ifVersion guards it", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, { caption: "A" });
        const ids = {
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
        };
        assert.equal(await versionOf(target.rowId), 1);
        // No change, no new version.
        await updateMediaDetails({ ...ids, update: { caption: "A" } });
        assert.equal(await versionOf(target.rowId), 1);
        const first = await updateMediaDetails({
            ...ids,
            update: { caption: "B" },
            ifVersion: 1,
        });
        assert.equal(first.status, "updated");
        assert.equal(first.status === "updated" && first.after.version, 2);
        const stale = await updateMediaDetails({
            ...ids,
            update: { caption: "C" },
            ifVersion: 1,
        });
        assert.deepEqual(stale, { status: "stale", version: 2 });
        const any = await updateMediaDetails({
            ...ids,
            update: { caption: "C" },
            ifVersion: "*",
        });
        assert.equal(any.status, "updated");
        assert.equal(await versionOf(target.rowId), 3);
        const gone = await updateMediaDetails({
            ...ids,
            mediaId: "nope",
            update: { caption: "C" },
            ifVersion: 1,
        });
        assert.deepEqual(gone, { status: "stale", version: null });
    });

    test("an update waits for a replacement that holds the media", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        await replacement(owner, target.mediaId);
        const result = await updateMediaDetails({
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
            update: { caption: "x" },
        });
        assert.equal(result.status, "busy");
    });

    test("a replacement claims only the version it names, and commit goes up one", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        assert.deepEqual(
            await claimReplaceTarget({
                targetRowId: target.rowId,
                token: "t",
                claimMs: 60_000,
                ifVersion: 2,
            }),
            { status: "stale", version: 1 },
        );
        const upload = await replacement(owner, target.mediaId, 40, 1);
        const result = await commitReplace({
            uploadRowId: upload.rowId,
            token: upload.token,
            content,
            inTransaction: async (_tx, _rowId, locked) => {
                assert.equal(locked.version, 1);
            },
        });
        assert.equal(result.status, "committed");
        assert.equal(await versionOf(target.rowId), 2);
    });

    test("commit refuses a version that changed under the claim", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        const upload = await replacement(owner, target.mediaId, 40, 1);
        await getDb()
            .update(schema.media)
            .set({ version: 5 })
            .where(eq(schema.media.id, target.rowId));
        const result = await commitReplace({
            uploadRowId: upload.rowId,
            token: upload.token,
            content,
            inTransaction: async () => {},
        });
        assert.deepEqual(result, { status: "stale", version: 5 });
    });

    test("a replacement with the same content still moves the media in the feed", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        const feed = async () =>
            (
                await listMediaChanges({
                    userId: owner.user.id,
                    appId: owner.app.id,
                    after: { seq: -1, mediaId: "" },
                    floor: -1,
                    limit: 100,
                })
            ).changes.filter((c) => c.type === "upsert");
        const [before] = await feed();
        const upload = await replacement(owner, target.mediaId, 100, 1);
        const result = await commitReplace({
            uploadRowId: upload.rowId,
            token: upload.token,
            // The same bytes and details the media already has.
            content: { ...content, size: 100, sha256: "a".repeat(64) },
            inTransaction: async () => {},
        });
        assert.equal(result.status, "committed");
        const [after] = await feed();
        assert.ok(after.seq > before.seq, "a new place in the feed");
        assert.equal(after.type === "upsert" && after.media.version, 2);
    });

    test("a conditional delete keeps the row when its claim was lost", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        assert.deepEqual(
            await claimReplaceTarget({
                targetRowId: target.rowId,
                token: "delete",
                claimMs: 60_000,
                ifVersion: 1,
            }),
            { status: "claimed" },
        );
        // The claim ran out and a replacement took the media.
        await getDb()
            .update(schema.media)
            .set({ sealClaim: "replacement" })
            .where(eq(schema.media.id, target.rowId));
        assert.equal(
            await deleteClaimedMediaRecord({
                mediaRowId: target.rowId,
                token: "delete",
            }),
            false,
        );
        assert.equal(await versionOf(target.rowId), 1);
        await getDb()
            .update(schema.media)
            .set({ sealClaim: "delete" })
            .where(eq(schema.media.id, target.rowId));
        assert.equal(
            await deleteClaimedMediaRecord({
                mediaRowId: target.rowId,
                token: "delete",
            }),
            true,
        );
    });

    test("a claim on a deleted media is stale with no version", async () => {
        const owner = await createOwner();
        const target = await sealed(owner);
        await deleteMediaRecord(owner.user.id, target.mediaId);
        assert.deepEqual(
            await claimReplaceTarget({
                targetRowId: target.rowId,
                token: "t",
                claimMs: 60_000,
                ifVersion: 1,
            }),
            { status: "stale", version: null },
        );
    });

    test("the media at a path comes with its version and SHA-256", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, {
            name: "Here.png",
            group: "/v",
            uniquePath: true,
        });
        assert.deepEqual(
            await findSealedMediaAtPath({
                appId: owner.app.id,
                folder: "/V",
                fileName: "here.png",
            }),
            { mediaId: target.mediaId, version: 1, sha256: "a".repeat(64) },
        );
    });

    test("If-Match takes a version ETag, a bare version or *", () => {
        assert.equal(parseIfMatch(undefined), undefined);
        assert.equal(parseIfMatch(""), undefined);
        assert.equal(parseIfMatch("*"), "*");
        assert.equal(parseIfMatch('"3"'), 3);
        assert.equal(parseIfMatch(" 12 "), 12);
        for (const bad of [
            'W/"3"',
            '"3',
            '"1", "2"',
            "0",
            "abc",
            "1234567890",
        ]) {
            assert.throws(() => parseIfMatch(bad), InvalidIfMatchError, bad);
        }
    });
});

describe("planUpdate", () => {
    const media = {
        group: "/photos",
        originalFileName: "beach.jpg",
        uniquePath: true,
    };

    test("normalizes a unique path and keeps the other half", () => {
        assert.deepEqual(planUpdate(media, { group: "photos/2027/" }), {
            group: "/photos/2027",
            originalFileName: "beach.jpg",
        });
        assert.deepEqual(planUpdate(media, { group: null }), {
            group: "/",
            originalFileName: "beach.jpg",
        });
    });

    test("refuses a name with another extension", () => {
        assert.throws(
            () => planUpdate(media, { name: "beach.png" }),
            InvalidPathError,
        );
        assert.throws(
            () => planUpdate(media, { name: "a/b.jpg" }),
            InvalidPathError,
        );
    });

    test("takes a label group as given and clears empty values", () => {
        assert.deepEqual(
            planUpdate(
                { ...media, uniquePath: false },
                { group: "", caption: "", name: "BEACH.JPG" },
            ),
            { group: null, caption: null, originalFileName: "BEACH.JPG" },
        );
    });

    test("gives a unique path to a media moved or renamed in a folder group", () => {
        const labelled = {
            group: "avatars",
            originalFileName: "me.jpg",
            uniquePath: false,
        };
        assert.deepEqual(planUpdate(labelled, { group: "/people/" }), {
            group: "/people",
            originalFileName: "me.jpg",
            uniquePath: true,
        });
        assert.deepEqual(
            planUpdate({ ...labelled, group: "/people" }, { name: "you.jpg" }),
            { group: "/people", originalFileName: "you.jpg", uniquePath: true },
        );
        assert.throws(
            () => planUpdate(labelled, { group: "/bad?" }),
            InvalidPathError,
        );
        // A caption alone, or a move to another label, changes no path.
        assert.deepEqual(planUpdate(labelled, { caption: "Me" }), {
            caption: "Me",
        });
        assert.deepEqual(planUpdate(labelled, { group: "team" }), {
            group: "team",
        });
    });
});

describe("replacement checks", () => {
    test("compares extensions ignoring case", () => {
        assert.equal(extensionOf("a.JPG"), "jpg");
        assert.equal(extensionOf("README"), "");
    });

    test("needs the same extension and a sealed media", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, { name: "x.png" });
        const base = {
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
        };
        const found = await resolveReplacement({
            ...base,
            originalFileName: "other.PNG",
        });
        assert.equal(found.mediaId, target.mediaId);
        await assert.rejects(
            resolveReplacement({ ...base, originalFileName: "x.jpg" }),
            (err: any) =>
                err instanceof ReplaceRejectedError && err.status === 400,
        );
        await assert.rejects(
            resolveReplacement({
                ...base,
                mediaId: "missing",
                originalFileName: "x.png",
            }),
            ReplaceTargetGoneError,
        );
    });

    test("a signature replaces only the media it was minted for", async () => {
        const owner = await createOwner();
        const target = await sealed(owner, { name: "x.png" });
        const base = {
            userId: owner.user.id,
            appId: owner.app.id,
            mediaId: target.mediaId,
            originalFileName: "x.png",
        };
        await assert.rejects(
            resolveReplacement({ ...base, signature: {} }),
            (err: any) =>
                err instanceof ReplaceRejectedError && err.status === 403,
        );
        await resolveReplacement({
            ...base,
            signature: { replacesMediaId: target.mediaId },
        });
        assert.throws(
            () => checkSignatureUse({ replacesMediaId: "m1" }, undefined),
            ReplaceRejectedError,
        );
        assert.throws(
            () => checkSignatureUse({ replacesMediaId: "m1" }, "m2"),
            ReplaceRejectedError,
        );
        checkSignatureUse({ replacesMediaId: "m1" }, "m1");
        checkSignatureUse({}, undefined);
        checkSignatureUse(undefined, "m2");
    });
});

test("CDN invalidation covers both buckets under the endpoint's path", () => {
    assert.deepEqual(mediaInvalidationPaths("abc", "https://cdn.example.com"), [
        "/p/abc/*",
        "/i/abc/*",
    ]);
    assert.deepEqual(
        mediaInvalidationPaths("abc", "https://cdn.example.com/files/"),
        ["/files/p/abc/*", "/files/i/abc/*"],
    );
});
