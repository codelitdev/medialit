/** Checks the storage settings against the real buckets; see
 * `src/storage-check.ts`. `--json` prints the result as JSON for installers.
 * Exits 0 when storage works, 1 when it doesn't. */
import {
    ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT,
    CDN_ENDPOINT,
    CLOUD_ENDPOINT,
    CLOUD_ENDPOINT_PUBLIC,
    DISABLE_TAGGING,
    PATH_PREFIX,
    cloudBucket,
    cloudPublicBucket,
} from "../src/config/constants";
import {
    deleteObject,
    generateCloudfrontSignedUrl,
    generateSignedUrl,
    putObject,
} from "../src/services/s3";
import { checkStorage, type StorageCheckResult } from "../src/storage-check";

const REQUIRED = [
    "CLOUD_KEY",
    "CLOUD_SECRET",
    "CLOUD_BUCKET_NAME",
    "CLOUD_PUBLIC_BUCKET_NAME",
];

function print(result: StorageCheckResult): void {
    if (result.problem) console.error(`✗ ${result.problem.message}`);
    for (const warning of result.warnings) console.error(`! ${warning}`);
    if (result.tagging === "unsupported") {
        console.error(
            "! The storage provider refuses object tags. Set DISABLE_TAGGING=true.",
        );
    }
    if (result.ok) console.log("✓ Storage works.");
}

async function main() {
    const args = process.argv.slice(2);
    const unknown = args.filter((arg) => arg !== "--json");
    if (unknown.length > 0) {
        console.error(`Unknown option: ${unknown.join(" ")}`);
        console.error("Usage: bun apps/api/scripts/check-storage.ts [--json]");
        process.exit(2);
    }
    const result = await checkStorage({
        config: {
            privateBucket: cloudBucket,
            publicBucket: cloudPublicBucket,
            publicBaseUrl:
                CDN_ENDPOINT || CLOUD_ENDPOINT_PUBLIC || CLOUD_ENDPOINT,
            pathPrefix: PATH_PREFIX,
            disableTagging: DISABLE_TAGGING,
            missing: REQUIRED.filter((name) => !process.env[name]),
        },
        put: async ({ bucket, key, body, tagging }) => {
            await putObject({
                Bucket: bucket,
                Key: key,
                Body: Buffer.from(body),
                ContentType: "text/plain",
                ...(tagging ? { Tagging: tagging } : {}),
            });
        },
        remove: async ({ bucket, key }) => {
            await deleteObject({ Bucket: bucket, Key: key });
        },
        signedUrl: async (key) =>
            ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT
                ? generateCloudfrontSignedUrl(key)
                : await generateSignedUrl(key),
        fetch,
    });
    if (args.includes("--json")) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        print(result);
    }
    process.exit(result.ok ? 0 : 1);
}

void main();
