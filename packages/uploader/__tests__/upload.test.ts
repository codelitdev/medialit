import { describe, test, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uploadFile, MediaLitUploadError, UploadAbortedError } from "../src";
import { DEFAULT_CHUNK_SIZE, shouldRetryUpload } from "../src/upload";

// tus-js-client's Node build reads Buffers, not Blobs.
const fileOf = (text: string) => Buffer.from(text) as unknown as Blob;

const media = {
    mediaId: "m1",
    originalFileName: "hello.txt",
    mimeType: "text/plain",
    size: 5,
    access: "private",
    file: "https://cdn.test/m1",
    thumbnail: "",
};

interface FakeServer {
    endpoint: string;
    requests: { method: string; headers: http.IncomingHttpHeaders }[];
    rejectCreate?: { status: number; body: string };
    /** Answer the next N PATCH requests with this status, storing nothing. */
    failPatches?: { status: number; times: number };
    /** Never answer the next N PATCH requests, as a hung connection. */
    hangPatches?: number;
    /** Wait this long before answering each PATCH. */
    patchDelayMs?: number;
    omitMedia?: boolean;
    close(): Promise<void>;
}

// Speaks the parts of tus that MediaLit's /media/create/resumable route uses.
async function startFakeMediaLit(): Promise<FakeServer> {
    const state: Omit<FakeServer, "endpoint" | "close"> = { requests: [] };
    const uploads = new Map<string, { length: number; offset: number }>();
    let nextId = 1;

    const server = http.createServer((req, res) => {
        state.requests.push({ method: req.method!, headers: req.headers });
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            res.setHeader("Tus-Resumable", "1.0.0");
            if (req.method === "POST") {
                if (state.rejectCreate) {
                    res.writeHead(state.rejectCreate.status);
                    return res.end(state.rejectCreate.body);
                }
                const id = String(nextId++);
                uploads.set(id, {
                    length: Number(req.headers["upload-length"]),
                    offset: 0,
                });
                res.writeHead(201, {
                    Location: `/media/create/resumable/${id}`,
                });
                return res.end();
            }
            const id = req.url!.split("/").pop()!;
            const upload = uploads.get(id);
            if (!upload) {
                res.writeHead(404);
                return res.end();
            }
            if (req.method === "HEAD") {
                res.writeHead(200, {
                    "Upload-Offset": upload.offset,
                    "Upload-Length": upload.length,
                });
                return res.end();
            }
            if (state.hangPatches) {
                state.hangPatches--;
                return;
            }
            if (state.failPatches && state.failPatches.times > 0) {
                state.failPatches.times--;
                res.writeHead(state.failPatches.status);
                return res.end();
            }
            upload.offset += Buffer.concat(chunks).length;
            const headers: http.OutgoingHttpHeaders = {
                "Upload-Offset": upload.offset,
            };
            if (upload.offset === upload.length && !state.omitMedia) {
                headers.media = JSON.stringify(media);
            }
            setTimeout(() => {
                res.writeHead(204, headers);
                res.end();
            }, state.patchDelayMs ?? 0);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;

    return Object.assign(state, {
        endpoint: `http://127.0.0.1:${port}`,
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections();
                server.close(() => resolve());
            }),
    });
}

function decodeMetadata(header: string | string[] | undefined) {
    return Object.fromEntries(
        String(header)
            .split(",")
            .map((pair) => {
                const [key, value = ""] = pair.split(" ");
                return [key, Buffer.from(value, "base64").toString()];
            }),
    );
}

describe("uploadFile", () => {
    let server: FakeServer;
    const signature = () => ({
        getSignature: async () => ({
            signature: "sig-123",
            endpoint: server.endpoint,
        }),
    });

    before(async () => {
        server = await startFakeMediaLit();
    });
    after(() => server.close());
    beforeEach(() => {
        server.requests.length = 0;
        server.rejectCreate = undefined;
        server.omitMedia = false;
        server.hangPatches = 0;
        server.patchDelayMs = 0;
    });

    test("uploads with the signature and resolves the media", async () => {
        const progress: number[] = [];
        const result = await uploadFile(fileOf("hello"), {
            ...signature(),
            fileName: "hello.txt",
            access: "public",
            caption: "hi",
            resume: false,
            onProgress: (p) => progress.push(p.percentage),
        });

        assert.deepStrictEqual(result, media);
        const create = server.requests.find((r) => r.method === "POST")!;
        assert.strictEqual(create.headers["x-medialit-signature"], "sig-123");
        assert.deepStrictEqual(
            decodeMetadata(create.headers["upload-metadata"]),
            {
                fileName: "hello.txt",
                mimeType: "application/octet-stream",
                access: "public",
                caption: "hi",
            },
        );
        assert.strictEqual(progress.at(-1), 100);
    });

    test("uploads a Node.js file stream with a MIME type", async () => {
        const dir = await mkdtemp(join(tmpdir(), "medialit-"));
        const path = join(dir, "notes.txt");
        await writeFile(path, "hello");
        try {
            const result = await uploadFile(createReadStream(path), {
                ...signature(),
                fileName: "notes.txt",
                mimeType: "text/plain",
                chunkSize: 2,
                resume: false,
            });
            assert.deepStrictEqual(result, media);
            const create = server.requests.find((r) => r.method === "POST")!;
            assert.strictEqual(
                decodeMetadata(create.headers["upload-metadata"]).mimeType,
                "text/plain",
            );
        } finally {
            await rm(dir, { recursive: true });
        }
    });

    test("sends the file in chunks when chunkSize is set", async () => {
        await uploadFile(fileOf("hello"), {
            ...signature(),
            fileName: "hello.txt",
            chunkSize: 2,
            resume: false,
        });
        const patches = server.requests.filter((r) => r.method === "PATCH");
        assert.strictEqual(patches.length, 3);
    });

    test("sends a big file in default-size chunks", async () => {
        const big = Buffer.alloc(DEFAULT_CHUNK_SIZE + 1024) as unknown as Blob;
        await uploadFile(big, {
            ...signature(),
            fileName: "big.bin",
            resume: false,
        });
        const patches = server.requests.filter((r) => r.method === "PATCH");
        assert.strictEqual(patches.length, 2);
    });

    test("retries a chunk the server timed out (408) and finishes", async () => {
        server.failPatches = { status: 408, times: 1 };
        const result = await uploadFile(fileOf("hello"), {
            ...signature(),
            fileName: "hello.txt",
            retryDelays: [0, 0],
            resume: false,
        });
        assert.deepStrictEqual(result, media);
        const patches = server.requests.filter((r) => r.method === "PATCH");
        assert.strictEqual(patches.length, 2);
    });

    test("fails a stalled upload like a lost connection, instead of waiting forever", async () => {
        server.hangPatches = 1;
        const started = Date.now();
        await assert.rejects(
            uploadFile(Buffer.from("hello"), {
                ...signature(),
                fileName: "stuck.txt",
                stallTimeoutMs: 200,
            }),
            (err: MediaLitUploadError) => {
                assert.ok(err instanceof MediaLitUploadError);
                assert.match(err.message, /stalled/);
                // No status: callers treat it as a network error and retry.
                assert.equal(err.status, undefined);
                return true;
            },
        );
        assert.ok(Date.now() - started < 2000);
    });

    test("a slow upload that keeps moving is not a stall", async () => {
        server.patchDelayMs = 150;
        const result = await uploadFile(Buffer.alloc(40, 1), {
            ...signature(),
            fileName: "slow.bin",
            chunkSize: 10,
            stallTimeoutMs: 400,
        });
        assert.equal(result.mediaId, media.mediaId);
        const patches = server.requests.filter((r) => r.method === "PATCH");
        assert.equal(patches.length, 4); // 600 ms in all, more than the timeout
    });

    test("does not retry a refused chunk (403)", async () => {
        server.failPatches = { status: 403, times: 1 };
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                retryDelays: [0, 0],
                resume: false,
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError && err.status === 403,
        );
        const patches = server.requests.filter((r) => r.method === "PATCH");
        assert.strictEqual(patches.length, 1);
    });

    test("resumes from a urlStorage, as in React Native, and forgets the upload once done", async () => {
        const kept = new Map<string, { fingerprint: string; upload: object }>();
        let nextKey = 1;
        const urlStorage = {
            findAllUploads: async () =>
                [...kept].map(([key, v]) => ({
                    ...v.upload,
                    urlStorageKey: key,
                })),
            findUploadsByFingerprint: async (fingerprint: string) =>
                [...kept]
                    .filter(([, v]) => v.fingerprint === fingerprint)
                    .map(([key, v]) => ({ ...v.upload, urlStorageKey: key })),
            removeUpload: async (key: string) => {
                kept.delete(key);
            },
            addUpload: async (fingerprint: string, upload: object) => {
                const key = String(nextKey++);
                kept.set(key, { fingerprint, upload });
                return key;
            },
        };
        const options = {
            ...signature(),
            fileName: "hello.txt",
            retryDelays: [],
            urlStorage: urlStorage as never,
            fingerprint: async () => "phone-video-1",
        };

        server.failPatches = { status: 403, times: 1 };
        await assert.rejects(uploadFile(fileOf("hello"), options));
        assert.strictEqual(kept.size, 1);

        server.requests.length = 0;
        const result = await uploadFile(fileOf("hello"), options);
        assert.deepStrictEqual(result, media);
        const methods = server.requests.map((r) => r.method);
        assert.ok(!methods.includes("POST"), "resumed, not started again");
        assert.ok(methods.includes("HEAD"));
        assert.strictEqual(kept.size, 0);
    });

    test("asks for a unique path and fails at once when it is taken", async () => {
        const taken =
            'A file already exists at path "/a/hello.txt" in this app. Delete it first or upload to another path.';
        server.rejectCreate = { status: 409, body: taken };
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                uniquePath: true,
                // Would retry three times if a 409 here were retryable.
                retryDelays: [0, 0, 0],
                resume: false,
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError &&
                err.status === 409 &&
                err.message === taken,
        );
        const creates = server.requests.filter((r) => r.method === "POST");
        assert.strictEqual(creates.length, 1);
        assert.strictEqual(
            decodeMetadata(creates[0].headers["upload-metadata"]).uniquePath,
            "true",
        );
    });

    test("sends replaces, and fails at once when the file isn't there", async () => {
        const gone = "The media to replace was not found: m1";
        server.rejectCreate = { status: 404, body: gone };
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                replaces: "m1",
                retryDelays: [0, 0, 0],
                resume: false,
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError &&
                err.status === 404 &&
                err.message === gone,
        );
        const creates = server.requests.filter((r) => r.method === "POST");
        assert.strictEqual(creates.length, 1);
        assert.strictEqual(
            decodeMetadata(creates[0].headers["upload-metadata"]).replaces,
            "m1",
        );
    });

    test("sends replacesVersion, and fails at once on a stale version", async () => {
        const stale = "The media m1 has changed: it is at version 3";
        server.rejectCreate = { status: 412, body: stale };
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                replaces: "m1",
                replacesVersion: 2,
                retryDelays: [0, 0, 0],
                resume: false,
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError &&
                err.status === 412 &&
                err.message === stale,
        );
        const creates = server.requests.filter((r) => r.method === "POST");
        assert.strictEqual(creates.length, 1);
        assert.strictEqual(
            decodeMetadata(creates[0].headers["upload-metadata"])
                .replacesVersion,
            "2",
        );
    });

    test("refuses replacesVersion without replaces", async () => {
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                replacesVersion: 2,
            }),
            /needs replaces/,
        );
    });

    test("rejects with MediaLit's message when it refuses the upload", async () => {
        server.rejectCreate = { status: 403, body: "File size exceeds limit" };
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                retryDelays: [],
                resume: false,
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError &&
                err.status === 403 &&
                err.message === "File size exceeds limit",
        );
    });

    test("rejects when MediaLit does not return the media", async () => {
        server.omitMedia = true;
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                ...signature(),
                fileName: "hello.txt",
                resume: false,
            }),
            /did not return the media/,
        );
    });

    test("rejects with UploadAbortedError when aborted", async () => {
        const controller = new AbortController();
        const pending = uploadFile(fileOf("hello"), {
            getSignature: async () => {
                controller.abort();
                return { signature: "sig", endpoint: server.endpoint };
            },
            fileName: "hello.txt",
            signal: controller.signal,
        });
        await assert.rejects(pending, UploadAbortedError);
        assert.strictEqual(server.requests.length, 0);
    });

    test("requires a file name for a Blob", async () => {
        await assert.rejects(
            uploadFile(fileOf("hello"), signature()),
            /Pass fileName/,
        );
    });
});

describe("signature endpoint", () => {
    const realFetch = global.fetch;
    after(() => {
        global.fetch = realFetch;
    });

    test("POSTs to the endpoint and surfaces its error", async () => {
        const calls: [string, RequestInit][] = [];
        global.fetch = (async (url: string, init: RequestInit) => {
            calls.push([url, init]);
            return new Response(JSON.stringify({ error: "Unauthorized" }), {
                status: 401,
            });
        }) as typeof fetch;

        await assert.rejects(
            uploadFile(fileOf("hello"), {
                signatureEndpoint: "/api/medialit/signature",
                fileName: "hello.txt",
            }),
            (err: unknown) =>
                err instanceof MediaLitUploadError &&
                err.status === 401 &&
                err.message === "Unauthorized",
        );
        assert.strictEqual(calls[0][0], "/api/medialit/signature");
        assert.strictEqual(calls[0][1].method, "POST");
    });

    test("rejects a response without a signature", async () => {
        global.fetch = (async () =>
            new Response(JSON.stringify({ endpoint: "x" }))) as typeof fetch;
        await assert.rejects(
            uploadFile(fileOf("hello"), {
                signatureEndpoint: "/sig",
                fileName: "hello.txt",
            }),
            /must include signature and endpoint/,
        );
    });

    test("requires a way to get a signature", async () => {
        await assert.rejects(
            uploadFile(fileOf("hello"), { fileName: "hello.txt" }),
            /signatureEndpoint or getSignature/,
        );
    });
});

describe("shouldRetryUpload", () => {
    const withStatus = (status: number) => ({
        originalResponse: { getStatus: () => status },
    });

    test("retries network errors, timeouts, rate limits and server errors", () => {
        assert.strictEqual(shouldRetryUpload({}), true);
        for (const status of [408, 409, 423, 429, 500, 502, 503]) {
            assert.strictEqual(shouldRetryUpload(withStatus(status)), true);
        }
    });

    test("retries an offset conflict but not a taken path", () => {
        const conflict = (method: string) => ({
            originalRequest: { getMethod: () => method },
            originalResponse: { getStatus: () => 409 },
        });
        assert.strictEqual(shouldRetryUpload(conflict("PATCH")), true);
        assert.strictEqual(shouldRetryUpload(conflict("POST")), false);
    });

    test("does not retry other client errors", () => {
        for (const status of [400, 401, 403, 404, 413]) {
            assert.strictEqual(shouldRetryUpload(withStatus(status)), false);
        }
    });
});
