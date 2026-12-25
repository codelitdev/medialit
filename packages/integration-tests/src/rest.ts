/**
 * Run against a live API (use an API key with no concurrent media writes):
 * MEDIALIT_APIKEY=... MEDIALIT_SERVER=localhost:8000 \
 *   bun --filter @medialit/integration-tests test:rest
 *
 * Only this run's media is deleted. The API counts sealed media in list/count/
 * storage totals, so upload accounting is checked when each upload is sealed.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
    checkProcessing,
    checkWebhooks,
    fetchWithRateLimit,
    generatePng,
    integer,
    isWebp,
    type JsonObject,
    sha256,
    object,
    serverOptions,
    text,
    type WebhookClient,
    WebhookRefused,
} from "./utils";

type Access = "public" | "private";
interface UploadedMedia {
    mediaId: string;
    filename: string;
    caption: string;
    access: Access;
}
interface Stats {
    storage: number;
    maxStorage: number;
}

export async function runIntegrationTests(
    options: {
        apiKey?: string;
        server?: string;
        /** A read-only key for the same app. When set, the suite checks it
         * can read but not change anything. */
        readOnlyApiKey?: string;
        log?: (message: string) => void;
    } = {},
): Promise<void> {
    const { apiKey, base } = serverOptions(options);
    const readOnlyApiKey =
        options.readOnlyApiKey ?? process.env.MEDIALIT_READONLY_APIKEY;
    const log = options.log ?? console.log;
    const group = `__integration_${randomUUID()}`;
    const png = generatePng(64, 36);
    const pending = new Set<string>();
    const uploads: UploadedMedia[] = [];
    let baseline: Stats | undefined;
    let baselineCount: number | undefined;
    let uploadsAttempted = false;
    let failure: unknown;
    const cleanupErrors: unknown[] = [];

    function url(path: string): URL {
        return new URL(path.replace(/^\//, ""), base);
    }

    async function request(
        target: URL,
        init: RequestInit,
        status = 200,
    ): Promise<Response> {
        const response = await fetchWithRateLimit(
            target,
            () => ({
                ...init,
                redirect: "error",
                signal: AbortSignal.timeout(30_000),
            }),
            log,
        );
        if (response.status !== status) {
            let detail = (await response.text())
                .split(apiKey!)
                .join("[redacted]");
            if (readOnlyApiKey) {
                detail = detail.split(readOnlyApiKey).join("[redacted]");
            }
            throw new Error(
                `${init.method ?? "GET"} ${target.pathname}: expected HTTP ${status}, got ${response.status}: ${detail.slice(0, 1000)}`,
            );
        }
        return response;
    }

    async function api(
        path: string,
        body?: JsonObject,
        method = "POST",
    ): Promise<unknown> {
        const response = await request(url(path), {
            method,
            headers: {
                "x-medialit-apikey": apiKey!,
                "content-type": "application/json",
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return response.json();
    }

    async function list(filters: JsonObject = {}): Promise<JsonObject[]> {
        const result = await api("media/get", {
            page: 1,
            limit: 100,
            ...filters,
        });
        assert(Array.isArray(result), "List media must return an array");
        return result.map((item) => object(item));
    }

    async function stats(): Promise<Stats> {
        const result = object(await api("media/get/size"));
        return {
            storage: integer(result.storage, "storage"),
            maxStorage: integer(result.maxStorage, "maxStorage"),
        };
    }

    async function count(): Promise<number> {
        return integer(object(await api("media/get/count")).count, "count");
    }

    async function checkTotals(bytes: number, files: number): Promise<void> {
        assert(baseline && baselineCount !== undefined);
        const current = await stats();
        assert.equal(
            current.maxStorage,
            baseline.maxStorage,
            "Storage quota changed during the run",
        );
        assert.equal(
            current.storage,
            baseline.storage + bytes,
            "Occupied storage delta is incorrect (check for concurrent writes)",
        );
        assert.equal(
            current.maxStorage - current.storage,
            baseline.maxStorage - baseline.storage - bytes,
            "Available storage delta is incorrect",
        );
        assert.equal(
            await count(),
            baselineCount + files,
            "Media count delta is incorrect",
        );
    }

    function track(value: unknown): JsonObject {
        const media = object(value);
        const id = text(media.mediaId, "mediaId");
        assert(!pending.has(id), "Upload returned a duplicate mediaId");
        pending.add(id); // Track before metadata assertions so failures still clean up.
        return media;
    }

    function checkMedia(media: JsonObject, expected: UploadedMedia): void {
        assert.equal(media.mediaId, expected.mediaId);
        assert.equal(media.originalFileName, expected.filename);
        assert.equal(media.size, png.length);
        assert.equal(media.access, expected.access);
        assert.equal(media.group, group);
        assert.equal(media.caption, expected.caption);
        assert(
            ["image/png", "image/webp"].includes(
                text(media.mimeType, "mimeType"),
            ),
            "Unexpected image MIME type",
        );
        const file = new URL(text(media.file, "file URL"));
        assert(["http:", "https:"].includes(file.protocol));
        if (media.mimeType === "image/png") {
            // Hashed as it streamed in, form-data and tus alike.
            assert.equal(media.sha256, sha256(png), "sha256 of the upload");
        }
    }

    async function download(media: JsonObject): Promise<void> {
        // Storage URLs need no API credentials, including signed private URLs.
        const response = await fetch(text(media.file, "file URL"), {
            signal: AbortSignal.timeout(30_000),
        });
        assert.equal(response.status, 200, "File download failed");
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(
            media.sha256,
            sha256(bytes),
            "sha256 differs from the downloaded bytes",
        );
        if (media.mimeType === "image/png") {
            assert.deepEqual(
                bytes,
                png,
                "Downloaded PNG differs from the uploaded bytes",
            );
        } else {
            // Respect existing account WebP conversion settings without changing them.
            assert(isWebp(bytes), "Downloaded file is not WebP");
        }
    }

    async function signature(): Promise<string> {
        return text(
            object(await api("media/signature/create", { group })).signature,
            "signature",
        );
    }

    async function upload(
        tus: boolean,
        signed: boolean,
        access: Access,
    ): Promise<void> {
        const label = `${tus ? "tus" : "multipart"}-${signed ? "signature" : "apikey"}`;
        const filename = `${label}.png`;
        const caption = `${group}:${label}`;
        const headers: Record<string, string> = signed
            ? { "x-medialit-signature": await signature() }
            : { "x-medialit-apikey": apiKey! };
        uploadsAttempted = true;
        let media: JsonObject;
        if (tus) {
            const metadata = {
                fileName: filename,
                mimeType: "image/png",
                access,
                caption,
                group,
            };
            const tusHeaders = { ...headers, "Tus-Resumable": "1.0.0" };
            const created = await request(
                url("media/create/resumable"),
                {
                    method: "POST",
                    headers: {
                        ...tusHeaders,
                        "Upload-Length": String(png.length),
                        "Upload-Metadata": Object.entries(metadata)
                            .map(
                                ([key, value]) =>
                                    `${key} ${Buffer.from(value).toString("base64")}`,
                            )
                            .join(","),
                    },
                },
                201,
            );
            const location = new URL(
                text(created.headers.get("location"), "tus Location"),
                url("media/create/resumable"),
            );
            assert.equal(
                location.origin,
                base.origin,
                "tus Location points to a different origin",
            );
            const split = Math.floor(png.length / 2);
            // A partial PATCH followed by HEAD and a resumed PATCH tests resumability.
            await request(
                location,
                {
                    method: "PATCH",
                    headers: {
                        ...tusHeaders,
                        "content-type": "application/offset+octet-stream",
                        "Upload-Offset": "0",
                    },
                    body: Uint8Array.from(png.subarray(0, split)),
                },
                204,
            );
            const head = await request(location, {
                method: "HEAD",
                headers: tusHeaders,
            });
            assert.equal(head.headers.get("upload-offset"), String(split));
            assert.equal(head.headers.get("upload-length"), String(png.length));
            const completed = await request(
                location,
                {
                    method: "PATCH",
                    headers: {
                        ...tusHeaders,
                        "content-type": "application/offset+octet-stream",
                        "Upload-Offset": String(split),
                    },
                    body: Uint8Array.from(png.subarray(split)),
                },
                204,
            );
            media = track(
                JSON.parse(
                    text(completed.headers.get("media"), "tus media header"),
                ),
            );
            assert.equal(
                completed.headers.get("upload-offset"),
                String(png.length),
            );
        } else {
            const form = new FormData();
            form.set(
                "file",
                new Blob([Uint8Array.from(png)], { type: "image/png" }),
                filename,
            );
            form.set("access", access);
            form.set("caption", caption);
            // Signed uploads obtain the run group from their signature.
            if (!signed) form.set("group", group);
            media = track(
                await (
                    await request(url("media/create"), {
                        method: "POST",
                        headers,
                        body: form,
                    })
                ).json(),
            );
        }
        const expected = {
            mediaId: text(media.mediaId, "mediaId"),
            filename,
            caption,
            access,
        };
        uploads.push(expected);
        checkMedia(media, expected);
        await checkProcessing(media, "temp");
        const retrieved = object(
            await api(`media/get/${encodeURIComponent(expected.mediaId)}`),
        );
        checkMedia(retrieved, expected);
        await checkProcessing(retrieved, "temp");
        await download(retrieved);
        // Drafts take up storage but are not counted as media.
        await checkTotals(png.length * uploads.length, 0);
        log(`PASS upload and get ${label} (${access})`);
    }

    /** A form-data upload with uniquePath into `folder`, expecting
     * `status`. */
    async function formUploadAt(
        folder: string | null,
        fileName: string,
        status: number,
        unique = true,
    ): Promise<JsonObject> {
        const form = new FormData();
        if (folder !== null) form.set("group", folder);
        if (unique) form.set("uniquePath", "true");
        form.set(
            "file",
            new Blob([Uint8Array.from(png)], { type: "image/png" }),
            fileName,
        );
        const response = await request(
            url("media/create"),
            {
                method: "POST",
                headers: { "x-medialit-apikey": apiKey! },
                body: form,
            },
            status,
        );
        const body = object(await response.json());
        return status === 200 ? track(body) : body;
    }

    /** Starts a tus upload with uniquePath into `folder`, expecting
     * `status` from create. */
    async function tusCreateAt(
        folder: string | null,
        fileName: string,
        status: number,
        unique = true,
    ): Promise<string> {
        const metadata: Record<string, string> = {
            fileName,
            mimeType: "image/png",
        };
        if (unique) metadata.uniquePath = "true";
        if (folder !== null) metadata.group = folder;
        const response = await request(
            url("media/create/resumable"),
            {
                method: "POST",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "Tus-Resumable": "1.0.0",
                    "Upload-Length": String(png.length),
                    "Upload-Metadata": Object.entries(metadata)
                        .map(
                            ([key, value]) =>
                                `${key} ${Buffer.from(value).toString("base64")}`,
                        )
                        .join(","),
                },
            },
            status,
        );
        return response.status === 201
            ? text(response.headers.get("location"), "tus Location")
            : await response.text();
    }

    /** Uploads the whole PNG to a tus upload and returns its media. */
    async function tusFinish(location: string): Promise<JsonObject> {
        const response = await request(
            new URL(location, url("media/create/resumable")),
            {
                method: "PATCH",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "Tus-Resumable": "1.0.0",
                    "content-type": "application/offset+octet-stream",
                    "Upload-Offset": "0",
                },
                body: Uint8Array.from(png),
            },
            204,
        );
        return track(JSON.parse(text(response.headers.get("media"), "media")));
    }

    /** Deletes a file of this run for good: a delete moves sealed files
     * to the trash (issue #320), so it is deleted from there too. */
    async function deleteRunMedia(mediaId: string): Promise<void> {
        await api(
            `media/delete/${encodeURIComponent(mediaId)}`,
            undefined,
            "DELETE",
        );
        await purgeFromTrash(mediaId);
        pending.delete(mediaId);
    }

    /** Deletes a file in the trash for good. 404: it isn't there, as for an
     * upload never sealed. */
    async function purgeFromTrash(mediaId: string): Promise<void> {
        const response = await fetchWithRateLimit(
            url(`media/trash/delete/${encodeURIComponent(mediaId)}`),
            () => ({
                method: "DELETE",
                headers: { "x-medialit-apikey": apiKey! },
                redirect: "error",
                signal: AbortSignal.timeout(30_000),
            }),
            log,
        );
        assert(
            response.status === 200 || response.status === 404,
            `delete from trash: HTTP ${response.status}`,
        );
    }

    async function sealRunMedia(media: JsonObject): Promise<JsonObject> {
        return object(
            await api(
                `media/seal/${encodeURIComponent(text(media.mediaId, "mediaId"))}`,
            ),
        );
    }

    /** Files a browser would run as a page are stored as downloads, however
     * they were uploaded; the bytes and the type stay as sent. */
    async function checkActiveFiles(): Promise<void> {
        const body = Buffer.from("<script>document.title = 'ran'</script>");
        const headers = { "x-medialit-apikey": apiKey! };

        async function formUpload(
            type: string,
            access: Access,
        ): Promise<JsonObject> {
            const form = new FormData();
            form.set(
                "file",
                new Blob([Uint8Array.from(body)], { type }),
                "page.html",
            );
            form.set("access", access);
            form.set("group", group);
            const response = await request(url("media/create"), {
                method: "POST",
                headers,
                body: form,
            });
            return track(await response.json());
        }

        async function tusUpload(
            type: string,
            access: Access,
        ): Promise<JsonObject> {
            const metadata = {
                fileName: "page.html",
                mimeType: type,
                access,
                group,
            };
            const tusHeaders = { ...headers, "Tus-Resumable": "1.0.0" };
            const created = await request(
                url("media/create/resumable"),
                {
                    method: "POST",
                    headers: {
                        ...tusHeaders,
                        "Upload-Length": String(body.length),
                        "Upload-Metadata": Object.entries(metadata)
                            .map(
                                ([key, value]) =>
                                    `${key} ${Buffer.from(value).toString("base64")}`,
                            )
                            .join(","),
                    },
                },
                201,
            );
            const completed = await request(
                new URL(
                    text(created.headers.get("location"), "tus Location"),
                    url("media/create/resumable"),
                ),
                {
                    method: "PATCH",
                    headers: {
                        ...tusHeaders,
                        "content-type": "application/offset+octet-stream",
                        "Upload-Offset": "0",
                    },
                    body: Uint8Array.from(body),
                },
                204,
            );
            return track(
                JSON.parse(
                    text(completed.headers.get("media"), "tus media header"),
                ),
            );
        }

        async function checkFile(
            media: JsonObject,
            type: string,
            disposition: string | null,
        ): Promise<void> {
            const file = await fetch(text(media.file, "file URL"), {
                signal: AbortSignal.timeout(30_000),
            });
            assert.equal(file.status, 200, "File download failed");
            assert.equal(file.headers.get("content-type"), type);
            assert.equal(file.headers.get("content-disposition"), disposition);
            assert.deepEqual(Buffer.from(await file.arrayBuffer()), body);
        }

        for (const send of [formUpload, tusUpload]) {
            for (const access of ["public", "private"] as const) {
                for (const [type, disposition] of [
                    ["text/html", "attachment"],
                    ["text/plain", null],
                ] as const) {
                    const draft = await send(type, access);
                    await checkFile(draft, type, disposition);
                    const id = text(draft.mediaId, "mediaId");
                    const sealed = await sealRunMedia(draft);
                    await checkFile(sealed, type, disposition);
                    await deleteRunMedia(id);
                }
            }
        }
        log("PASS active files: an uploaded page is a download, text is not");
    }

    /** Unique paths (issue #306): with uniquePath, group is a folder and
     * group + file name is unique per app among sealed media, ignoring
     * case. The folder filter lists a folder and the ones below it. */
    async function checkPaths(): Promise<void> {
        const folder = `/${group}/Trips/2026`;
        const storageBefore = (await stats()).storage;

        // The group is normalized into a folder and keeps its case.
        const first = await formUploadAt(
            `${group}//Trips/2026/`,
            "Beach.png",
            200,
        );
        assert.equal(first.group, folder);
        assert.equal(first.originalFileName, "Beach.png");
        assert.equal(first.uniquePath, true);
        const sealed = await sealRunMedia(first);
        assert.equal(sealed.uniquePath, true);
        assert.equal(sealed.group, folder);

        // The same path in another case is taken: tus is refused at create,
        // form-data once the file is in, and neither keeps anything.
        const lower = folder.toLowerCase();
        assert.match(
            await tusCreateAt(lower, "BEACH.png", 409),
            /already exists at path/,
        );
        const refused = await formUploadAt(lower, "BEACH.png", 409);
        assert.match(text(refused.error, "error"), /already exists at path/);
        assert.equal((await stats()).storage, storageBefore + png.length);
        log("PASS path: kept on upload, and a taken path is refused (409)");

        // A folder group keeps a unique path without the flag, so the same
        // name is refused there too.
        const unflagged = await formUploadAt(lower, "BEACH.png", 409, false);
        assert.match(text(unflagged.error, "error"), /already exists at path/);
        assert.match(
            await tusCreateAt(lower, "BEACH.png", 409, false),
            /already exists at path/,
        );
        const implied = await formUploadAt(folder, "Implied.png", 200, false);
        assert.equal(implied.uniquePath, true);
        await deleteRunMedia(text(implied.mediaId, "mediaId"));
        log("PASS path: a folder group keeps unique paths without uniquePath");

        // A free-text group, with no leading slash, is a label: files in it
        // may share a name, as before.
        const label = `${group}-label`;
        const labelled = await formUploadAt(label, "Beach.png", 200, false);
        assert.equal(labelled.uniquePath, false);
        await sealRunMedia(labelled);
        const sameName = await formUploadAt(label, "Beach.png", 200, false);
        assert.equal(sameName.uniquePath, false);
        await sealRunMedia(sameName);
        await deleteRunMedia(text(labelled.mediaId, "mediaId"));
        await deleteRunMedia(text(sameName.mediaId, "mediaId"));
        log("PASS path: files in a free-text group may share a name");

        // A file uploaded with no group is at the root: it holds its name
        // there against unique-path uploads with no group or group "/", and
        // is listed in folder "/".
        const rootName = `${group}-Root.png`;
        const rootLegacy = await formUploadAt(null, rootName, 200, false);
        assert.equal(rootLegacy.uniquePath, false);
        await sealRunMedia(rootLegacy);
        assert.match(
            await tusCreateAt(null, rootName.toLowerCase(), 409),
            /already exists at path "\//,
        );
        const rootRefused = await formUploadAt(
            "/",
            rootName.toUpperCase(),
            409,
        );
        assert.match(
            text(rootRefused.error, "error"),
            /already exists at path/,
        );
        assert(
            (await list({ folder: "/" })).some(
                (media) => media.mediaId === rootLegacy.mediaId,
            ),
            "Media with no group must be listed in folder /",
        );
        await deleteRunMedia(text(rootLegacy.mediaId, "mediaId"));
        const rootUnique = await formUploadAt(null, rootName, 200);
        assert.equal(rootUnique.group, "/");
        await sealRunMedia(rootUnique);
        await deleteRunMedia(text(rootUnique.mediaId, "mediaId"));
        log("PASS path: media with no group holds its name at the root");

        // A bad folder or name is refused before anything is kept.
        await formUploadAt(`${group}/../escape`, "a.png", 400);
        await tusCreateAt(folder, "trailing.png.", 400);
        await tusCreateAt(`${group}/bad:name`, "a.png", 400);
        assert.equal((await stats()).storage, storageBefore + png.length);
        log("PASS path: invalid folders and names are refused (400)");

        // Two drafts may share a path; the second seal is refused (409)
        // and its media stays temporary.
        const tusDraft = await tusFinish(
            await tusCreateAt(folder, "Race.png", 201),
        );
        assert.equal(tusDraft.uniquePath, true);
        const formDraft = await formUploadAt(folder, "race.PNG", 200);
        await sealRunMedia(tusDraft);
        const conflict = await request(
            url(
                `media/seal/${encodeURIComponent(text(formDraft.mediaId, "mediaId"))}`,
            ),
            { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
            409,
        );
        assert.match(
            text(object(await conflict.json()).error, "error"),
            /already exists at path/,
        );
        const stillDraft = object(
            await api(
                `media/get/${encodeURIComponent(text(formDraft.mediaId, "mediaId"))}`,
            ),
        );
        await checkProcessing(stillDraft, "temp");
        log(
            "PASS path: the second seal at a path is refused and stays temporary",
        );

        // The folder filter ignores case, includes folders below and stops
        // at folder boundaries.
        const nested = await formUploadAt(`${folder}/Sub`, "deep.png", 200);
        await sealRunMedia(nested);
        const sibling = await formUploadAt(`${folder}-old`, "x.png", 200);
        await sealRunMedia(sibling);
        const listed = (await list({ folder: folder.toUpperCase() }))
            .map((media) => media.mediaId)
            .sort();
        assert.deepEqual(
            listed,
            [first.mediaId, tusDraft.mediaId, nested.mediaId]
                .map(String)
                .sort(),
        );
        assert.deepEqual(await list({ folder: `/${group}/Nothing` }), []);
        log("PASS path: list by folder, ignoring case");

        // Browsing: the folders inside a folder, by name with their files
        // counted (folders below included), and only the files directly in
        // a folder with subfolders false.
        const browsed = object(
            await api("media/folders", { folder: `/${group}/trips` }),
        );
        assert.equal(browsed.folder, `/${group}/trips`);
        assert.deepEqual(browsed.folders, [
            { name: "2026", path: folder, files: 3, size: png.length * 3 },
            {
                name: "2026-old",
                path: `${folder}-old`,
                files: 1,
                size: png.length,
            },
        ]);
        assert.deepEqual(
            object(await api("media/folders", { folder: `/${group}/Nothing` }))
                .folders,
            [],
        );
        const directly = (await list({ folder, subfolders: false }))
            .map((media) => media.mediaId)
            .sort();
        assert.deepEqual(
            directly,
            [first.mediaId, tusDraft.mediaId].map(String).sort(),
        );
        log("PASS path: browse folders and the files directly in one");

        // Deleting frees the path.
        await deleteRunMedia(text(first.mediaId, "mediaId"));
        const again = await formUploadAt(folder, "beach.png", 200);
        await sealRunMedia(again);
        for (const media of [again, tusDraft, formDraft, nested, sibling]) {
            await deleteRunMedia(text(media.mediaId, "mediaId"));
        }
        assert.equal((await stats()).storage, storageBefore);
        log("PASS path: deleting frees the path");
    }

    /** One call to the changes feed (issue #307). */
    async function changes(body: JsonObject): Promise<{
        changes: JsonObject[];
        cursor: string;
        hasMore: boolean;
    }> {
        const page = object(await api("media/changes", body));
        assert(Array.isArray(page.changes), "changes must be an array");
        assert.equal(typeof page.hasMore, "boolean");
        return {
            changes: page.changes.map((change) => object(change)),
            cursor: text(page.cursor, "cursor"),
            hasMore: page.hasMore as boolean,
        };
    }

    /** Every change after `cursor` in `folder`, `limit` at a time. */
    async function drainChanges(
        folder: string,
        cursor?: string,
        limit = 100,
    ): Promise<{ changes: JsonObject[]; cursor: string; pages: number }> {
        const found: JsonObject[] = [];
        let pages = 0;
        for (;;) {
            const page = await changes({
                folder,
                limit,
                ...(cursor ? { cursor } : {}),
            });
            pages += 1;
            found.push(...page.changes);
            cursor = page.cursor;
            if (!page.hasMore) return { changes: found, cursor, pages };
        }
    }

    function describeChange(change: JsonObject): string {
        if (change.type === "delete") {
            return `delete ${text(change.originalFileName, "originalFileName")}`;
        }
        const media = object(change.media);
        return `upsert ${text(media.originalFileName, "originalFileName")}`;
    }

    /** The changes feed (issue #307): sealed media and deletes in the
     * order they happened, after a stored cursor. */
    async function checkChanges(): Promise<void> {
        const folder = `/${group}/Sync`;
        const start = await drainChanges(folder);
        assert.deepEqual(start.changes, []);

        // Temp uploads stay out of the feed until sealed.
        const one = await formUploadAt(folder, "One.png", 200);
        assert.deepEqual(
            (await drainChanges(folder, start.cursor)).changes,
            [],
        );
        const oneSealed = await sealRunMedia(one);
        const afterSeal = await drainChanges(folder, start.cursor);
        assert.deepEqual(afterSeal.changes.map(describeChange), [
            "upsert One.png",
        ]);
        const sealed = object(afterSeal.changes[0]!.media);
        assert.equal(sealed.mediaId, one.mediaId);
        assert.equal(sealed.group, folder);
        // As seal left it, WebP or not.
        assert.equal(sealed.size, oneSealed.size);
        assert.equal(sealed.sha256, oneSealed.sha256);
        assert.equal(typeof sealed.sha256, "string");
        assert.ok(
            !Number.isNaN(Date.parse(text(sealed.updatedAt, "updatedAt"))),
        );
        log("PASS changes: a sealed upload appears; temp uploads don't");

        // A tus upload, then a delete, each after the last cursor.
        const two = await tusFinish(await tusCreateAt(folder, "Two.png", 201));
        await sealRunMedia(two);
        await deleteRunMedia(text(one.mediaId, "mediaId"));
        const next = await drainChanges(folder, afterSeal.cursor);
        assert.deepEqual(next.changes.map(describeChange), [
            "upsert Two.png",
            "delete One.png",
        ]);
        const deleted = next.changes[1]!;
        assert.equal(deleted.mediaId, one.mediaId);
        assert.equal(deleted.group, folder);
        assert.ok(
            !Number.isNaN(Date.parse(text(deleted.deletedAt, "deletedAt"))),
        );
        log("PASS changes: tus uploads and deletes follow, in order");

        // One change per page gives the same changes, each once.
        const paged = await drainChanges(folder, start.cursor, 1);
        assert.deepEqual(paged.changes.map(describeChange), [
            "upsert Two.png",
            "delete One.png",
        ]);
        assert.equal(paged.pages, 2);
        assert.deepEqual((await drainChanges(folder, next.cursor)).changes, []);
        log("PASS changes: paging returns each change once");

        await request(
            url("media/changes"),
            {
                method: "POST",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "content-type": "application/json",
                },
                body: JSON.stringify({ cursor: "not-a-cursor" }),
            },
            400,
        );
        await deleteRunMedia(text(two.mediaId, "mediaId"));
        assert.deepEqual(
            (await drainChanges(folder, next.cursor)).changes.map(
                describeChange,
            ),
            ["delete Two.png"],
        );
        log("PASS changes: a bad cursor is refused (400)");
    }

    /** A form-data upload of `body` that replaces `replaces`, expecting
     * `status`. `headers` default to the API key. */
    async function formReplace(
        replaces: string,
        body: Buffer,
        fileName: string,
        status: number,
        headers: Record<string, string> = { "x-medialit-apikey": apiKey! },
        fields: Record<string, string> = {},
    ): Promise<JsonObject> {
        const form = new FormData();
        form.set("replaces", replaces);
        for (const [key, value] of Object.entries(fields)) form.set(key, value);
        // Ignored: a replacement keeps the file's path, caption and access,
        // so even a folder a unique path would refuse doesn't matter.
        form.set("group", `/${group}/Elsewhere.`);
        form.set("caption", "ignored");
        form.set(
            "file",
            new Blob([Uint8Array.from(body)], { type: "image/png" }),
            fileName,
        );
        const response = await request(
            url("media/create"),
            { method: "POST", headers, body: form },
            status,
        );
        const result = object(await response.json());
        return status === 200 ? track(result) : result;
    }

    /** A whole tus upload of `body` that replaces `replaces`. Returns the
     * media, or the error text when create answers `status`. */
    async function tusReplace(
        replaces: string,
        body: Buffer,
        fileName: string,
        status = 201,
        extra: Record<string, string> = {},
    ): Promise<JsonObject | string> {
        const metadata = {
            fileName,
            mimeType: "image/png",
            replaces,
            ...extra,
        };
        const created = await request(
            url("media/create/resumable"),
            {
                method: "POST",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "Tus-Resumable": "1.0.0",
                    "Upload-Length": String(body.length),
                    "Upload-Metadata": Object.entries(metadata)
                        .map(
                            ([key, value]) =>
                                `${key} ${Buffer.from(value).toString("base64")}`,
                        )
                        .join(","),
                },
            },
            status,
        );
        if (status !== 201) return await created.text();
        const location = text(created.headers.get("location"), "tus Location");
        const finished = await request(
            new URL(location, url("media/create/resumable")),
            {
                method: "PATCH",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "Tus-Resumable": "1.0.0",
                    "content-type": "application/offset+octet-stream",
                    "Upload-Offset": "0",
                },
                body: Uint8Array.from(body),
            },
            204,
        );
        return track(JSON.parse(text(finished.headers.get("media"), "media")));
    }

    async function assertShortCache(
        fileUrl: unknown,
        label: string,
    ): Promise<void> {
        const response = await fetch(text(fileUrl, "file URL"), {
            signal: AbortSignal.timeout(30_000),
        });
        await response.arrayBuffer();
        assert.equal(response.status, 200);
        assert.match(
            response.headers.get("cache-control") ?? "",
            /max-age=\d+/,
            `${label} has no Cache-Control`,
        );
    }

    /** A file URL without its query: private URLs are signed afresh on
     * every request. */
    function urlPath(value: unknown): string {
        const parsed = new URL(text(value, "file URL"));
        return `${parsed.origin}${parsed.pathname}`;
    }

    /** Updating media in place (issue #308): a replacement upload keeps the
     * file's ID, URL and path; PATCH moves, renames and re-captions it. */
    async function checkReplace(): Promise<void> {
        const folder = `/${group}/Replace`;
        const storageBefore = (await stats()).storage;
        const original = await sealRunMedia(
            await formUploadAt(folder, "Photo.png", 200),
        );
        const mediaId = text(original.mediaId, "mediaId");
        const start = await drainChanges(folder);
        // The file keeps its URL when replaced, so even a new upload must
        // be stored with a short Cache-Control, or a CDN could keep the old
        // content for its default TTL.
        await assertShortCache(original.file, "a form-data upload");

        // Form-data: the upload is temporary until sealed, and sealing it
        // returns the replaced file with the new content.
        const second = generatePng(80, 40);
        const upload = await formReplace(mediaId, second, "new.png", 200);
        assert.notEqual(upload.mediaId, mediaId);
        assert.equal(upload.uniquePath, false);
        await checkProcessing(upload, "temp");
        const replaced = await sealRunMedia(upload);
        assert.equal(replaced.mediaId, mediaId);
        assert.equal(
            urlPath(replaced.file),
            urlPath(original.file),
            "the URL stays",
        );
        assert.equal(replaced.group, folder);
        assert.equal(replaced.originalFileName, "Photo.png");
        assert.equal(replaced.access, original.access);
        assert.equal(replaced.caption, original.caption);
        assert.notEqual(replaced.sha256, original.sha256);
        if (replaced.mimeType === "image/png") {
            assert.equal(replaced.size, second.length);
            assert.equal(replaced.sha256, sha256(second));
        }
        assert.ok(text(replaced.thumbnail, "thumbnail"));
        // Sealing it again answers with the same file.
        assert.equal((await sealRunMedia(upload)).mediaId, mediaId);
        await deleteRunMedia(text(upload.mediaId, "mediaId"));
        log("PASS replace: form-data keeps the ID, URL and path");

        // tus, then one download: the newest content, byte for byte.
        const third = generatePng(96, 48);
        const tusUpload = object(await tusReplace(mediaId, third, "x.png"));
        await assertShortCache(tusUpload.file, "a tus upload");
        const final = await sealRunMedia(tusUpload);
        assert.equal(final.mediaId, mediaId);
        await deleteRunMedia(text(tusUpload.mediaId, "mediaId"));
        const response = await fetch(text(final.file, "file URL"), {
            signal: AbortSignal.timeout(30_000),
        });
        assert.equal(response.status, 200);
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(final.sha256, sha256(bytes));
        assert.equal(final.size, bytes.length);
        if (final.mimeType === "image/png") assert.deepEqual(bytes, third);
        else assert(isWebp(bytes), "Downloaded file is not WebP");
        const thumb = await fetch(text(final.thumbnail, "thumbnail"), {
            signal: AbortSignal.timeout(30_000),
        });
        assert.equal(thumb.status, 200, "thumbnail download failed");
        // A replaced file counts once, at its new size.
        assert.equal(
            (await stats()).storage,
            storageBefore + integer(final.size, "size"),
        );
        log("PASS replace: tus, then the file downloads with the new bytes");

        // The feed has the file once, with its newest content.
        const replacedChanges = await drainChanges(folder, start.cursor);
        assert.deepEqual(replacedChanges.changes.map(describeChange), [
            "upsert Photo.png",
        ]);
        assert.equal(
            object(replacedChanges.changes[0]!.media).sha256,
            final.sha256,
        );
        log("PASS replace: the changes feed shows the new content");

        // Refused before anything is kept.
        const mismatch = await formReplace(mediaId, third, "x.jpg", 400);
        assert.match(text(mismatch.error, "error"), /same extension/);
        assert.match(
            String(await tusReplace("missing-media", third, "x.png", 404)),
            /not found/,
        );
        const unsigned = text(
            object(await api("media/signature/create", {})).signature,
            "signature",
        );
        await formReplace(mediaId, third, "x.png", 403, {
            "x-medialit-signature": unsigned,
        });
        const signed = text(
            object(await api("media/signature/create", { replaces: mediaId }))
                .signature,
            "signature",
        );
        const signedUpload = await formReplace(mediaId, second, "x.png", 200, {
            "x-medialit-signature": signed,
        });
        assert.equal((await sealRunMedia(signedUpload)).mediaId, mediaId);
        await deleteRunMedia(text(signedUpload.mediaId, "mediaId"));
        log(
            "PASS replace: another extension, a missing file and an unscoped signature are refused",
        );

        // PATCH: move and rename, keep it unique, and re-caption.
        const other = await sealRunMedia(
            await formUploadAt(`${folder}/Moved`, "Other.png", 200),
        );
        const taken = await request(
            url(`media/${encodeURIComponent(mediaId)}`),
            {
                method: "PATCH",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "content-type": "application/json",
                },
                body: JSON.stringify({
                    group: `${folder}/moved`,
                    name: "other.PNG",
                }),
            },
            409,
        );
        assert.match(
            text(object(await taken.json()).error, "error"),
            /already exists at path/,
        );
        const moved = object(
            await api(
                `media/${encodeURIComponent(mediaId)}`,
                {
                    group: `${folder}//Moved/`,
                    name: "Renamed.png",
                    caption: "Moved here",
                },
                "PATCH",
            ),
        );
        assert.equal(moved.mediaId, mediaId);
        assert.equal(moved.group, `${folder}/Moved`);
        assert.equal(moved.originalFileName, "Renamed.png");
        assert.equal(moved.caption, "Moved here");
        assert.equal(
            urlPath(moved.file),
            urlPath(original.file),
            "the URL stays",
        );
        await request(
            url(`media/${encodeURIComponent(mediaId)}`),
            {
                method: "PATCH",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "content-type": "application/json",
                },
                body: JSON.stringify({ name: "Renamed.jpg" }),
            },
            400,
        );
        await request(
            url("media/missing-media"),
            {
                method: "PATCH",
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "content-type": "application/json",
                },
                body: JSON.stringify({ caption: "x" }),
            },
            404,
        );
        const afterMove = await drainChanges(folder, replacedChanges.cursor);
        assert.deepEqual(afterMove.changes.map(describeChange), [
            "upsert Other.png",
            "delete Photo.png",
            "upsert Renamed.png",
        ]);
        log(
            "PASS update: move, rename and caption keep the URL; a taken path is refused (409)",
        );

        await deleteRunMedia(mediaId);
        await deleteRunMedia(text(other.mediaId, "mediaId"));
        assert.equal((await stats()).storage, storageBefore);
    }

    /** A PATCH or DELETE of a media with `If-Match`, expecting `status`.
     * Returns the JSON body. */
    async function conditional(
        method: "PATCH" | "DELETE",
        mediaId: string,
        ifMatch: string,
        status: number,
        body?: JsonObject,
    ): Promise<JsonObject> {
        const path =
            method === "PATCH"
                ? `media/${encodeURIComponent(mediaId)}`
                : `media/delete/${encodeURIComponent(mediaId)}`;
        const response = await request(
            url(path),
            {
                method,
                headers: {
                    "x-medialit-apikey": apiKey!,
                    "content-type": "application/json",
                    "if-match": ifMatch,
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
            },
            status,
        );
        return object(await response.json());
    }

    /** Conditional writes (issue #309): every media has a version, and a
     * write that names one happens only if the media is still at it. */
    async function checkConditional(): Promise<void> {
        const folder = `/${group}/Conditional`;
        const storageBefore = (await stats()).storage;
        const original = await sealRunMedia(
            await formUploadAt(folder, "Doc.png", 200),
        );
        const mediaId = text(original.mediaId, "mediaId");
        assert.equal(original.version, 1);
        const details = await request(
            url(`media/get/${encodeURIComponent(mediaId)}`),
            { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
        );
        assert.equal(details.headers.get("etag"), '"1"');
        assert.equal(object(await details.json()).version, 1);
        const listed = (await list({ group: folder })).find(
            (item) => item.mediaId === mediaId,
        );
        assert.equal(listed?.version, 1);
        log("PASS conditional: a sealed file is at version 1, with an ETag");

        // PATCH: a stale version is refused with the current one.
        assert.deepEqual(
            (await conditional("PATCH", mediaId, '"2"', 412, { caption: "x" }))
                .version,
            1,
        );
        await conditional("PATCH", mediaId, 'W/"1"', 400, { caption: "x" });
        const patched = await conditional("PATCH", mediaId, '"1"', 200, {
            caption: "Second",
        });
        assert.equal(patched.version, 2);
        assert.equal(patched.caption, "Second");
        // A PATCH that changes nothing keeps the version.
        const same = await conditional("PATCH", mediaId, "*", 200, {
            caption: "Second",
        });
        assert.equal(same.version, 2);
        log("PASS conditional: PATCH with If-Match; a stale one gets 412");

        // Replacement: checked when the upload starts.
        const next = generatePng(70, 30);
        const staleForm = await formReplace(
            mediaId,
            next,
            "n.png",
            412,
            undefined,
            { replacesVersion: "1" },
        );
        assert.equal(staleForm.version, 2);
        await formReplace(mediaId, next, "n.png", 400, undefined, {
            replacesVersion: "abc",
        });
        await request(
            url("media/create"),
            {
                method: "POST",
                headers: { "x-medialit-apikey": apiKey! },
                body: (() => {
                    const form = new FormData();
                    form.set("replacesVersion", "2");
                    form.set(
                        "file",
                        new Blob([Uint8Array.from(next)], {
                            type: "image/png",
                        }),
                        "n.png",
                    );
                    return form;
                })(),
            },
            400,
        );
        assert.match(
            String(
                await tusReplace(mediaId, next, "n.png", 412, {
                    replacesVersion: "1",
                }),
            ),
            /version 2/,
        );
        log(
            "PASS conditional: a replacement of a stale version is refused at upload (form-data and tus)",
        );

        // ...and again at seal: the file changed after the upload started.
        const late = object(
            await tusReplace(mediaId, next, "n.png", 201, {
                replacesVersion: "2",
            }),
        );
        await conditional("PATCH", mediaId, '"2"', 200, { caption: "Third" });
        const refused = await request(
            url(
                `media/seal/${encodeURIComponent(text(late.mediaId, "mediaId"))}`,
            ),
            { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
            412,
        );
        assert.equal(object(await refused.json()).version, 3);
        await deleteRunMedia(text(late.mediaId, "mediaId"));
        const unchanged = object(
            await api(`media/get/${encodeURIComponent(mediaId)}`),
        );
        assert.equal(unchanged.sha256, original.sha256);
        assert.equal(unchanged.version, 3);
        log(
            "PASS conditional: a replacement is refused at seal when the file changed meanwhile",
        );

        // The right version replaces it.
        const upload = await formReplace(
            mediaId,
            next,
            "n.png",
            200,
            undefined,
            {
                replacesVersion: "3",
            },
        );
        const replaced = await sealRunMedia(upload);
        await deleteRunMedia(text(upload.mediaId, "mediaId"));
        assert.equal(replaced.mediaId, mediaId);
        assert.equal(replaced.version, 4);
        const response = await fetch(text(replaced.file, "file URL"), {
            signal: AbortSignal.timeout(30_000),
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(replaced.sha256, sha256(bytes));
        assert.equal(replaced.size, bytes.length);
        if (replaced.mimeType === "image/png") assert.deepEqual(bytes, next);
        log(
            "PASS conditional: a replacement at the current version goes up one",
        );

        // A taken path names the file there.
        const taken = await formUploadAt(folder, "doc.PNG", 409);
        assert.deepEqual(taken.existing, {
            mediaId,
            version: 4,
            sha256: replaced.sha256,
        });
        log("PASS conditional: a 409 for a taken path names the file there");

        // DELETE: a stale version is refused; the right one deletes; a
        // deleted file is stale with no version.
        assert.equal(
            (await conditional("DELETE", mediaId, '"3"', 412)).version,
            4,
        );
        await conditional("DELETE", mediaId, '"4"', 200);
        await purgeFromTrash(mediaId);
        pending.delete(mediaId);
        assert.equal(
            (await conditional("DELETE", mediaId, '"4"', 412)).version,
            null,
        );
        assert.equal((await stats()).storage, storageBefore);
        log(
            "PASS conditional: DELETE with If-Match; a deleted file gets 412 with version null",
        );
    }

    /** The /settings/webhooks routes. A 400 means the URL was refused. */
    /** Fetches `target` until it answers `status`, for up to `ms`: a CDN
     * may keep a copy, or a miss, for a few seconds. */
    async function eventually(
        target: string,
        accept: (status: number) => boolean,
        ms = 30_000,
    ): Promise<Response> {
        const deadline = Date.now() + ms;
        for (;;) {
            const response = await fetch(target, {
                signal: AbortSignal.timeout(30_000),
            });
            if (accept(response.status) || Date.now() > deadline) {
                return response;
            }
            await response.arrayBuffer().catch(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }
    }

    /** The trash (issue #320): a delete moves a sealed file to the trash,
     * where it can be restored with the same ID and URL, or deleted for
     * good. */
    async function checkTrash(): Promise<void> {
        const folder = `/${group}/Trash`;
        const storageBefore = (await stats()).storage;
        const start = await drainChanges(folder);

        // A public form-data upload and a private tus one. Their URLs are not
        // fetched before the delete, so no CDN holds a copy.
        const form = new FormData();
        form.set("group", folder);
        form.set("uniquePath", "true");
        form.set("access", "public");
        form.set(
            "file",
            new Blob([Uint8Array.from(png)], { type: "image/png" }),
            "Keep.png",
        );
        const kept = await sealRunMedia(
            track(
                await (
                    await request(url("media/create"), {
                        method: "POST",
                        headers: { "x-medialit-apikey": apiKey! },
                        body: form,
                    })
                ).json(),
            ),
        );
        const keptId = text(kept.mediaId, "mediaId");
        const keptFile = text(kept.file, "file URL");
        const viaTus = await sealRunMedia(
            await tusFinish(await tusCreateAt(folder, "Tus.png", 201)),
        );
        const tusId = text(viaTus.mediaId, "mediaId");
        const afterUploads = await drainChanges(folder, start.cursor);
        const storageWithBoth = (await stats()).storage;

        for (const mediaId of [keptId, tusId]) {
            assert.equal(
                object(
                    await api(
                        `media/delete/${encodeURIComponent(mediaId)}`,
                        undefined,
                        "DELETE",
                    ),
                ).message,
                "success",
            );
            await request(
                url(`media/get/${encodeURIComponent(mediaId)}`),
                { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
                404,
            );
        }
        assert.deepEqual(await list({ folder }), []);
        assert.equal((await stats()).storage, storageWithBoth);
        const gone = await eventually(keptFile, (status) => status !== 200);
        assert.notEqual(gone.status, 200, "a trashed file's URL still serves");
        const afterDelete = await drainChanges(folder, afterUploads.cursor);
        assert.deepEqual(afterDelete.changes.map(describeChange).sort(), [
            "delete Keep.png",
            "delete Tus.png",
        ]);
        log(
            "PASS trash: a delete hides the file and stops its URL; storage still counts it; the feed reports a delete",
        );

        const trash = object(await api("media/trash", { limit: 100 }));
        assert(Array.isArray(trash.items), "trash items must be an array");
        const trashed = (trash.items as unknown[])
            .map((item) => object(item))
            .find((item) => item.mediaId === keptId);
        assert(trashed, "the deleted file is in the trash");
        assert.equal(trashed.originalFileName, "Keep.png");
        assert.ok(
            Date.parse(text(trashed.deleteAt, "deleteAt")) -
                Date.parse(text(trashed.trashedAt, "trashedAt")) >=
                29 * 24 * 60 * 60 * 1000,
        );
        assert.ok(integer(trash.total, "total") >= 2);
        if (trashed.thumbnail) {
            const thumb = await fetch(text(trashed.thumbnail, "thumbnail"), {
                signal: AbortSignal.timeout(30_000),
            });
            assert.equal(thumb.status, 200, "trash thumbnail");
        }
        log("PASS trash: the trash lists the file, with when it goes for good");

        // Its path is free: another file takes it, and the restore is refused.
        const blocker = await sealRunMedia(
            await formUploadAt(folder, "KEEP.png", 200),
        );
        const refused = await request(
            url(`media/trash/restore/${encodeURIComponent(keptId)}`),
            { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
            409,
        );
        assert.equal(
            object(object(await refused.json()).existing).mediaId,
            blocker.mediaId,
        );
        await deleteRunMedia(text(blocker.mediaId, "mediaId"));
        log(
            "PASS trash: a restore is refused while another file holds its path",
        );

        for (const [mediaId, before] of [
            [keptId, kept],
            [tusId, viaTus],
        ] as const) {
            const restored = object(
                await api(`media/trash/restore/${encodeURIComponent(mediaId)}`),
            );
            assert.equal(restored.mediaId, mediaId);
            assert.equal(restored.version, integer(before.version, "v") + 1);
            assert.equal(restored.size, before.size);
            assert.equal(restored.sha256, before.sha256);
            assert.equal(urlPath(restored.file), urlPath(before.file));
            const response = await eventually(
                text(restored.file, "file URL"),
                (status) => status === 200,
            );
            assert.equal(response.status, 200, "restored file download");
            const bytes = Buffer.from(await response.arrayBuffer());
            assert.equal(sha256(bytes), restored.sha256);
            if (restored.mimeType === "image/png") assert.deepEqual(bytes, png);
            if (restored.thumbnail) {
                const thumb = await eventually(
                    text(restored.thumbnail, "thumbnail"),
                    (status) => status === 200,
                );
                assert.equal(thumb.status, 200, "restored thumbnail");
            }
        }
        const afterRestore = await drainChanges(folder, afterDelete.cursor);
        assert.deepEqual(
            afterRestore.changes
                .map(describeChange)
                .filter((change) => !change.includes("KEEP"))
                .sort(),
            ["upsert Keep.png", "upsert Tus.png"],
        );
        log(
            "PASS trash: a restore brings back the same ID, URL, bytes and thumbnail (form-data and tus); the feed reports an upsert",
        );

        // Deleting from the trash is for good.
        await api(
            `media/delete/${encodeURIComponent(keptId)}`,
            undefined,
            "DELETE",
        );
        await request(url(`media/trash/delete/${encodeURIComponent(keptId)}`), {
            method: "DELETE",
            headers: { "x-medialit-apikey": apiKey! },
        });
        pending.delete(keptId);
        await request(
            url(`media/trash/delete/${encodeURIComponent(keptId)}`),
            { method: "DELETE", headers: { "x-medialit-apikey": apiKey! } },
            404,
        );
        await request(
            url(`media/trash/restore/${encodeURIComponent(keptId)}`),
            { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
            404,
        );
        await deleteRunMedia(tusId);
        assert.equal((await stats()).storage, storageBefore);
        log("PASS trash: deleting from the trash frees the storage for good");
    }

    function webhookClient(): WebhookClient {
        async function call(action: string, body: JsonObject) {
            const response = await fetchWithRateLimit(
                url(`settings/webhooks/${action}`),
                () => ({
                    method: "POST",
                    headers: {
                        "x-medialit-apikey": apiKey!,
                        "content-type": "application/json",
                    },
                    body: JSON.stringify(body),
                    redirect: "error",
                    signal: AbortSignal.timeout(30_000),
                }),
                log,
            );
            const result = await response.json();
            if (response.status === 400) {
                throw new WebhookRefused(String(result.error));
            }
            const expected = action === "create" ? 201 : 200;
            assert.equal(
                response.status,
                expected,
                `POST /settings/webhooks/${action}: ${JSON.stringify(result).slice(0, 500)}`,
            );
            return object(result);
        }
        return {
            create: (input) => call("create", input),
            list: async () => {
                const result = await call("get", {});
                assert(Array.isArray(result.endpoints));
                return result.endpoints.map((item) => object(item));
            },
            update: (id, input) => call("update", { ...input, id }),
            remove: async (id) => {
                assert.equal((await call("delete", { id })).message, "success");
            },
            test: (id) => call("test", { id }),
            reveal: async (id) => {
                const result = await call("secret", { id });
                assert.equal(result.id, id);
                return String(result.secret);
            },
        };
    }

    /* A read-only key lists and fetches, and every write is refused with
       403 insufficient_scope, whether form-data, tus, a signature, a delete
       or a webhook. Nothing it tries may change the app. */
    async function checkReadOnlyKey(key: string, mediaId: string) {
        const headers = { "x-medialit-apikey": key };
        const json = { ...headers, "content-type": "application/json" };
        const before = await count();

        await request(url("media/get/count"), { method: "POST", headers });
        const fetched = object(
            await (
                await request(url(`media/get/${encodeURIComponent(mediaId)}`), {
                    method: "POST",
                    headers,
                })
            ).json(),
        );
        assert.equal(fetched.mediaId, mediaId);
        await request(url("media/get"), {
            method: "POST",
            headers: json,
            body: JSON.stringify({ page: 1, limit: 1 }),
        });

        async function refused(path: string, init: RequestInit) {
            const response = await request(url(path), init, 403);
            const body = object(await response.json());
            assert.equal(body.error, "insufficient_scope", path);
        }
        const form = new FormData();
        form.append(
            "file",
            new Blob([Uint8Array.from(png)], { type: "image/png" }),
            "read-only.png",
        );
        form.append("group", group);
        await refused("media/create", { method: "POST", headers, body: form });
        const tus = await request(
            url("media/create/resumable"),
            {
                method: "POST",
                headers: {
                    ...headers,
                    "Tus-Resumable": "1.0.0",
                    "Upload-Length": String(png.length),
                    "Upload-Metadata": `fileName ${Buffer.from("read-only.png").toString("base64")}`,
                },
            },
            403,
        );
        await tus.body?.cancel();
        await refused("media/signature/create", {
            method: "POST",
            headers: json,
            body: JSON.stringify({ group }),
        });
        await refused(`media/delete/${encodeURIComponent(mediaId)}`, {
            method: "DELETE",
            headers,
        });
        await refused("settings/webhooks/create", {
            method: "POST",
            headers: json,
            body: JSON.stringify({
                url: "https://example.com/hook",
                events: ["media.ready"],
            }),
        });
        assert.equal(await count(), before, "A read-only key changed media");
        const stillThere = object(
            await api(`media/get/${encodeURIComponent(mediaId)}`),
        );
        assert.equal(stillThere.mediaId, mediaId);
    }

    log(
        `MediaLit integration run ${group} against ${base.origin}${base.pathname}`,
    );
    try {
        baseline = await stats();
        baselineCount = await count();
        assert(
            baseline.maxStorage - baseline.storage >= png.length * 4,
            "Insufficient available storage for four PNGs",
        );
        await list();
        assert.deepEqual(
            await list({ group }),
            [],
            "Run group already contains media",
        );
        log("PASS list media and baseline storage/count");

        await upload(false, false, "public");
        await upload(false, true, "private");
        await upload(true, false, "private");
        await upload(true, true, "public");
        assert.deepEqual(
            await list({ group }),
            [],
            "Unsealed uploads should not be listed",
        );

        for (let index = 0; index < uploads.length; index++) {
            const expected = uploads[index];
            const sealed = object(
                await api(`media/seal/${encodeURIComponent(expected.mediaId)}`),
            );
            checkMedia(sealed, expected);
            await checkProcessing(sealed, "sealed");
            await checkTotals(png.length * uploads.length, index + 1);
            log(`PASS seal ${expected.filename} and storage decrement`);
        }
        if (readOnlyApiKey) {
            await checkReadOnlyKey(readOnlyApiKey, uploads[0]!.mediaId);
            log("PASS read-only key: reads work, every write gets 403");
        } else {
            log("SKIP read-only key: MEDIALIT_READONLY_APIKEY is not set");
        }

        const listed = await list({ group });
        assert.deepEqual(
            listed.map((media) => media.mediaId).sort(),
            uploads.map((media) => media.mediaId).sort(),
            "List must contain all run media",
        );
        for (const media of listed) {
            assert.match(
                text(media.sha256, "sha256"),
                /^[0-9a-f]{64}$/,
                "Listed media must carry its sha256",
            );
        }
        // A client checks for a duplicate by hash before uploading. Media
        // the account converted to WebP has the WebP's hash instead.
        assert.deepEqual(
            (await list({ group, sha256: sha256(png).toUpperCase() }))
                .map((media) => media.mediaId)
                .sort(),
            listed
                .filter((media) => media.mimeType === "image/png")
                .map((media) => media.mediaId)
                .sort(),
            "List filtered by sha256 must return the matching media",
        );
        for (const access of ["public", "private"] as const) {
            assert.deepEqual(
                (await list({ group, access }))
                    .map((media) => media.mediaId)
                    .sort(),
                uploads
                    .filter((media) => media.access === access)
                    .map((media) => media.mediaId)
                    .sort(),
            );
        }
        // Exercise pagination on the isolated group.
        const paginated = [];
        for (let page = 1; page <= uploads.length + 1; page++) {
            const items = await list({ group, page, limit: 1 });
            assert.equal(items.length, page <= uploads.length ? 1 : 0);
            paginated.push(...items.map((media) => media.mediaId));
        }
        assert.deepEqual(
            paginated.sort(),
            uploads.map((media) => media.mediaId).sort(),
        );
        for (const expected of uploads) {
            const media = object(
                await api(`media/get/${encodeURIComponent(expected.mediaId)}`),
            );
            checkMedia(media, expected);
            await checkProcessing(media, "sealed");
            await download(media);
        }
        log(
            "PASS list, pagination, access filters, get and download all sealed media",
        );

        for (let index = 0; index < uploads.length; index++) {
            const { mediaId } = uploads[index];
            assert.equal(
                object(
                    await api(
                        `media/delete/${encodeURIComponent(mediaId)}`,
                        undefined,
                        "DELETE",
                    ),
                ).message,
                "success",
            );
            await request(
                url(`media/get/${encodeURIComponent(mediaId)}`),
                { method: "POST", headers: { "x-medialit-apikey": apiKey! } },
                404,
            );
            // In the trash it still takes storage (issue #320)...
            await checkTotals(
                png.length * (uploads.length - index),
                uploads.length - index - 1,
            );
            // ...until it is deleted from there.
            await purgeFromTrash(mediaId);
            pending.delete(mediaId);
            await checkTotals(
                png.length * (uploads.length - index - 1),
                uploads.length - index - 1,
            );
            log(`PASS delete ${mediaId} to the trash, then for good`);
        }
        assert.deepEqual(await list({ group }), []);

        await checkPaths();
        await checkChanges();
        await checkReplace();
        await checkConditional();
        await checkTrash();
        await checkActiveFiles();

        await checkWebhooks(webhookClient(), group, log);
    } catch (error) {
        failure = error;
    } finally {
        // Continue cleanup after individual failures; never delete preexisting media.
        for (const mediaId of pending) {
            try {
                await deleteRunMedia(mediaId);
                log(`CLEANUP deleted ${mediaId}`);
            } catch (error) {
                cleanupErrors.push(error);
                log(`CLEANUP FAILED for ${mediaId}: ${String(error)}`);
            }
        }
        if (uploadsAttempted && baseline && baselineCount !== undefined) {
            try {
                assert.deepEqual(
                    await list({ group }),
                    [],
                    "Run media remains after cleanup",
                );
                await checkTotals(0, 0);
            } catch (error) {
                cleanupErrors.push(error);
                log(`CLEANUP verification failed: ${String(error)}`);
            }
        }
    }
    if (failure) throw failure;
    if (cleanupErrors.length)
        throw new AggregateError(cleanupErrors, "Integration cleanup failed");
    log(
        "PASS MediaLit public API lifecycle; storage and count restored to baseline",
    );
}
