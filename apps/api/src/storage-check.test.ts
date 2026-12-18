import { strict as assert } from "node:assert";
import test from "node:test";
import { checkStorage, type StorageCheckDeps } from "./storage-check";

const PUBLIC_BASE = "https://cdn.example.com";
const S3 = "https://s3.example.com";

class SdkError extends Error {
    $metadata: { httpStatusCode?: number };
    constructor(name: string, status?: number, message = name) {
        super(message);
        this.name = name;
        this.$metadata = { httpStatusCode: status };
    }
}

interface Options {
    disableTagging?: boolean;
    missing?: string[];
    /** Throws for tagged uploads, as providers without tagging do. */
    refuseTags?: boolean;
    putError?: { bucket: string; error: unknown };
    deleteError?: unknown;
    /** Serves the private bucket without a signature. */
    privateIsPublic?: boolean;
    /** Answers unsigned private requests with a 200 page, as some CDNs do. */
    unsignedPage?: boolean;
    /** The public address doesn't serve the bucket. */
    publicBroken?: boolean;
}

/** A fake provider: objects in memory, signed URLs carry a query string. */
function setup(options: Options = {}) {
    const objects = new Map<string, string>();
    const calls: string[] = [];
    const deps: StorageCheckDeps = {
        config: {
            privateBucket: "private-bucket",
            publicBucket: "public-bucket",
            publicBaseUrl: `${PUBLIC_BASE}/`,
            pathPrefix: "",
            disableTagging: options.disableTagging ?? false,
            missing: options.missing ?? [],
        },
        put: async ({ bucket, key, body, tagging }) => {
            calls.push(`put ${bucket}${tagging ? " tagged" : ""}`);
            if (options.putError?.bucket === bucket) {
                throw options.putError.error;
            }
            if (tagging && options.refuseTags) {
                throw new SdkError("NotImplemented", 501);
            }
            objects.set(`${bucket}/${key}`, body);
        },
        remove: async ({ bucket, key }) => {
            calls.push(`delete ${bucket}`);
            if (options.deleteError) throw options.deleteError;
            objects.delete(`${bucket}/${key}`);
        },
        signedUrl: async (key) =>
            `${S3}/private-bucket/${key}?X-Amz-Signature=abc`,
        fetch: (async (input: string | URL | Request) => {
            const url = new URL(String(input));
            const key = url.pathname.slice(1);
            let stored: string | undefined;
            if (url.origin === S3) {
                const signed = url.searchParams.has("X-Amz-Signature");
                if (!signed && options.unsignedPage) {
                    return new Response("<html>Sign in</html>");
                }
                if (signed || options.privateIsPublic) {
                    stored = objects.get(key);
                }
            } else if (url.origin === PUBLIC_BASE && !options.publicBroken) {
                stored = objects.get(`public-bucket/${key}`);
            }
            return stored === undefined
                ? new Response(
                      "<Error><Code>AccessDenied</Code><Message>Denied</Message></Error>",
                      { status: 403 },
                  )
                : new Response(stored);
        }) as typeof fetch,
    };
    return { deps, objects, calls };
}

test("passes when both buckets work, and leaves nothing behind", async () => {
    const { deps, objects, calls } = setup();
    const result = await checkStorage(deps);
    assert.deepEqual(result, { ok: true, tagging: "supported", warnings: [] });
    assert.equal(objects.size, 0);
    assert.deepEqual(calls, [
        "put private-bucket tagged",
        "put public-bucket tagged",
        "delete private-bucket",
        "delete public-bucket",
    ]);
});

test("retries without tags when the provider refuses them", async () => {
    const { deps, calls } = setup({ refuseTags: true });
    const result = await checkStorage(deps);
    assert.equal(result.ok, true);
    assert.equal(result.tagging, "unsupported");
    assert.deepEqual(calls.slice(0, 3), [
        "put private-bucket tagged",
        "put private-bucket",
        "put public-bucket",
    ]);
});

test("doesn't try tags when tagging is off", async () => {
    const { deps, calls } = setup({ disableTagging: true });
    const result = await checkStorage(deps);
    assert.equal(result.tagging, "disabled");
    assert.ok(calls.every((call) => !call.includes("tagged")));
});

test("reports missing settings without touching storage", async () => {
    const { deps, calls } = setup({ missing: ["CLOUD_KEY", "CLOUD_SECRET"] });
    const result = await checkStorage(deps);
    assert.equal(result.ok, false);
    assert.equal(result.problem?.code, "missing_config");
    assert.match(result.problem!.message, /CLOUD_KEY, CLOUD_SECRET/);
    assert.deepEqual(calls, []);
});

test("names the cause of a failed upload", async () => {
    const cases: [unknown, string, RegExp][] = [
        [
            new SdkError("NoSuchBucket", 404),
            "no_such_bucket",
            /Create the bucket/,
        ],
        [
            new SdkError("InvalidAccessKeyId", 403),
            "bad_credentials",
            /access key and secret key/,
        ],
        [
            new SdkError("AuthorizationHeaderMalformed", 400),
            "wrong_region",
            /region/,
        ],
        [new SdkError("AccessDenied", 403), "access_denied", /permission/],
        [
            Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), {
                code: "ECONNREFUSED",
            }),
            "endpoint_unreachable",
            /endpoint URL/,
        ],
    ];
    for (const [error, code, hint] of cases) {
        const { deps } = setup({
            putError: { bucket: "private-bucket", error },
        });
        const result = await checkStorage(deps);
        assert.equal(result.problem?.code, code);
        assert.equal(result.problem?.bucket, "private");
        assert.match(
            result.problem!.message,
            /private bucket "private-bucket"/,
        );
        assert.match(result.problem!.message, hint);
    }
});

test("warns when the private bucket is readable without a signature", async () => {
    const { deps } = setup({ privateIsPublic: true });
    const result = await checkStorage(deps);
    assert.equal(result.ok, true);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /without a signed URL/);
});

test("doesn't warn when an unsigned request gets a page instead of the file", async () => {
    const { deps } = setup({ unsignedPage: true });
    const result = await checkStorage(deps);
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings, []);
});

test("fails when the public address doesn't serve the public bucket, and cleans up", async () => {
    const { deps, objects } = setup({ publicBroken: true });
    const result = await checkStorage(deps);
    assert.equal(result.ok, false);
    assert.equal(result.problem?.code, "public_download_failed");
    assert.match(
        result.problem!.message,
        /https:\/\/cdn\.example\.com\/medialit-storage-check\/.+\.txt \(403 AccessDenied Denied\)/,
    );
    assert.equal(objects.size, 0);
});

test("a failed public upload still removes the private test file", async () => {
    const { deps, objects, calls } = setup({
        putError: {
            bucket: "public-bucket",
            error: new SdkError("NoSuchBucket", 404),
        },
    });
    const result = await checkStorage(deps);
    assert.equal(result.problem?.code, "no_such_bucket");
    assert.equal(result.problem?.bucket, "public");
    assert.deepEqual(calls.slice(-1), ["delete private-bucket"]);
    assert.equal(objects.size, 0);
});

test("reports a failed delete only when nothing failed before it", async () => {
    const denied = new SdkError("AccessDenied", 403);
    const onlyDelete = await checkStorage(setup({ deleteError: denied }).deps);
    assert.equal(onlyDelete.problem?.code, "delete_failed");
    assert.match(onlyDelete.problem!.message, /needs that permission/);

    const earlier = await checkStorage(
        setup({ deleteError: denied, publicBroken: true }).deps,
    );
    assert.equal(earlier.problem?.code, "public_download_failed");
});

test("puts test files under the path prefix", async () => {
    const { deps } = setup();
    deps.config.pathPrefix = "tenant-a";
    const keys: string[] = [];
    const put = deps.put;
    deps.put = async (params) => {
        keys.push(params.key);
        await put(params);
    };
    const result = await checkStorage(deps);
    assert.equal(result.ok, true);
    assert.match(keys[0], /^tenant-a\/medialit-storage-check\//);
});
