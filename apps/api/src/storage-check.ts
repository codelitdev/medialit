/**
 * Checks that the configured buckets do what MediaLit needs, with a small
 * test object in each: an upload (tagged, as MediaLit tags its objects), a
 * signed download from the private bucket, an anonymous download from the
 * public bucket at the URL MediaLit gives out for public files, and a
 * delete. Run it with `bun apps/api/scripts/check-storage.ts`.
 */
import { randomUUID } from "crypto";

/** What went wrong, for callers that word their own advice. */
export type StorageProblemCode =
    | "missing_config"
    | "endpoint_unreachable"
    | "no_such_bucket"
    | "bad_credentials"
    | "wrong_region"
    | "access_denied"
    | "upload_failed"
    | "private_download_failed"
    | "public_download_failed"
    | "delete_failed";

export interface StorageProblem {
    code: StorageProblemCode;
    /** Which bucket, when the problem is with one. */
    bucket?: "private" | "public";
    /** What failed and how to fix it, for a person. */
    message: string;
}

export interface StorageCheckResult {
    ok: boolean;
    /**
     * `supported`: the provider stores object tags. `unsupported`: it refuses
     * them, so set `DISABLE_TAGGING=true`. `disabled`: tagging is off and
     * wasn't tried.
     */
    tagging: "supported" | "unsupported" | "disabled";
    /** Things that work but shouldn't, such as a readable private bucket. */
    warnings: string[];
    problem?: StorageProblem;
}

export interface StorageCheckConfig {
    privateBucket: string;
    publicBucket: string;
    /** Where MediaLit links public files: `CDN_ENDPOINT`, else
     * `CLOUD_ENDPOINT_PUBLIC`, else `CLOUD_ENDPOINT`. */
    publicBaseUrl: string;
    pathPrefix: string;
    disableTagging: boolean;
    /** Names of required settings that aren't set. */
    missing: string[];
}

export interface StorageCheckDeps {
    config: StorageCheckConfig;
    put(params: {
        bucket: string;
        key: string;
        body: string;
        tagging?: string;
    }): Promise<void>;
    remove(params: { bucket: string; key: string }): Promise<void>;
    /** The signed URL MediaLit would give for a private object. */
    signedUrl(key: string): Promise<string>;
    fetch: typeof fetch;
}

const TEST_TAG = "medialit=storage-check";
const BODY =
    "Written by MediaLit's storage check. Safe to delete if it is left over.";

export async function checkStorage(
    deps: StorageCheckDeps,
): Promise<StorageCheckResult> {
    const { config } = deps;
    const warnings: string[] = [];
    let tagging: StorageCheckResult["tagging"] = config.disableTagging
        ? "disabled"
        : "supported";
    const fail = (problem: StorageProblem): StorageCheckResult => ({
        ok: false,
        tagging,
        warnings,
        problem,
    });

    if (config.missing.length > 0) {
        return fail({
            code: "missing_config",
            message: `Not set: ${config.missing.join(", ")}.`,
        });
    }

    const prefix = config.pathPrefix ? `${config.pathPrefix}/` : "";
    const key = `${prefix}medialit-storage-check/${randomUUID()}.txt`;
    const buckets = {
        private: config.privateBucket,
        public: config.publicBucket,
    } as const;

    // Uploads, tagged unless tagging is off. A provider that refuses tags
    // gets the upload again without them.
    const upload = async (
        which: "private" | "public",
    ): Promise<StorageProblem | undefined> => {
        const bucket = buckets[which];
        try {
            await deps.put({
                bucket,
                key,
                body: BODY,
                ...(tagging === "supported" ? { tagging: TEST_TAG } : {}),
            });
            return undefined;
        } catch (error) {
            if (tagging !== "supported" || !refusesTags(error)) {
                return s3Problem(error, which, `upload to`, bucket);
            }
        }
        tagging = "unsupported";
        try {
            await deps.put({ bucket, key, body: BODY });
            return undefined;
        } catch (error) {
            return s3Problem(error, which, `upload to`, bucket);
        }
    };

    const uploaded: ("private" | "public")[] = [];
    let problem: StorageProblem | undefined = await upload("private");
    if (!problem) {
        uploaded.push("private");
        problem = await checkPrivateReads(deps, key, warnings);
    }
    if (!problem) {
        problem = await upload("public");
        if (!problem) {
            uploaded.push("public");
            problem = await checkPublicRead(deps, key);
        }
    }

    // Test files go whatever happened; a failed delete is the problem only
    // when nothing failed before it.
    for (const which of uploaded) {
        try {
            await deps.remove({ bucket: buckets[which], key });
        } catch (error) {
            problem ??= {
                code: "delete_failed",
                bucket: which,
                message: `Couldn't delete the test file from the ${which} bucket "${buckets[which]}" (${describe(error)}). MediaLit deletes files, so the access key needs that permission.`,
            };
        }
    }

    return problem ? fail(problem) : { ok: true, tagging, warnings };
}

async function checkPrivateReads(
    deps: StorageCheckDeps,
    key: string,
    warnings: string[],
): Promise<StorageProblem | undefined> {
    const bucket = deps.config.privateBucket;
    let signed: string;
    try {
        signed = await deps.signedUrl(key);
    } catch (error) {
        return {
            code: "private_download_failed",
            bucket: "private",
            message: `Couldn't make a signed URL for the private bucket "${bucket}" (${describe(error)}).`,
        };
    }
    const download = await get(deps.fetch, signed);
    if (!download.ok || download.text !== BODY) {
        return {
            code: "private_download_failed",
            bucket: "private",
            message: `Couldn't download a test file from the private bucket "${bucket}" with a signed URL (${download.summary}). Check the endpoint and region.`,
        };
    }
    // S3 and CloudFront both sign in the query string.
    // Compare the body: a CDN can answer an unsigned request with a 2xx
    // error or sign-in page.
    const anonymous = await get(deps.fetch, signed.split("?")[0]);
    if (anonymous.ok && anonymous.text === BODY) {
        warnings.push(
            `Anyone can download files from the private bucket "${bucket}" without a signed URL. Make it private in your provider's settings.`,
        );
    }
    return undefined;
}

async function checkPublicRead(
    deps: StorageCheckDeps,
    key: string,
): Promise<StorageProblem | undefined> {
    const { publicBaseUrl, publicBucket } = deps.config;
    const url = `${publicBaseUrl.replace(/\/$/, "")}/${encodeKey(key)}`;
    const read = await get(deps.fetch, url);
    if (read.ok && read.text === BODY) return undefined;
    return {
        code: "public_download_failed",
        bucket: "public",
        message: `Couldn't download a test file from ${url} (${read.summary}). Public files are linked at this address, so it must serve the public bucket "${publicBucket}" to anyone: allow public reads on the bucket, or point the address at a CDN in front of it.`,
    };
}

const encodeKey = (key: string) =>
    key.split("/").map(encodeURIComponent).join("/");

async function get(
    fetchImpl: typeof fetch,
    url: string,
): Promise<{ ok: boolean; text: string; summary: string }> {
    try {
        const response = await fetchImpl(url, {
            signal: AbortSignal.timeout(15_000),
        });
        const text = await response.text();
        const { code, message } = s3ErrorBody(text);
        return {
            ok: response.ok,
            text,
            summary: [String(response.status), code, message]
                .filter(Boolean)
                .join(" "),
        };
    } catch (error) {
        return { ok: false, text: "", summary: describe(error) };
    }
}

/** The code and message in an S3 XML error body. */
export function s3ErrorBody(text: string): { code?: string; message?: string } {
    return {
        code: /<Code>([^<]*)<\/Code>/.exec(text)?.[1],
        message: /<Message>([^<]*)<\/Message>/.exec(text)?.[1],
    };
}

interface SdkError {
    name?: string;
    message?: string;
    code?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
    cause?: { code?: string; message?: string };
}

function errorCode(error: unknown): string | undefined {
    const e = error as SdkError;
    return e?.Code ?? e?.name;
}

function httpStatus(error: unknown): number | undefined {
    return (error as SdkError)?.$metadata?.httpStatusCode;
}

/** The request never got an answer: wrong host, port or TLS. */
function unreachable(error: unknown): boolean {
    const e = error as SdkError;
    if (httpStatus(error)) return false;
    const code = e?.code ?? e?.cause?.code ?? "";
    return (
        /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|CERT_|UNABLE_TO|DEPTH_ZERO|SELF_SIGNED)/.test(
            code,
        ) ||
        e?.name === "TimeoutError" ||
        /fetch failed|getaddrinfo|connect/i.test(e?.message ?? "")
    );
}

export function refusesTags(error: unknown): boolean {
    const code = errorCode(error) ?? "";
    const message = (error as SdkError)?.message ?? "";
    return (
        httpStatus(error) === 501 ||
        code === "NotImplemented" ||
        /tag/i.test(`${code} ${message}`)
    );
}

export function describe(error: unknown): string {
    const e = error as SdkError;
    if (!e || typeof e !== "object") return String(error);
    const status = httpStatus(error);
    const code = errorCode(error);
    const detail = e.cause?.message ?? e.message;
    return (
        [status ? String(status) : undefined, code, detail]
            .filter(Boolean)
            .filter((part, i, all) => all.indexOf(part) === i)
            .join(" ") || "no answer"
    );
}

function s3Problem(
    error: unknown,
    which: "private" | "public",
    action: string,
    bucket: string,
): StorageProblem {
    const code = errorCode(error);
    const status = httpStatus(error);
    const [problemCode, hint]: [StorageProblemCode, string] = unreachable(error)
        ? ["endpoint_unreachable", "Check the endpoint URL."]
        : code === "NoSuchBucket"
          ? ["no_such_bucket", "Create the bucket, or fix its name."]
          : code === "InvalidAccessKeyId" ||
              code === "SignatureDoesNotMatch" ||
              code === "InvalidClientTokenId"
            ? ["bad_credentials", "Check the access key and secret key."]
            : code === "AuthorizationHeaderMalformed" ||
                code === "PermanentRedirect" ||
                code === "IllegalLocationConstraintException"
              ? ["wrong_region", "Check the region."]
              : status === 403 || code === "AccessDenied"
                ? [
                      "access_denied",
                      "Give the access key permission to read, write and delete objects in both buckets.",
                  ]
                : ["upload_failed", ""];
    return {
        code: problemCode,
        bucket: which,
        message:
            `Couldn't ${action} the ${which} bucket "${bucket}" (${describe(error)}). ${hint}`.trim(),
    };
}
