import { describe, test, mock, beforeEach } from "node:test";
import assert from "node:assert";
import {
    CursorExpiredError,
    MediaLit,
    MediaLitRequestError,
    PreconditionFailedError,
} from "../src";
import { Readable } from "stream";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Media } from "@medialit/models";

describe("MediaLit", () => {
    const mockApiKey = "test-api-key";
    const mockEndpoint = "https://test-api.medialit.cloud";

    // Mock window and document to simulate browser environment
    const mockBrowserGlobals = () => {
        (global as any).window = {};
        (global as any).document = {};
    };

    const cleanupBrowserGlobals = () => {
        delete (global as any).window;
        delete (global as any).document;
    };

    beforeEach(() => {
        cleanupBrowserGlobals();
        mock.restoreAll();
    });

    describe("constructor", () => {
        test("should throw error when running in browser environment", () => {
            mockBrowserGlobals();
            assert.throws(() => {
                new MediaLit({ apiKey: mockApiKey });
            }, /MediaLit SDK is only meant to be used in a server-side Node.js environment/);
            cleanupBrowserGlobals();
        });

        test("should throw error when API key is not provided", () => {
            assert.throws(() => {
                new MediaLit({});
            }, /API Key is required/);
        });

        test("should send an access token instead of an API key", async () => {
            const previous = process.env.MEDIALIT_API_KEY;
            delete process.env.MEDIALIT_API_KEY;
            try {
                const fetchMock = mock.fn(
                    async () =>
                        ({
                            ok: true,
                            json: async () => ({ count: 3 }),
                        }) as Response,
                );
                global.fetch = fetchMock;
                const client = new MediaLit({ accessToken: "token-1" });
                assert.strictEqual(await client.getCount(), 3);
                const [, init] = fetchMock.mock.calls[0]
                    .arguments as unknown as [string, RequestInit];
                const headers = init.headers as Record<string, string>;
                assert.strictEqual(headers.authorization, "Bearer token-1");
                assert.strictEqual(headers["x-medialit-apikey"], undefined);
            } finally {
                if (previous !== undefined)
                    process.env.MEDIALIT_API_KEY = previous;
            }
        });

        test("should initialize with provided config", () => {
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            assert.strictEqual((client as any).apiKey, mockApiKey);
            assert.strictEqual((client as any).endpoint, mockEndpoint);
        });
    });

    describe("upload", () => {
        test("should upload file from path successfully", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const mockResponse: Media = {
                mediaId: "test-id",
                fileName: "test.txt",
                originalFileName: "test.txt",
                mimeType: "text/plain",
                size: 12,
                thumbnailGenerated: false,
                accessControl: "private",
            };

            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        json: async () => mockResponse,
                    }) as Response,
            );

            global.fetch = fetchMock;

            const dir = await mkdtemp(join(tmpdir(), "medialit-"));
            const path = join(dir, "test.txt");
            await writeFile(path, "test content");
            try {
                const result = await client.upload(path, { access: "public" });
                assert.deepStrictEqual(result, mockResponse);
                assert.strictEqual(fetchMock.mock.calls.length, 1);

                // Node's fetch only sends its own FormData.
                const [, init] = fetchMock.mock.calls[0]
                    .arguments as unknown as [string, RequestInit];
                assert.ok(init.body instanceof FormData);
                const file = init.body.get("file") as File;
                assert.strictEqual(file.name, "test.txt");
                assert.strictEqual(file.type, "text/plain");
                assert.strictEqual(await file.text(), "test content");
                assert.strictEqual(init.body.get("access"), "public");
            } finally {
                await rm(dir, { recursive: true });
            }
        });

        test("should use the given file name and type", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const fetchMock = mock.fn(
                async () => ({ ok: true, json: async () => ({}) }) as Response,
            );
            global.fetch = fetchMock;

            await client.upload(Buffer.from("x"), { fileName: "photo.png" });
            await client.upload(Buffer.from("x"), {
                fileName: "data",
                mimeType: "application/json",
            });

            const files = fetchMock.mock.calls.map(
                (call) =>
                    (
                        (call.arguments as unknown as [string, RequestInit])[1]
                            .body as FormData
                    ).get("file") as File,
            );
            assert.strictEqual(files[0].name, "photo.png");
            assert.strictEqual(files[0].type, "image/png");
            assert.strictEqual(files[1].type, "application/json");
        });

        test("should upload buffer successfully", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const buffer = Buffer.from("test content");
            const mockResponse: Media = {
                mediaId: "test-id",
                fileName: "buffer",
                originalFileName: "buffer",
                mimeType: "application/octet-stream",
                size: 12,
                thumbnailGenerated: false,
                accessControl: "private",
            };

            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        json: async () => mockResponse,
                    }) as Response,
            );

            global.fetch = fetchMock;

            const result = await client.upload(buffer);
            assert.deepStrictEqual(result, mockResponse);
            assert.strictEqual(fetchMock.mock.calls.length, 1);
        });

        test("should upload stream successfully", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const stream = new Readable();
            stream.push("test content");
            stream.push(null);

            const mockResponse: Media = {
                mediaId: "test-id",
                fileName: "stream",
                originalFileName: "stream",
                mimeType: "application/octet-stream",
                size: 12,
                thumbnailGenerated: false,
                accessControl: "private",
            };

            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        json: async () => mockResponse,
                    }) as Response,
            );

            global.fetch = fetchMock;

            const result = await client.upload(stream);
            assert.deepStrictEqual(result, mockResponse);
            assert.strictEqual(fetchMock.mock.calls.length, 1);
        });
    });

    describe("media IDs", () => {
        test("rejects IDs that would change the request path", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const fetchMock = mock.fn(
                async () => ({ ok: true, json: async () => ({}) }) as Response,
            );
            global.fetch = fetchMock;

            for (const id of [
                "../signature/create",
                "..",
                "a/b",
                "a?b=1",
                "a#b",
                "%2e%2e",
                "",
            ]) {
                await assert.rejects(client.get(id), /Invalid media ID/);
                await assert.rejects(client.seal(id), /Invalid media ID/);
                await assert.rejects(client.delete(id), /Invalid media ID/);
            }
            assert.strictEqual(fetchMock.mock.calls.length, 0);

            await client.get("Q3VOkZySgoU9vD-nK4qVb7M4dl9Yv5_TdRI836gP");
            assert.strictEqual(
                (fetchMock.mock.calls[0].arguments as unknown as [string])[0],
                "https://api.medialit.cloud/media/get/Q3VOkZySgoU9vD-nK4qVb7M4dl9Yv5_TdRI836gP",
            );
        });
    });

    describe("list", () => {
        test("should list media with filters successfully", async () => {
            const client = new MediaLit({ apiKey: mockApiKey });
            const mockResponse = [
                {
                    mediaId: "test-id",
                    fileName: "test.jpg",
                    originalFileName: "test.jpg",
                    mimeType: "image/jpeg",
                    size: 1024,
                    thumbnailGenerated: true,
                    accessControl: "public",
                    group: "images",
                },
            ];

            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        json: async () => mockResponse,
                    }) as Response,
            );

            global.fetch = fetchMock;

            const result = await client.list(2, 5, {
                access: "public",
                group: "images",
            });
            assert.deepStrictEqual(result, mockResponse);
            assert.strictEqual(fetchMock.mock.calls.length, 1);

            // The API reads paging and filters from the body.
            const [url, init] = fetchMock.mock.calls[0]
                .arguments as unknown as [string, RequestInit];
            assert.ok(url.endsWith("/media/get"));
            assert.deepStrictEqual(JSON.parse(init.body as string), {
                page: 2,
                limit: 5,
                access: "public",
                group: "images",
            });
        });
    });

    describe("changes", () => {
        test("posts the cursor and returns the page", async () => {
            const page = {
                changes: [
                    {
                        type: "delete",
                        mediaId: "m1",
                        originalFileName: "a.png",
                        deletedAt: "2026-01-01T00:00:00.000Z",
                    },
                ],
                cursor: "next",
                hasMore: false,
            };
            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        status: 200,
                        json: async () => page,
                    }) as Response,
            );
            global.fetch = fetchMock;

            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            const result = await client.changes({
                cursor: "abc",
                folder: "/photos",
            });
            assert.deepStrictEqual(result, page);
            const [url, init] = fetchMock.mock.calls[0]
                .arguments as unknown as [string, RequestInit];
            assert.ok(url.endsWith("/media/changes"));
            assert.strictEqual(init.method, "POST");
            assert.deepStrictEqual(JSON.parse(init.body as string), {
                cursor: "abc",
                folder: "/photos",
            });
        });

        test("an expired cursor throws CursorExpiredError", async () => {
            global.fetch = mock.fn(
                async () =>
                    ({
                        ok: false,
                        status: 410,
                        json: async () => ({
                            error: "cursor_expired",
                            message: "too old",
                        }),
                    }) as Response,
            );
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            await assert.rejects(
                client.changes({ cursor: "old" }),
                (err: Error) =>
                    err instanceof CursorExpiredError &&
                    err.message === "too old",
            );
        });
    });

    describe("replace and update", () => {
        test("replace uploads with replaces, then seals the upload", async () => {
            const calls: Array<[string, RequestInit]> = [];
            global.fetch = mock.fn(async (url: string, init: RequestInit) => {
                calls.push([url, init]);
                return {
                    ok: true,
                    status: 200,
                    json: async () =>
                        url.endsWith("/media/create")
                            ? { mediaId: "upload1" }
                            : { mediaId: "m1" },
                } as Response;
            }) as any;
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            const media = await client.replace("m1", Buffer.from("new"), {
                fileName: "a.png",
            });
            assert.strictEqual(media.mediaId, "m1");
            assert.ok(calls[0][0].endsWith("/media/create"));
            const form = calls[0][1].body as FormData;
            assert.strictEqual(form.get("replaces"), "m1");
            assert.strictEqual(form.get("access"), null);
            assert.ok(calls[1][0].endsWith("/media/seal/upload1"));
        });

        test("replace refuses a bad media ID before any request", async () => {
            const fetchMock = mock.fn();
            global.fetch = fetchMock as any;
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            await assert.rejects(
                client.replace("../x", Buffer.from("new")),
                /Invalid media ID/,
            );
            assert.strictEqual(fetchMock.mock.callCount(), 0);
        });

        test("update sends a PATCH with the changes", async () => {
            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        status: 200,
                        json: async () => ({ mediaId: "m1" }),
                    }) as Response,
            );
            global.fetch = fetchMock;
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });
            await client.update("m1", { group: "/b", caption: null });
            const [url, init] = fetchMock.mock.calls[0]
                .arguments as unknown as [string, RequestInit];
            assert.strictEqual(url, `${mockEndpoint}/media/m1`);
            assert.strictEqual(init.method, "PATCH");
            assert.deepStrictEqual(JSON.parse(init.body as string), {
                group: "/b",
                caption: null,
            });
        });
    });

    describe("conditional writes", () => {
        function respond(status: number, body: unknown) {
            const calls: Array<[string, RequestInit]> = [];
            global.fetch = mock.fn(async (url: string, init: RequestInit) => {
                calls.push([url, init]);
                return {
                    ok: status < 400,
                    status,
                    json: async () => body,
                } as Response;
            }) as any;
            return calls;
        }
        const client = () =>
            new MediaLit({ apiKey: mockApiKey, endpoint: mockEndpoint });

        test("update and delete send If-Match", async () => {
            const calls = respond(200, { mediaId: "m1" });
            await client().update("m1", { caption: "x" }, { ifVersion: 3 });
            await client().delete("m1", { ifVersion: "*" });
            await client().delete("m1");
            const header = (i: number) =>
                (calls[i][1].headers as Record<string, string>)["if-match"];
            assert.strictEqual(header(0), '"3"');
            assert.strictEqual(header(1), "*");
            assert.strictEqual(header(2), undefined);
        });

        test("a 412 throws PreconditionFailedError with the version", async () => {
            respond(412, { error: "changed", version: 4 });
            await assert.rejects(
                client().update("m1", { caption: "x" }, { ifVersion: 3 }),
                (err: unknown) =>
                    err instanceof PreconditionFailedError &&
                    err.version === 4 &&
                    err.message === "changed",
            );
            respond(412, { error: "gone", version: null });
            await assert.rejects(
                client().delete("m1", { ifVersion: 3 }),
                (err: unknown) =>
                    err instanceof PreconditionFailedError &&
                    err.version === null,
            );
        });

        test("a failed request throws MediaLitRequestError with the status", async () => {
            respond(404, { error: "Media not found" });
            await assert.rejects(
                client().get("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.status === 404 &&
                    err.message === "Media not found",
            );
            await assert.rejects(
                client().delete("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError && err.status === 404,
            );
            await assert.rejects(
                client().seal("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError && err.status === 404,
            );
        });

        test("a failure reads `message` when the body has no `error`", async () => {
            respond(403, { message: "Not allowed" });
            await assert.rejects(
                client().getSignature(),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.status === 403 &&
                    err.message === "Not allowed",
            );
        });

        test("a failure without a JSON body keeps the status", async () => {
            global.fetch = mock.fn(
                async () =>
                    ({
                        ok: false,
                        status: 502,
                        json: async () => {
                            throw new SyntaxError("Unexpected token <");
                        },
                    }) as unknown as Response,
            ) as any;
            await assert.rejects(
                client().get("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.status === 502 &&
                    err.message === "Failed to get media",
            );
        });

        test("a failure carries Retry-After in seconds", async () => {
            const respondWith = (status: number, headers: HeadersInit) => {
                global.fetch = mock.fn(
                    async () =>
                        new Response(JSON.stringify({ error: "slow down" }), {
                            status,
                            headers,
                        }),
                ) as any;
            };
            respondWith(429, { "retry-after": "23" });
            await assert.rejects(
                client().get("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.status === 429 &&
                    err.retryAfterSeconds === 23,
            );
            respondWith(503, {
                "retry-after": new Date(Date.now() + 5_000).toUTCString(),
            });
            await assert.rejects(
                client().seal("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.retryAfterSeconds !== null &&
                    err.retryAfterSeconds >= 3 &&
                    err.retryAfterSeconds <= 6,
            );
            respondWith(500, {});
            await assert.rejects(
                client().get("m1"),
                (err: unknown) =>
                    err instanceof MediaLitRequestError &&
                    err.retryAfterSeconds === null,
            );
        });

        test("the specific errors are MediaLitRequestErrors", async () => {
            respond(412, { error: "changed", version: 4 });
            await assert.rejects(
                client().delete("m1", { ifVersion: 3 }),
                (err: unknown) =>
                    err instanceof MediaLitRequestError && err.status === 412,
            );
            assert.strictEqual(new CursorExpiredError().status, 410);
            assert.ok(new CursorExpiredError() instanceof MediaLitRequestError);
        });

        test("replace sends replacesVersion", async () => {
            const calls = respond(200, { mediaId: "upload1" });
            await client().replace("m1", Buffer.from("new"), {
                fileName: "a.png",
                ifVersion: 2,
            });
            const form = calls[0][1].body as FormData;
            assert.strictEqual(form.get("replacesVersion"), "2");
        });

        test("refuses a bad version before any request", async () => {
            const calls = respond(200, {});
            await assert.rejects(
                client().update("m1", {}, { ifVersion: 0 }),
                /ifVersion/,
            );
            await assert.rejects(
                client().upload(Buffer.from("x"), {
                    fileName: "a.png",
                    replacesVersion: 2,
                }),
                /needs replaces/,
            );
            assert.strictEqual(calls.length, 0);
        });
    });

    describe("webhooks", () => {
        test("each method posts to its /settings/webhooks route", async () => {
            const endpoint = {
                id: "wh_1",
                url: "https://example.com/hooks",
                events: ["media.processing.ready"],
                enabled: true,
                secretHint: "…_abc",
                secret: "whsec_abc",
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
            };
            const responses: unknown[] = [
                endpoint,
                { endpoints: [endpoint] },
                { ...endpoint, enabled: false },
                { result: "failed", error: "timeout" },
                { id: "wh_1", secret: "whsec_abc" },
                { message: "success" },
            ];
            const fetchMock = mock.fn(
                async () =>
                    ({
                        ok: true,
                        json: async () => responses.shift(),
                    }) as Response,
            );
            global.fetch = fetchMock;
            const client = new MediaLit({
                apiKey: mockApiKey,
                endpoint: mockEndpoint,
            });

            assert.deepStrictEqual(
                await client.createWebhook({
                    url: endpoint.url,
                    events: ["media.processing.ready"],
                }),
                endpoint,
            );
            assert.deepStrictEqual(await client.listWebhooks(), [endpoint]);
            assert.strictEqual(
                (await client.updateWebhook("wh_1", { enabled: false }))
                    .enabled,
                false,
            );
            assert.deepStrictEqual(await client.testWebhook("wh_1"), {
                result: "failed",
                error: "timeout",
            });
            assert.strictEqual(
                await client.revealWebhookSecret("wh_1"),
                "whsec_abc",
            );
            await client.deleteWebhook("wh_1");

            const calls = fetchMock.mock.calls.map((call) => {
                const [url, init] = call.arguments as unknown as [
                    string,
                    RequestInit,
                ];
                return [
                    url.replace(mockEndpoint, ""),
                    init.method,
                    JSON.parse(init.body as string),
                ];
            });
            assert.deepStrictEqual(calls, [
                [
                    "/settings/webhooks/create",
                    "POST",
                    {
                        url: endpoint.url,
                        events: ["media.processing.ready"],
                    },
                ],
                ["/settings/webhooks/get", "POST", {}],
                [
                    "/settings/webhooks/update",
                    "POST",
                    { enabled: false, id: "wh_1" },
                ],
                ["/settings/webhooks/test", "POST", { id: "wh_1" }],
                ["/settings/webhooks/secret", "POST", { id: "wh_1" }],
                ["/settings/webhooks/delete", "POST", { id: "wh_1" }],
            ]);
        });

        test("an error response throws its message", async () => {
            global.fetch = mock.fn(
                async () =>
                    ({
                        ok: false,
                        json: async () => ({ error: "url must use https" }),
                    }) as Response,
            );
            const client = new MediaLit({ apiKey: mockApiKey });
            await assert.rejects(
                client.createWebhook({ url: "http://example.com" }),
                /url must use https/,
            );
        });
    });
    describe("trash", () => {
        function respond(status: number, body: unknown) {
            const calls: Array<[string, RequestInit]> = [];
            global.fetch = mock.fn(async (url: string, init: RequestInit) => {
                calls.push([url, init]);
                return {
                    ok: status < 400,
                    status,
                    json: async () => body,
                } as Response;
            }) as any;
            return calls;
        }
        const client = () =>
            new MediaLit({ apiKey: mockApiKey, endpoint: mockEndpoint });

        test("lists, restores, deletes from and empties the trash", async () => {
            const calls = respond(200, { items: [], total: 0, size: 0 });
            assert.deepStrictEqual(await client().listTrash(2, 5), {
                items: [],
                total: 0,
                size: 0,
            });
            await client().restore("m1");
            await client().deleteFromTrash("m1");
            await client().emptyTrash();
            assert.deepStrictEqual(
                calls.map(([url, init]) => `${init.method} ${url}`),
                [
                    `POST ${mockEndpoint}/media/trash`,
                    `POST ${mockEndpoint}/media/trash/restore/m1`,
                    `DELETE ${mockEndpoint}/media/trash/delete/m1`,
                    `DELETE ${mockEndpoint}/media/trash`,
                ],
            );
            assert.deepStrictEqual(JSON.parse(calls[0][1].body as string), {
                page: 2,
                limit: 5,
            });
        });

        test("refuses bad media IDs and reports failures", async () => {
            respond(409, { error: "A file already exists at path" });
            await assert.rejects(
                client().restore("../x"),
                /Invalid media ID|media ID/i,
            );
            await assert.rejects(
                client().restore("m1"),
                /A file already exists at path/,
            );
        });
    });
});
