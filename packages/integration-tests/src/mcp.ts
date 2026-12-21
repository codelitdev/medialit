/**
 * Run against a live API with a dedicated key and no concurrent media writes
 * or media-settings changes:
 * MEDIALIT_APIKEY=... MEDIALIT_SERVER=localhost:8000 \
 *   bun --filter @medialit/integration-tests test:mcp
 *
 * This exercises the stateless MCP Streamable HTTP endpoint and deletes only
 * media created by this run.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
    fetchWithRateLimit,
    checkProcessing,
    checkWebhooks,
    generatePng,
    integer,
    type JsonObject,
    object,
    serverOptions,
    sha256,
    text,
    type WebhookClient,
    WebhookRefused,
} from "./utils";

type MediaSettings = JsonObject & {
    useWebP: boolean;
    webpOutputQuality: number;
};

interface Stats {
    storage: number;
    maxStorage: number;
}

const EXPECTED_MCP_TOOLS = [
    "create_upload_signature",
    "create_webhook",
    "delete_from_trash",
    "delete_media",
    "delete_webhook",
    "empty_trash",
    "get_media",
    "get_media_count",
    "get_media_settings",
    "get_total_storage",
    "list_folders",
    "list_media",
    "list_trash",
    "list_webhooks",
    "restore_media",
    "seal_media",
    "test_webhook",
    "update_media",
    "update_media_settings",
    "update_webhook",
    "upload_media",
    "whoami",
].sort();

function mediaSettings(value: unknown): MediaSettings {
    const settings = object(value, "media settings");
    assert.equal(typeof settings.useWebP, "boolean");
    return {
        useWebP: settings.useWebP as boolean,
        webpOutputQuality: integer(
            settings.webpOutputQuality,
            "webpOutputQuality",
        ),
    };
}

/** A 2025-era Streamable HTTP client. The server is stateless: it never
 * issues a session ID, so every request stands alone. */
class McpClient {
    private protocolVersion?: string;
    private nextId = 1;

    constructor(
        private readonly endpoint: URL,
        private readonly apiKey: string,
    ) {}

    private async send(
        message: JsonObject,
        expectedStatus: number,
    ): Promise<JsonObject | undefined> {
        const headers = new Headers({
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "x-medialit-apikey": this.apiKey,
        });
        if (this.protocolVersion) {
            headers.set("mcp-protocol-version", this.protocolVersion);
        }

        // A deployed server limits MCP requests per minute; wait out a 429
        // as the REST suite does.
        const response = await fetchWithRateLimit(this.endpoint, () => ({
            method: "POST",
            headers,
            body: JSON.stringify(message),
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
        }));
        assert.equal(
            response.headers.get("mcp-session-id"),
            null,
            "The MCP server must not issue sessions",
        );
        const body = await response.text();
        if (response.status !== expectedStatus) {
            throw new Error(
                `MCP ${String(message.method)}: expected HTTP ${expectedStatus}, got ${response.status}: ${body
                    .split(this.apiKey)
                    .join("[redacted]")
                    .slice(0, 1000)}`,
            );
        }
        if (expectedStatus === 202) return undefined;

        let parsed: unknown;
        try {
            parsed = JSON.parse(body);
        } catch {
            throw new Error(
                `MCP ${String(message.method)} returned invalid JSON`,
            );
        }
        return object(parsed, "JSON-RPC response");
    }

    async connect(): Promise<void> {
        const response = await this.send(
            {
                jsonrpc: "2.0",
                id: this.nextId++,
                method: "initialize",
                params: {
                    protocolVersion: "2025-11-25",
                    capabilities: {},
                    clientInfo: {
                        name: "medialit-integration-test",
                        version: "1.0.0",
                    },
                },
            },
            200,
        );
        assert(response);
        assert.equal(
            response.error,
            undefined,
            "MCP initialize returned an error",
        );
        const result = object(response.result, "initialize result");
        this.protocolVersion = text(
            result.protocolVersion,
            "MCP protocol version",
        );
        await this.notify("notifications/initialized");
    }

    private async notify(method: string): Promise<void> {
        await this.send({ jsonrpc: "2.0", method }, 202);
    }

    async request(
        method: string,
        params: JsonObject = {},
    ): Promise<JsonObject> {
        const id = this.nextId++;
        const response = await this.send(
            { jsonrpc: "2.0", id, method, params },
            200,
        );
        assert(response);
        assert.equal(
            response.id,
            id,
            `MCP ${method} returned an unexpected ID`,
        );
        if (response.error) {
            const error = object(response.error, "JSON-RPC error");
            throw new Error(`MCP ${method} failed: ${String(error.message)}`);
        }
        return object(response.result, `MCP ${method} result`);
    }

    async callToolResult(name: string, args?: JsonObject): Promise<JsonObject> {
        return this.request("tools/call", {
            name,
            ...(args ? { arguments: args } : {}),
        });
    }

    async callTool(name: string, args?: JsonObject): Promise<JsonObject> {
        const result = await this.callToolResult(name, args);
        if (result.isError === true) {
            const content = Array.isArray(result.content) ? result.content : [];
            const detail = content
                .map((item) => object(item).text)
                .filter((item): item is string => typeof item === "string")
                .join("; ");
            throw new Error(`MCP tool ${name} failed: ${detail}`);
        }
        return object(result.structuredContent, `${name} structuredContent`);
    }
}

export async function runMcpIntegrationTests(
    options: {
        apiKey?: string;
        server?: string;
        /** The storage limit the account's plan grants, when the caller knows it. */
        expectedMaxStorage?: number;
        log?: (message: string) => void;
    } = {},
): Promise<void> {
    const { apiKey, base } = serverOptions(options);
    const expectedMaxStorage =
        options.expectedMaxStorage ??
        (process.env.MEDIALIT_EXPECTED_MAX_STORAGE
            ? Number(process.env.MEDIALIT_EXPECTED_MAX_STORAGE)
            : undefined);
    assert(
        expectedMaxStorage === undefined ||
            (Number.isSafeInteger(expectedMaxStorage) &&
                expectedMaxStorage > 0),
        "MEDIALIT_EXPECTED_MAX_STORAGE must be a positive integer",
    );
    const endpoint = new URL("mcp", base);
    const log = options.log ?? console.log;
    const group = `__mcp_integration_${randomUUID()}`;
    const png = generatePng(64, 36);
    const pending = new Set<string>();
    let baseline: Stats | undefined;
    let baselineCount: number | undefined;
    let uploadAttempted = false;
    let settingsToRestore: MediaSettings | undefined;
    let failure: unknown;
    const cleanupErrors: unknown[] = [];
    const client = new McpClient(endpoint, apiKey);

    /** Deletes a file for good: delete_media moves sealed files to the
     * trash (issue #320), so delete_from_trash removes it from there. An
     * upload never sealed is gone already. */
    async function deleteForGood(args: JsonObject): Promise<JsonObject> {
        const deleted = await client.callTool("delete_media", {
            ...args,
            confirm: true,
        });
        const purged = await client.callToolResult("delete_from_trash", {
            mediaId: args.mediaId,
            confirm: true,
        });
        if (purged.isError) {
            assert.equal(
                object(purged.structuredContent, "tool error").code,
                "not_found",
            );
        }
        return deleted;
    }

    async function storage(): Promise<Stats> {
        const result = await client.callTool("get_total_storage");
        const minutes = object(result.processingMinutes, "processingMinutes");
        integer(minutes.used, "processingMinutes.used");
        assert(
            minutes.allowed === null || Number.isInteger(minutes.allowed),
            "processingMinutes.allowed must be a whole number or null",
        );
        return {
            storage: integer(result.storage, "storage"),
            maxStorage: integer(result.maxStorage, "maxStorage"),
        };
    }

    async function count(): Promise<number> {
        return integer(
            (await client.callTool("get_media_count")).count,
            "count",
        );
    }

    async function list(groupFilter: string): Promise<JsonObject[]> {
        const result = await client.callTool("list_media", {
            page: 1,
            limit: 100,
            group: groupFilter,
        });
        assert(Array.isArray(result.mediaItems), "mediaItems must be an array");
        return result.mediaItems.map((media) => object(media, "media item"));
    }

    async function getMediaSettings(): Promise<MediaSettings> {
        return mediaSettings(await client.callTool("get_media_settings"));
    }

    async function updateMediaSettings(settings: MediaSettings): Promise<void> {
        const result = await client.callTool("update_media_settings", settings);
        assert.equal(result.message, "success");
    }

    async function restoreMediaSettings(): Promise<void> {
        if (!settingsToRestore) return;
        const original = settingsToRestore;
        await updateMediaSettings(original);
        assert.deepEqual(await getMediaSettings(), original);
        settingsToRestore = undefined;
    }

    async function uploadWithSignature(
        signature: string,
        filename: string,
        caption: string,
    ): Promise<JsonObject> {
        const form = new FormData();
        form.set(
            "file",
            new Blob([Uint8Array.from(png)], { type: "image/png" }),
            filename,
        );
        form.set("access", "private");
        form.set("caption", caption);
        const response = await fetch(new URL("media/create", base), {
            method: "POST",
            headers: { "x-medialit-signature": signature },
            body: form,
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
        });
        const body = await response.text();
        if (response.status !== 200) {
            throw new Error(
                `Signed upload: expected HTTP 200, got ${response.status}: ${body
                    .split(signature)
                    .join("[redacted]")
                    .slice(0, 1000)}`,
            );
        }
        return object(JSON.parse(body), "signed upload response");
    }

    /** whoami reports the same app usage as the dedicated tools. */
    async function checkWhoami(expected: Stats & { files: number }) {
        const result = await client.callTool("whoami");
        assert.equal(result.auth, "apikey");
        text(result.email, "whoami email");
        const app = object(result.app, "whoami app");
        text(app.id, "whoami app id");
        text(app.name, "whoami app name");
        assert.equal(typeof app.default, "boolean");
        assert.equal(
            JSON.stringify(result).includes(apiKey!),
            false,
            "whoami must not return the API key",
        );
        assert.equal(result.files, expected.files);
        assert.equal(result.storage, expected.storage);
        assert.equal(result.maxStorage, expected.maxStorage);
    }

    async function checkTotals(bytes: number, files: number): Promise<void> {
        assert(baseline && baselineCount !== undefined);
        const current = await storage();
        assert.equal(current.maxStorage, baseline.maxStorage);
        assert.equal(current.storage, baseline.storage + bytes);
        assert.equal(
            current.maxStorage - current.storage,
            baseline.maxStorage - baseline.storage - bytes,
        );
        assert.equal(await count(), baselineCount + files);
        await checkWhoami({ ...current, files: baselineCount + files });
    }

    /** The webhook tools. A validation_failed result means the URL was
     * refused. */
    function webhookClient(): WebhookClient {
        async function call(name: string, args: JsonObject) {
            const result = await client.callToolResult(name, args);
            if (result.isError === true) {
                const content = object(result.structuredContent, name);
                if (content.code === "validation_failed") {
                    const details = (content.details ?? {}) as JsonObject;
                    throw new WebhookRefused(
                        String(details.message ?? content.message),
                    );
                }
                throw new Error(
                    `MCP tool ${name} failed: ${JSON.stringify(content)}`,
                );
            }
            return object(result.structuredContent, name);
        }
        return {
            create: (input) => call("create_webhook", input),
            list: async () => {
                const result = await call("list_webhooks", {});
                assert(Array.isArray(result.endpoints));
                return result.endpoints.map((item) => object(item));
            },
            update: (id, input) =>
                call("update_webhook", { ...input, id, confirm: true }),
            remove: async (id) => {
                const unconfirmed = await client.callToolResult(
                    "delete_webhook",
                    { id },
                );
                assert.equal(unconfirmed.isError, true);
                const result = await call("delete_webhook", {
                    id,
                    confirm: true,
                });
                assert.equal(result.message, "success");
            },
            test: (id) => call("test_webhook", { id }),
        };
    }

    log(`MediaLit MCP integration run ${group} against ${endpoint.origin}`);
    try {
        await client.connect();
        const listedTools = await client.request("tools/list");
        assert(
            Array.isArray(listedTools.tools),
            "tools/list must return tools",
        );
        const toolNames = new Set(
            listedTools.tools.map((tool) =>
                text(object(tool).name, "tool name"),
            ),
        );
        assert.deepEqual(
            [...toolNames].sort(),
            EXPECTED_MCP_TOOLS,
            "MCP tool inventory changed; update this integration test and exercise every tool",
        );
        log("PASS MCP initialize and complete tool inventory");

        const sealTool = object(
            listedTools.tools.find(
                (tool) => object(tool).name === "seal_media",
            ),
            "seal_media definition",
        );
        const sealAnnotations = object(
            sealTool.annotations,
            "seal_media annotations",
        );
        assert.equal(sealAnnotations.readOnlyHint, false);
        assert.equal(sealAnnotations.destructiveHint, true);
        assert.equal(sealAnnotations.openWorldHint, true);
        const sealInput = object(sealTool.inputSchema, "seal_media input");
        assert(
            object(sealInput.properties, "seal_media properties").confirm,
            "Destructive tools must advertise confirm",
        );
        assert(
            object(sealInput.properties, "seal_media properties").processing,
            "seal_media must advertise the processing override",
        );

        const originalSettings = await getMediaSettings();
        settingsToRestore = originalSettings;
        const changedSettings = {
            ...originalSettings,
            useWebP: !originalSettings.useWebP,
        };
        await updateMediaSettings(changedSettings);
        assert.deepEqual(await getMediaSettings(), changedSettings);
        await restoreMediaSettings();
        log("PASS get_media_settings and update_media_settings round trip");

        // Video settings round trip; the REST suite covers the checks.
        const videoBefore = await client.callTool("get_media_settings");
        try {
            await client.callTool("update_media_settings", {
                videoStreaming: "hls",
                hlsRenditions: ["480p", "720p"],
            });
            const video = await client.callTool("get_media_settings");
            assert.equal(video.videoStreaming, "hls");
            assert.deepEqual(video.hlsRenditions, ["720p", "480p"]);
        } finally {
            await client.callTool("update_media_settings", {
                videoStreaming: videoBefore.videoStreaming,
                hlsRenditions: videoBefore.hlsRenditions as string[],
            });
        }
        log("PASS video settings through MCP");

        baseline = await storage();
        baselineCount = await count();
        if (expectedMaxStorage !== undefined) {
            assert.equal(
                baseline.maxStorage,
                expectedMaxStorage,
                "maxStorage must be the storage limit of the account's plan",
            );
            log("PASS maxStorage matches the account's plan");
        }
        assert(
            baseline.maxStorage - baseline.storage >= png.length,
            "Insufficient available storage for the MCP upload",
        );
        assert.deepEqual(
            await list(group),
            [],
            "Run group already contains media",
        );
        await checkWhoami({ ...baseline, files: baselineCount });
        log(
            "PASS get_total_storage, get_media_count, whoami and list_media baseline",
        );

        const signed = await client.callTool("create_upload_signature", {
            group,
        });
        const signature = text(signed.signature, "signature");
        uploadAttempted = true;
        const signedFilename = `${group}-signed.png`;
        const signedCaption = `${group}: signed upload`;
        const signedUpload = await uploadWithSignature(
            signature,
            signedFilename,
            signedCaption,
        );
        const signedMediaId = text(
            signedUpload.mediaId,
            "signed upload mediaId",
        );
        pending.add(signedMediaId);
        assert.equal(signedUpload.originalFileName, signedFilename);
        assert.equal(signedUpload.size, png.length);
        assert.equal(signedUpload.caption, signedCaption);
        assert.equal(signedUpload.group, group);
        assert.deepEqual(
            await list(group),
            [],
            "Signed draft uploads must stay hidden",
        );
        // Destructive tools refuse to run until the user has confirmed.
        const unconfirmed = await client.callToolResult("delete_media", {
            mediaId: signedMediaId,
        });
        assert.equal(unconfirmed.isError, true);
        assert.deepEqual(
            object(unconfirmed.structuredContent, "refusal").details,
            { confirmation: "required" },
        );
        const signedDelete = await deleteForGood({
            mediaId: signedMediaId,
        });
        assert.equal(signedDelete.message, "success");
        pending.delete(signedMediaId);
        await checkTotals(0, 0);
        log(
            "PASS create_upload_signature, and delete_media on a signed draft after confirmation",
        );

        uploadAttempted = true;
        const filename = `${group}.png`;
        const caption = `${group}: MCP integration upload`;
        const uploaded = await client.callTool("upload_media", {
            fileBase64: png.toString("base64"),
            fileName: filename,
            mimeType: "image/png",
            caption,
            access: "private",
            group,
        });
        const mediaId = text(uploaded.mediaId, "mediaId");
        pending.add(mediaId);
        assert.equal(uploaded.originalFileName, filename);
        assert.equal(uploaded.size, png.length);
        assert.equal(uploaded.sha256, sha256(png), "sha256 of the upload");
        assert.equal(uploaded.caption, caption);
        assert.equal(uploaded.group, group);
        assert.deepEqual(
            await list(group),
            [],
            "Draft MCP uploads must stay hidden",
        );
        // The draft takes up storage but is not counted as media.
        await checkTotals(png.length, 0);
        log("PASS upload_media and draft visibility");

        // seal_media's conflict (reason seal_in_progress) needs a seal held
        // open by another request, which a live API can't do on demand. It
        // is covered in apps/api/src/mcp/__tests__/routes.test.ts, which
        // holds the claim in the database.
        // videoStreaming is accepted for any media; it only changes what a
        // video gets (pipelines-phase-2.md, D9). useWebP: false keeps the
        // image as uploaded whatever the app's setting (issue #330).
        // WebP on for the app, so the override is what keeps the PNG.
        const settingsAtSeal = await getMediaSettings();
        settingsToRestore = settingsAtSeal;
        await updateMediaSettings({ ...settingsAtSeal, useWebP: true });
        const sealed = await client.callTool("seal_media", {
            mediaId,
            confirm: true,
            processing: { videoStreaming: "off", useWebP: false },
        });
        await restoreMediaSettings();
        assert.equal(sealed.mediaId, mediaId);
        assert.equal(sealed.access, "private");
        assert.equal(sealed.mimeType, "image/png");
        assert.equal(sealed.size, png.length);
        assert.equal(
            sealed.sha256,
            sha256(png),
            "useWebP: false keeps the hash",
        );
        const sealedAgain = await client.callTool("seal_media", {
            mediaId,
            confirm: true,
        });
        assert.equal(sealedAgain.mediaId, mediaId);
        assert.equal(sealedAgain.access, "private");
        const retrieved = await client.callTool("get_media", { mediaId });
        assert.equal(retrieved.mediaId, mediaId);
        assert.equal(retrieved.originalFileName, filename);
        assert.equal(retrieved.size, png.length);
        assert.equal(retrieved.group, group);
        await checkProcessing(retrieved, "sealed");
        const retrievedMetadata = object(retrieved.metadata, "metadata");
        assert.equal(retrievedMetadata.kind, "image");
        assert.ok(Number(retrievedMetadata.width) > 0, "metadata width");
        assert.deepEqual(
            (await list(group)).map((item) => item.mediaId),
            [mediaId],
        );
        // Sealed with useWebP: false, it keeps the upload's hash.
        const sealedHash = text(retrieved.sha256, "sha256");
        assert.equal(sealedHash, sha256(png));
        assert.equal(retrieved.mimeType, "image/png");
        const byHash = await client.callTool("list_media", {
            group,
            sha256: sealedHash.toUpperCase(),
        });
        assert.deepEqual(
            (byHash.mediaItems as JsonObject[]).map((item) => item.mediaId),
            [mediaId],
            "list_media filtered by sha256",
        );
        const otherHash = await client.callTool("list_media", {
            group,
            sha256: "0".repeat(64),
        });
        assert.deepEqual(otherHash.mediaItems, []);
        await checkTotals(png.length, 1);
        log("PASS seal_media, get_media, list_media and storage/count totals");

        const deleted = await client.callTool("delete_media", {
            mediaId,
            confirm: true,
        });
        assert.equal(deleted.message, "success");
        const missing = await client.callToolResult("get_media", { mediaId });
        assert.equal(
            missing.isError,
            true,
            "Deleted media must not be retrievable",
        );
        assert.deepEqual(await list(group), []);
        // In the trash it still takes storage (issue #320).
        await checkTotals(png.length, 0);
        const trash = await client.callTool("list_trash", { limit: 100 });
        assert(Array.isArray(trash.items), "list_trash items");
        const inTrash = (trash.items as unknown[])
            .map((item) => object(item, "trash item"))
            .find((item) => item.mediaId === mediaId);
        assert(inTrash, "the deleted file is in list_trash");
        assert.ok(
            Date.parse(text(inTrash.deleteAt, "deleteAt")) >
                Date.parse(text(inTrash.trashedAt, "trashedAt")),
        );
        const restored = await client.callTool("restore_media", { mediaId });
        assert.equal(restored.mediaId, mediaId);
        assert.equal(restored.version, 2);
        await checkTotals(png.length, 1);
        const unconfirmedPurge = await client.callToolResult(
            "delete_from_trash",
            { mediaId },
        );
        assert.equal(unconfirmedPurge.isError, true, "confirm is required");
        await deleteForGood({ mediaId });
        pending.delete(mediaId);
        const gone = await client.callToolResult("restore_media", { mediaId });
        assert.equal(
            object(gone.structuredContent, "tool error").code,
            "not_found",
        );
        await checkTotals(0, 0);
        log(
            "PASS delete_media moves to the trash; list_trash, restore_media and delete_from_trash; storage/count totals",
        );

        // Unique paths (issue #306): with uniquePath, group is a folder and
        // group + file name is unique per app among sealed media, ignoring
        // case.
        const folder = `/${group}/Docs`;
        const uploadAt = (at: string, fileName: string) =>
            client.callToolResult("upload_media", {
                fileBase64: png.toString("base64"),
                fileName,
                mimeType: "image/png",
                group: at,
                uniquePath: true,
            });
        const toolErrorOf = (result: JsonObject) => {
            assert.equal(result.isError, true, "expected a tool error");
            const content = object(result.structuredContent, "tool error");
            return {
                code: content.code,
                reason: object(content.details ?? {}, "details").reason,
            };
        };
        const pathed = object(
            (await uploadAt(`${folder}/`, "A.png")).structuredContent,
            "upload_media",
        );
        const pathedId = text(pathed.mediaId, "mediaId");
        pending.add(pathedId);
        assert.equal(pathed.uniquePath, true);
        assert.equal(pathed.group, folder);
        const pathedSealed = await client.callTool("seal_media", {
            mediaId: pathedId,
            confirm: true,
        });
        assert.equal(pathedSealed.uniquePath, true);
        const takenResult = await uploadAt(folder.toLowerCase(), "a.PNG");
        assert.deepEqual(toolErrorOf(takenResult), {
            code: "conflict",
            reason: "path_taken",
        });
        // The conflict names the file at the path (issue #309).
        const takenDetails = object(
            object(takenResult.structuredContent, "tool error").details,
            "details",
        );
        assert.equal(takenDetails.existingMediaId, pathedId);
        assert.equal(takenDetails.existingVersion, 1);
        // A folder group keeps unique paths without uniquePath too.
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("upload_media", {
                    fileBase64: png.toString("base64"),
                    fileName: "A.png",
                    mimeType: "image/png",
                    group: folder,
                }),
            ),
            { code: "conflict", reason: "path_taken" },
        );
        assert.deepEqual(toolErrorOf(await uploadAt(folder, "bad?.png")), {
            code: "validation_failed",
            reason: "invalid_path",
        });
        const drafts: string[] = [];
        for (const fileName of ["B.png", "b.png"]) {
            const draft = object(
                (await uploadAt(folder, fileName)).structuredContent,
                "upload_media",
            );
            drafts.push(text(draft.mediaId, "mediaId"));
            pending.add(drafts[drafts.length - 1]);
        }
        await client.callTool("seal_media", {
            mediaId: drafts[0],
            confirm: true,
        });
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("seal_media", {
                    mediaId: drafts[1],
                    confirm: true,
                }),
            ),
            { code: "conflict", reason: "path_taken" },
        );
        const byFolder = await client.callTool("list_media", {
            folder: folder.toUpperCase(),
        });
        assert.deepEqual(
            (byFolder.mediaItems as JsonObject[])
                .map((item) => String(item.mediaId))
                .sort(),
            [pathedId, drafts[0]].sort(),
            "list_media filtered by folder",
        );
        // Browsing: the folder shows inside its parent, with its files
        // counted, and only its own files are listed in it.
        const parent = `/${group}`;
        const inParent = await client.callTool("list_folders", {
            folder: parent.toUpperCase(),
        });
        assert.deepEqual(
            inParent.folders,
            [{ name: "Docs", path: folder, files: 2, size: png.length * 2 }],
            "list_folders",
        );
        const directlyInParent = await client.callTool("list_media", {
            folder: parent,
            subfolders: false,
        });
        assert.deepEqual(
            directlyInParent.mediaItems,
            [],
            "nothing directly in the parent",
        );
        const directlyInFolder = await client.callTool("list_media", {
            folder,
            subfolders: false,
        });
        assert.equal(
            (directlyInFolder.mediaItems as JsonObject[]).length,
            2,
            "list_media with subfolders false",
        );
        for (const id of [pathedId, ...drafts]) {
            await deleteForGood({
                mediaId: id,
            });
            pending.delete(id);
        }
        await checkTotals(0, 0);
        log(
            "PASS upload_media and seal_media unique paths: kept, taken paths refused, list_media by folder, list_folders and browsing",
        );

        // Replace and update in place (issue #308).
        const swapFolder = `/${group}/Swap`;
        const swapOriginal = object(
            (await uploadAt(swapFolder, "Photo.png")).structuredContent,
            "upload_media",
        );
        const swapId = text(swapOriginal.mediaId, "mediaId");
        pending.add(swapId);
        await client.callTool("seal_media", { mediaId: swapId, confirm: true });
        const nextPng = generatePng(80, 40);
        const replacement = await client.callTool("upload_media", {
            fileBase64: nextPng.toString("base64"),
            fileName: "next.png",
            mimeType: "image/png",
            replaces: swapId,
        });
        const replacementId = text(replacement.mediaId, "mediaId");
        pending.add(replacementId);
        assert.notEqual(replacementId, swapId);
        const swapped = await client.callTool("seal_media", {
            mediaId: replacementId,
            confirm: true,
        });
        assert.equal(swapped.mediaId, swapId);
        assert.equal(swapped.group, swapFolder);
        assert.equal(swapped.originalFileName, "Photo.png");
        if (swapped.mimeType === "image/png") {
            assert.equal(swapped.size, nextPng.length);
            assert.equal(swapped.sha256, sha256(nextPng));
        }
        await deleteForGood({
            mediaId: replacementId,
        });
        pending.delete(replacementId);
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("upload_media", {
                    fileBase64: nextPng.toString("base64"),
                    fileName: "next.png",
                    mimeType: "image/png",
                    replaces: "missing-media",
                }),
            ),
            { code: "not_found", reason: "replace_target_gone" },
        );
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("upload_media", {
                    fileBase64: nextPng.toString("base64"),
                    fileName: "next.jpg",
                    mimeType: "image/png",
                    replaces: swapId,
                }),
            ),
            { code: "validation_failed", reason: "replace_rejected" },
        );
        const scoped = await client.callTool("create_upload_signature", {
            replaces: swapId,
        });
        text(scoped.signature, "signature");
        log("PASS upload_media with replaces keeps the ID and path");

        // Conditional writes (issue #309).
        assert.equal(swapped.version, 2);
        const versionError = (result: JsonObject) => {
            assert.deepEqual(toolErrorOf(result), {
                code: "conflict",
                reason: "version_mismatch",
            });
            return object(
                object(result.structuredContent, "tool error").details,
                "details",
            ).version;
        };
        assert.equal(
            versionError(
                await client.callToolResult("upload_media", {
                    fileBase64: nextPng.toString("base64"),
                    fileName: "next.png",
                    mimeType: "image/png",
                    replaces: swapId,
                    replacesVersion: 1,
                }),
            ),
            2,
        );
        assert.equal(
            versionError(
                await client.callToolResult("update_media", {
                    confirm: true,
                    mediaId: swapId,
                    caption: "x",
                    ifVersion: 1,
                }),
            ),
            2,
        );
        assert.equal(
            versionError(
                await client.callToolResult("delete_media", {
                    mediaId: swapId,
                    confirm: true,
                    ifVersion: 1,
                }),
            ),
            2,
        );
        log(
            "PASS upload_media, update_media and delete_media refuse a stale version",
        );

        const unconfirmedMove = await client.callToolResult("update_media", {
            mediaId: swapId,
            caption: "unconfirmed",
        });
        assert.equal(unconfirmedMove.isError, true);
        const moved = await client.callTool("update_media", {
            confirm: true,
            mediaId: swapId,
            group: `${swapFolder}/Moved`,
            name: "Renamed.png",
            caption: "moved",
            ifVersion: 2,
        });
        assert.equal(moved.mediaId, swapId);
        assert.equal(moved.version, 3);
        assert.equal(moved.group, `${swapFolder}/Moved`);
        assert.equal(moved.originalFileName, "Renamed.png");
        assert.equal(moved.caption, "moved");
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("update_media", {
                    confirm: true,
                    mediaId: swapId,
                    name: "Renamed.jpg",
                }),
            ),
            { code: "validation_failed", reason: "invalid_path" },
        );
        assert.deepEqual(
            toolErrorOf(
                await client.callToolResult("update_media", {
                    confirm: true,
                    mediaId: swapId,
                }),
            ),
            { code: "validation_failed", reason: "nothing_to_update" },
        );
        assert.equal(
            toolErrorOf(
                await client.callToolResult("update_media", {
                    confirm: true,
                    mediaId: "missing-media",
                    caption: "x",
                }),
            ).code,
            "not_found",
        );
        await deleteForGood({
            mediaId: swapId,
            ifVersion: 3,
        });
        pending.delete(swapId);
        await checkTotals(0, 0);
        log(
            "PASS update_media moves, renames and re-captions; errors are typed",
        );

        const deleteWebhookTool = object(
            listedTools.tools.find(
                (tool) => object(tool).name === "delete_webhook",
            ),
            "delete_webhook definition",
        );
        assert(
            object(
                object(deleteWebhookTool.inputSchema, "delete_webhook input")
                    .properties,
                "delete_webhook properties",
            ).confirm,
            "delete_webhook must ask for confirmation",
        );
        await checkWebhooks(webhookClient(), group, log);
    } catch (error) {
        failure = error;
    } finally {
        try {
            await restoreMediaSettings();
        } catch (error) {
            cleanupErrors.push(error);
            log(`CLEANUP failed to restore media settings: ${String(error)}`);
        }
        for (const mediaId of pending) {
            try {
                await deleteForGood({
                    mediaId,
                });
                pending.delete(mediaId);
                log(`CLEANUP deleted ${mediaId}`);
            } catch (error) {
                cleanupErrors.push(error);
                log(`CLEANUP FAILED for ${mediaId}: ${String(error)}`);
            }
        }
        if (uploadAttempted && baseline && baselineCount !== undefined) {
            try {
                assert.deepEqual(
                    await list(group),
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
    if (cleanupErrors.length) {
        throw new AggregateError(
            cleanupErrors,
            "MCP integration cleanup failed",
        );
    }
    log("PASS MediaLit MCP lifecycle; media cleaned up");
}
