// App config
export const appName = process.env.APP_NAME || "MediaLit";
export const tempFileDirForUploads = process.env.TEMP_FILE_DIR_FOR_UPLOADS;
export const maxFileUploadSizeSubscribed = process.env
    .MAX_UPLOAD_SIZE_SUBSCRIBED
    ? +process.env.MAX_UPLOAD_SIZE_SUBSCRIBED
    : 2147483648; // 2GB
export const maxFileUploadSizeNotSubscribed = process.env
    .MAX_UPLOAD_SIZE_NOT_SUBSCRIBED
    ? +process.env.MAX_UPLOAD_SIZE_NOT_SUBSCRIBED
    : 52428800; // 50MB
export const maxStorageAllowedSubscribed = process.env
    .MAX_STORAGE_ALLOWED_SUBSCRIBED
    ? +process.env.MAX_STORAGE_ALLOWED_SUBSCRIBED
    : 107374182400; // 100GB
export const maxStorageAllowedNotSubscribed = process.env
    .MAX_STORAGE_ALLOWED_NOT_SUBSCRIBED
    ? +process.env.MAX_STORAGE_ALLOWED_NOT_SUBSCRIBED
    : 1073741824; // 1GB
export const SIGNATURE_VALIDITY_MINUTES = +(
    process.env.SIGNATURE_VALIDITY_MINUTES || "1440"
); // 1 day
export const SIGNATURE_LENGTH = 100;
export const MEDIA_ID_LENGTH = 40;
export const imagePattern = /^image\/(jpe?g|png)$/;
export const imagePatternForThumbnailGeneration = /^image\/(jpe?g|png|webp)$/;
export const videoPattern = /video/;
/** WebP quality when the app hasn't set one. ImageKit defaults to 80 too. */
export const DEFAULT_WEBP_QUALITY = 80;
export const numberOfRecordsPerPage = 10;

// AWS S3 config
export const CLOUD_ENDPOINT = process.env.CLOUD_ENDPOINT || "";
export const CLOUD_ENDPOINT_PUBLIC = process.env.CLOUD_ENDPOINT_PUBLIC || "";
export const cloudRegion = process.env.CLOUD_REGION || "";
export const cloudKey = process.env.CLOUD_KEY || "";
export const cloudSecret = process.env.CLOUD_SECRET || "";
export const cloudBucket = process.env.CLOUD_BUCKET_NAME || "";
export const cloudPublicBucket = process.env.CLOUD_PUBLIC_BUCKET_NAME || "";
export const PATH_PREFIX = process.env.PATH_PREFIX || "";
export const HOUR_IN_SECONDS = 1000 * 60 * 60;

// Cloudfront config
export const ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT =
    process.env.ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT === "true";
export const CLOUDFRONT_KEY_PAIR_ID = process.env.CLOUDFRONT_KEY_PAIR_ID || "";
export const CLOUDFRONT_PRIVATE_KEY = process.env.CLOUDFRONT_PRIVATE_KEY || "";
export const CDN_MAX_AGE = process.env.CDN_MAX_AGE
    ? +process.env.CDN_MAX_AGE
    : HOUR_IN_SECONDS; // one hour

// CDN config
export const CDN_ENDPOINT = process.env.CDN_ENDPOINT || "";
/** The CloudFront distribution in front of the buckets. When set, a
 * replaced media's files are invalidated there (issue #308). */
export const CLOUDFRONT_DISTRIBUTION_ID =
    process.env.CLOUDFRONT_DISTRIBUTION_ID || "";
/** How long browsers and the CDN may cache a media file, in seconds. Short,
 * so a replaced file shows its new content soon, even without a CDN
 * invalidation (issue #308). */
export const MEDIA_CACHE_MAX_AGE_SECONDS = process.env.MEDIA_CACHE_MAX_AGE
    ? +process.env.MEDIA_CACHE_MAX_AGE
    : 300;
export const MEDIA_CACHE_CONTROL = `max-age=${MEDIA_CACHE_MAX_AGE_SECONDS}`;

export const TEMP_MEDIA_EXPIRATION_HOURS = process.env
    .TEMP_MEDIA_EXPIRATION_HOURS
    ? +process.env.TEMP_MEDIA_EXPIRATION_HOURS
    : 24; // 24 hours
/** How long the changes feed keeps deletes. A client whose cursor is older
 * gets 410 and syncs again from the start. */
export const MEDIA_CHANGES_RETENTION_DAYS = 30;
/** How long deleted media stays in the trash before it is removed for good
 * (issue #320). */
export const MEDIA_TRASH_RETENTION_DAYS =
    process.env.MEDIA_TRASH_RETENTION_DAYS &&
    +process.env.MEDIA_TRASH_RETENTION_DAYS > 0
        ? +process.env.MEDIA_TRASH_RETENTION_DAYS
        : 30;
export const MEDIA_CHANGES_DEFAULT_LIMIT = 100;
export const MEDIA_CHANGES_MAX_LIMIT = 1000;
export const DISABLE_TAGGING = process.env.DISABLE_TAGGING === "true";

const MIB = 1024 * 1024;
/** Size of each part streamed to S3. S3 needs at least 5 MiB for every part
 * but the last, and R2 needs all of them to be the same size. */
export const UPLOAD_PART_SIZE_BYTES = Math.max(
    5 * MIB,
    +(process.env.UPLOAD_PART_SIZE_BYTES || 8 * MIB),
);
/** Parts of one upload that may be in flight to S3 at the same time. Each
 * holds up to `UPLOAD_PART_SIZE_BYTES` in memory (form-data) or on disk
 * (tus). */
export const UPLOAD_PART_CONCURRENCY = Math.max(
    1,
    +(process.env.UPLOAD_PART_CONCURRENCY || 2),
);
/** Form-data uploads one API process streams at a time. Each holds parts in
 * memory, so past this the API answers 503 instead of running out. */
export const MAX_CONCURRENT_FORM_UPLOADS = Math.max(
    1,
    +(process.env.MAX_CONCURRENT_FORM_UPLOADS || 16),
);
/** An unfinished upload with no activity for this long is treated as lost
 * (the server died mid-upload) and its parts, record and reserved storage
 * are released. Live uploads refresh their activity well within this. */
export const UPLOAD_STALE_MINUTES = Math.max(
    10,
    +(process.env.UPLOAD_STALE_MINUTES || 30),
);
/** How often a running upload refreshes its activity. */
export const UPLOAD_HEARTBEAT_MS = 5 * 60 * 1000;
/** How long a connection may sit with no data before it's closed. Requests
 * have no overall time limit, so a big upload on a slow link can finish. */
export const REQUEST_IDLE_TIMEOUT_MS = Math.max(
    1000,
    +(process.env.REQUEST_IDLE_TIMEOUT_MS || 2 * 60 * 1000),
);
