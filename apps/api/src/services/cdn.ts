/**
 * CDN invalidation for media whose files changed in place (issue #308).
 * Only CloudFront, and only when `CLOUDFRONT_DISTRIBUTION_ID` is set;
 * otherwise the files' short Cache-Control is all there is.
 */
import { randomUUID } from "node:crypto";
import {
    CloudFrontClient,
    CreateInvalidationCommand,
} from "@aws-sdk/client-cloudfront";
import { Constants } from "@medialit/models";
import {
    CDN_ENDPOINT,
    CLOUDFRONT_DISTRIBUTION_ID,
    cloudKey,
    cloudRegion,
    cloudSecret,
} from "../config/constants";
import generateKey from "../media/utils/generate-key";
import logger from "./log";

let client: CloudFrontClient | null = null;

function cloudFront(): CloudFrontClient {
    client ??= new CloudFrontClient({
        region: cloudRegion,
        credentials: { accessKeyId: cloudKey, secretAccessKey: cloudSecret },
    });
    return client;
}

/** The CDN paths of every file of a media item, in both buckets. The CDN
 * endpoint's own path, if any, comes first. */
export function mediaInvalidationPaths(
    mediaId: string,
    cdnEndpoint = CDN_ENDPOINT,
): string[] {
    let base = "";
    try {
        base = new URL(cdnEndpoint).pathname.replace(/\/+$/, "");
    } catch {
        base = "";
    }
    return [Constants.PathKey.PUBLIC, Constants.PathKey.PRIVATE].map(
        (path) => `${base}/${generateKey({ mediaId, path, filename: "" })}*`,
    );
}

/**
 * Asks CloudFront to drop its copies of a media item's files. Never throws:
 * a failed invalidation leaves the old files cached until their TTL ends.
 */
export async function invalidateMediaFiles(mediaId: string): Promise<void> {
    if (!CLOUDFRONT_DISTRIBUTION_ID) return;
    const paths = mediaInvalidationPaths(mediaId);
    try {
        await cloudFront().send(
            new CreateInvalidationCommand({
                DistributionId: CLOUDFRONT_DISTRIBUTION_ID,
                InvalidationBatch: {
                    CallerReference: randomUUID(),
                    Paths: { Quantity: paths.length, Items: paths },
                },
            }),
        );
        logger.info({ media_id: mediaId, paths }, "cdn invalidated");
    } catch (err) {
        logger.error(
            { err, media_id: mediaId },
            "Failed to invalidate the CDN",
        );
    }
}
