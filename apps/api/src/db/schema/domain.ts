import {
    bigint,
    boolean,
    check,
    index,
    integer,
    jsonb,
    pgTable,
    primaryKey,
    text,
    timestamp,
    uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
    MediaMetadata,
    ProcessingStatus,
    VideoStreaming,
} from "@medialit/models";
import { session, user } from "./auth.generated";

export type { MediaMetadata, ProcessingStatus };

export const profiles = pgTable("profiles", {
    userId: text("user_id")
        .primaryKey()
        .references(() => user.id, { onDelete: "cascade" }),
    publicUserId: text("public_user_id").notNull().unique(),
    active: boolean("active").notNull().default(true),
});

/**
 * An app is a tenant: every media record, setting, signature and upload belongs
 * to one. `id` is internal and every foreign key references it. `app_id` is the
 * public ID used in URLs, the dashboard API and the OAuth `app_id` claim.
 */
export const apps = pgTable(
    "apps",
    {
        id: text("id").primaryKey(),
        appId: text("app_id").notNull().unique(),
        name: text("name").notNull(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        deleted: boolean("deleted").notNull().default(false),
        isDefault: boolean("is_default").notNull().default(false),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    },
    (table) => ({
        userName: uniqueIndex("apps_user_name_uidx")
            .on(table.userId, table.name)
            .where(sql`${table.deleted} = false`),
        oneDefault: uniqueIndex("apps_one_default_uidx")
            .on(table.userId)
            .where(sql`${table.isDefault} = true AND ${table.deleted} = false`),
    }),
);

export const API_KEY_CREATED_BY_TYPES = [
    "user",
    "bootstrap",
    "legacy",
] as const;
export type ApiKeyCreatedByType = (typeof API_KEY_CREATED_BY_TYPES)[number];

/** Keys made before access levels existed have full access. */
export const API_KEY_ACCESS = ["read", "read_write"] as const;
export type ApiKeyAccessLevel = (typeof API_KEY_ACCESS)[number];

/**
 * An app's API keys. Only a SHA-256 hash of the secret is stored; the secret
 * itself is shown once, when the key is created. `api_key_id` is the public ID.
 */
export const apiKeys = pgTable(
    "api_keys",
    {
        id: text("id").primaryKey(),
        apiKeyId: text("api_key_id").notNull().unique(),
        appId: text("app_id")
            .notNull()
            .references(() => apps.id, { onDelete: "cascade" }),
        name: text("name").notNull(),
        keyHash: text("key_hash").notNull().unique(),
        keyPrefix: text("key_prefix").notNull(),
        access: text("access")
            .$type<ApiKeyAccessLevel>()
            .notNull()
            .default("read_write"),
        expiresAt: timestamp("expires_at", { withTimezone: true }),
        lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
        createdByType: text("created_by_type")
            .$type<ApiKeyCreatedByType>()
            .notNull(),
        createdById: text("created_by_id").references(() => user.id, {
            onDelete: "set null",
        }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => ({
        appIdx: index("api_keys_app_id_idx").on(table.appId),
        createdByTypeCheck: check(
            "api_keys_created_by_type_check",
            sql`${table.createdByType} IN ('user', 'bootstrap', 'legacy')`,
        ),
        accessCheck: check(
            "api_keys_access_check",
            sql`${table.access} IN ('read', 'read_write')`,
        ),
    }),
);

export type DerivativeStatus = "queued" | "processing" | "ready" | "failed";

export const media = pgTable(
    "media",
    {
        id: text("id").primaryKey(),
        fileName: text("file_name").notNull(),
        mediaId: text("media_id").notNull().unique(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        appId: text("app_id")
            .notNull()
            .references(() => apps.id, { onDelete: "cascade" }),
        originalFileName: text("original_file_name").notNull(),
        mimeType: text("mime_type").notNull(),
        size: bigint("size", { mode: "number" }).notNull(),
        thumbnailGenerated: boolean("thumbnail_generated")
            .notNull()
            .default(false),
        accessControl: text("access_control").notNull().default("private"),
        group: text("group_name"),
        caption: text("caption"),
        temp: boolean("temp").notNull().default(true),
        /** False while the file is still uploading. The row is written when
         * an upload starts, so the temp cleanup job can remove what a crash
         * leaves behind. */
        uploaded: boolean("uploaded").notNull().default(true),
        /** `pending` until seal, then `processing` while derivative jobs run,
         * then `ready` or `failed`. Rows from before processing existed are
         * `ready`. */
        processingStatus: text("processing_status")
            .$type<ProcessingStatus>()
            .notNull()
            .default("ready"),
        processingError: text("processing_error"),
        /** Duration, size, codecs and format, read at seal
         * (pipelines-phase-1.md, D2). Null until then, or when it couldn't
         * be read. */
        metadata: jsonb("metadata").$type<MediaMetadata>(),
        /** SHA-256 of the main file's bytes, lowercase hex. Hashed while the
         * upload streams, again when seal converts the file to WebP, and by
         * the `media.hash` job otherwise. Null until known. */
        sha256: text("sha256"),
        /** Goes up by one each time a replacement upload replaces the main
         * file's content (issue #308). The `media.hash` job stores a hash
         * only for the content version it read. */
        contentVersion: integer("content_version").notNull().default(0),
        /** The version clients see (issue #309): goes up by one on each
         * change they make, a content replace or a new group, name or
         * caption. Writes can require it with If-Match; server-side work
         * such as hashing or processing leaves it alone. */
        version: integer("version").notNull().default(1),
        /** The upload asked for a unique path (issue #306): its group is a
         * normalized folder such as `/photos/2026`, and no other sealed
         * media in the app sits at the same group and originalFileName,
         * ignoring case. */
        uniquePath: boolean("unique_path").notNull().default(false),
        /** Where the media sits in the app's changes feed (issue #307).
         * The `media_record_change` trigger sets it from the app's counter
         * whenever a sealed media changes in a field the feed returns.
         * Media unchanged since the feed began stays 0. */
        changeSeq: bigint("change_seq", { mode: "number" })
            .notNull()
            .default(0),
        /** For a replacement upload (issue #308): the public ID of the
         * sealed media in the same app whose content it replaces at seal. */
        replacesMediaId: text("replaces_media_id"),
        /** For a replacement upload: the version the media it replaces
         * must still have when it is sealed (issue #309). Null: any. */
        replacesVersion: integer("replaces_version"),
        /** When this replacement upload's content went to the media it
         * replaces. The temp row stays until it expires, so a seal retried
         * after it committed still answers with the replaced media. */
        replacedAt: timestamp("replaced_at", { withTimezone: true }),
        /** The token of the write that holds this media, and when its claim
         * expires. On a temp media, set by its own seal while it converts
         * and copies. On a sealed media, set by a replacement upload's seal
         * writing to its files, or by a conditional delete removing them;
         * meanwhile other changes to it are refused. */
        sealClaim: text("seal_claim"),
        sealingUntil: timestamp("sealing_until", { withTimezone: true }),
        /** When a delete moved this sealed media to the trash (issue #320).
         * Trashed media is left out of lists, counts, `get` and path
         * lookups, frees its path, and is removed for good after
         * `MEDIA_TRASH_RETENTION_DAYS`. Null: not in the trash. */
        trashedAt: timestamp("trashed_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    },
    (table) => ({
        processingStatusCheck: check(
            "media_processing_status_check",
            sql`${table.processingStatus} IN ('pending', 'processing', 'ready', 'failed')`,
        ),
        owner: index("media_owner_idx").on(
            table.userId,
            table.appId,
            table.temp,
        ),
        // Duplicate checks look up a hash within an app.
        sha256: index("media_app_sha256_idx").on(table.appId, table.sha256),
        // Finds the sealed media at a path, ignoring case, whether or not it
        // asked for a unique one.
        pathLookup: index("media_app_path_lookup_idx")
            .on(
                table.appId,
                sql`lower(${table.group})`,
                sql`lower(${table.originalFileName})`,
            )
            .where(sql`${table.temp} = false and ${table.trashedAt} is null`),
        // Pages through the changes feed in order.
        changes: index("media_app_change_seq_idx")
            .on(table.appId, table.changeSeq, table.mediaId)
            .where(sql`${table.temp} = false`),
        // One sealed unique-path media per path in an app, ignoring case.
        // The last guard against two seals racing for one path.
        uniquePath: uniqueIndex("media_app_unique_path_idx")
            .on(
                table.appId,
                sql`lower(${table.group})`,
                sql`lower(${table.originalFileName})`,
            )
            .where(
                sql`${table.uniquePath} = true and ${table.temp} = false and ${table.trashedAt} is null`,
            ),
        // Lists an app's trash, and finds what has been in it too long.
        trash: index("media_app_trashed_idx")
            .on(table.appId, table.trashedAt)
            .where(sql`${table.trashedAt} is not null`),
    }),
);

/**
 * Each app's changes feed counter (issue #307). `last_seq` is the last
 * sequence number given out; incrementing it locks the row, so changes in
 * one app get numbers in commit order. `pruned_seq` is the highest sequence
 * number of a delete pruned from `media_tombstones`: a cursor before it may
 * have missed one.
 */
export const mediaChangeCounters = pgTable("media_change_counters", {
    appId: text("app_id")
        .primaryKey()
        .references(() => apps.id, { onDelete: "cascade" }),
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    prunedSeq: bigint("pruned_seq", { mode: "number" }).notNull().default(0),
});

/**
 * Sealed media deleted, or moved from a path, for the changes feed (issue
 * #307). Written by the `media_record_change` triggers; pruned after
 * `MEDIA_TOMBSTONE_RETENTION_DAYS`. `group` and `original_file_name` are
 * the path the media left.
 */
export const mediaTombstones = pgTable(
    "media_tombstones",
    {
        appId: text("app_id")
            .notNull()
            .references(() => apps.id, { onDelete: "cascade" }),
        seq: bigint("seq", { mode: "number" }).notNull(),
        mediaId: text("media_id").notNull(),
        group: text("group_name"),
        originalFileName: text("original_file_name").notNull(),
        deletedAt: timestamp("deleted_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => ({
        pk: primaryKey({ columns: [table.appId, table.seq] }),
        deletedAt: index("media_tombstones_deleted_at_idx").on(table.deletedAt),
    }),
);

export const mediaSettings = pgTable("media_settings", {
    id: text("id").primaryKey(),
    userId: text("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
    appId: text("app_id")
        .notNull()
        .unique()
        .references(() => apps.id, { onDelete: "cascade" }),
    useWebP: boolean("use_web_p"),
    webpOutputQuality: bigint("webp_output_quality", { mode: "number" }),
    /** No longer read or written: thumbnails have one size for every app.
     * Kept so the previous release still works after a rollback; drop them
     * in a later migration. */
    thumbnailWidth: bigint("thumbnail_width", { mode: "number" }),
    thumbnailHeight: bigint("thumbnail_height", { mode: "number" }),
    /** `off`, `hls` or `mp4`, chosen per app; null (never chosen) means
     * `off` (pipelines-phase-1.md, D1). */
    videoStreaming: text("video_streaming").$type<VideoStreaming>(),
    /** Renditions to make for HLS; null means the default ladder. */
    hlsRenditions: text("hls_renditions").array(),
    /** Make captions for sealed video and audio; null means false
     * (pipelines-phase-2.md, D1). */
    generateCaptions: boolean("generate_captions"),
});

export type { VideoStreaming };

/**
 * Processing minutes an account used (pipelines-phase-1.md, D8). One row per
 * encode, keyed by its job so a retry doesn't charge twice. Deleting media
 * keeps its rows: the minutes were spent.
 */
export const processingUsage = pgTable(
    "processing_usage",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        mediaId: text("media_id").references(() => media.id, {
            onDelete: "set null",
        }),
        jobId: text("job_id").notNull().unique(),
        kind: text("kind").notNull(),
        minutes: integer("minutes").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => ({
        userCreated: index("processing_usage_user_created_idx").on(
            table.userId,
            table.createdAt,
        ),
    }),
);

export const signatures = pgTable(
    "signatures",
    {
        id: text("id").primaryKey(),
        userId: text("user_id").notNull(),
        appId: text("app_id")
            .notNull()
            .references(() => apps.id, { onDelete: "cascade" }),
        /** The key that minted it; null when minted through OAuth or the
         * dashboard. Revoking the key deletes its signatures. */
        apiKeyId: text("api_key_id").references(() => apiKeys.id, {
            onDelete: "cascade",
        }),
        signature: text("signature").notNull().unique(),
        validTill: timestamp("valid_till", { withTimezone: true }).notNull(),
        group: text("group_name"),
        /** Set when the signature was minted to replace one media's
         * content (issue #308). Only that replacement can use it; a
         * signature without it can't replace anything. */
        replacesMediaId: text("replaces_media_id"),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    },
    (table) => ({
        apiKeyIdx: index("signatures_api_key_id_idx").on(table.apiKeyId),
    }),
);

export const tusUploads = pgTable("tus_uploads", {
    id: text("id").primaryKey(),
    uploadId: text("upload_id").notNull().unique(),
    userId: text("user_id").notNull(),
    appId: text("app_id")
        .notNull()
        .references(() => apps.id, { onDelete: "cascade" }),
    /** The media ID the upload will create, chosen when it starts. */
    mediaId: text("media_id"),
    uploadLength: bigint("upload_length", { mode: "number" }).notNull(),
    metadata: jsonb("metadata").notNull(),
    signature: text("signature"),
    isComplete: boolean("is_complete").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

/**
 * The app an OAuth end-user picked on `/oauth/select-app`, keyed by their
 * Better Auth session. `oauthProvider`'s `postLogin.consentReferenceId` hook
 * reads it back so the app ends up on the access token's `app_id` claim, which
 * scopes MCP and REST requests made with that token to the app.
 */
export const oauthAppSelections = pgTable("oauth_app_selections", {
    sessionId: text("session_id")
        .primaryKey()
        .references(() => session.id, { onDelete: "cascade" }),
    appId: text("app_id")
        .notNull()
        .references(() => apps.id, { onDelete: "cascade" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
});

export const JOB_STATUSES = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * The job queue (docs/prds/pipelines-phase-0.md, D1). Workers claim rows with
 * `FOR UPDATE SKIP LOCKED` and hold a lease (`locked_until`) that they renew
 * while the job runs. Deleting the media or app deletes its jobs, and the
 * worker running one aborts it at its next heartbeat.
 */
export const jobs = pgTable(
    "jobs",
    {
        id: text("id").primaryKey(),
        type: text("type").notNull(),
        payload: jsonb("payload").notNull(),
        mediaId: text("media_id").references(() => media.id, {
            onDelete: "cascade",
        }),
        appId: text("app_id").references(() => apps.id, {
            onDelete: "cascade",
        }),
        status: text("status").$type<JobStatus>().notNull(),
        priority: integer("priority").notNull().default(100),
        runAt: timestamp("run_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        attempts: integer("attempts").notNull().default(0),
        maxAttempts: integer("max_attempts").notNull(),
        lockedBy: text("locked_by"),
        lockedUntil: timestamp("locked_until", { withTimezone: true }),
        lastError: text("last_error"),
        result: jsonb("result"),
        /** At most one queued or running job has a given key. */
        dedupeKey: text("dedupe_key"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        startedAt: timestamp("started_at", { withTimezone: true }),
        finishedAt: timestamp("finished_at", { withTimezone: true }),
    },
    (table) => ({
        statusCheck: check(
            "jobs_status_check",
            sql`${table.status} IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')`,
        ),
        claimable: index("jobs_claim_idx")
            .on(table.type, table.status, table.priority, table.runAt)
            .where(sql`${table.status} = 'queued'`),
        expiredLeases: index("jobs_running_lease_idx")
            .on(table.lockedUntil)
            .where(sql`${table.status} = 'running'`),
        finished: index("jobs_finished_idx")
            .on(table.status, table.finishedAt)
            .where(sql`${table.finishedAt} IS NOT NULL`),
        media: index("jobs_media_idx").on(table.mediaId),
        app: index("jobs_app_idx").on(table.appId),
        dedupe: uniqueIndex("jobs_dedupe_key_uidx")
            .on(table.dedupeKey)
            .where(sql`${table.status} IN ('queued', 'running')`),
    }),
);

/** One row per running worker process, updated while it runs. */
export const workers = pgTable("workers", {
    id: text("id").primaryKey(),
    classes: text("classes").array().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
});

/**
 * When each operator alert last paged (pipelines-phase-0.md, section 9).
 * Shared by every API replica and worker, so an alert pages at most once
 * per cooldown however many processes check it.
 */
export const operatorAlerts = pgTable("operator_alerts", {
    code: text("code").primaryKey(),
    lastPagedAt: timestamp("last_paged_at", { withTimezone: true }).notNull(),
});

/** An output made from a media item's original: `thumbnail` now; `poster`,
 * `hls`, `mp4` and `captions` later. One row per media item and name. */
export const derivatives = pgTable(
    "derivatives",
    {
        id: text("id").primaryKey(),
        mediaId: text("media_id")
            .notNull()
            .references(() => media.id, { onDelete: "cascade" }),
        name: text("name").notNull(),
        status: text("status").$type<DerivativeStatus>().notNull(),
        bucket: text("bucket")
            .$type<"private" | "public">()
            .notNull()
            .default("private"),
        /** A file, or a prefix ending in `/` for outputs with several files. */
        key: text("key"),
        mimeType: text("mime_type"),
        size: bigint("size", { mode: "number" }).notNull().default(0),
        /** The settings copied at seal, so a retried job uses them. */
        params: jsonb("params").notNull().default({}),
        error: text("error"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        updatedAt: timestamp("updated_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        completedAt: timestamp("completed_at", { withTimezone: true }),
    },
    (table) => ({
        statusCheck: check(
            "derivatives_status_check",
            sql`${table.status} IN ('queued', 'processing', 'ready', 'failed')`,
        ),
        bucketCheck: check(
            "derivatives_bucket_check",
            sql`${table.bucket} IN ('private', 'public')`,
        ),
        mediaName: uniqueIndex("derivatives_media_name_uidx").on(
            table.mediaId,
            table.name,
        ),
    }),
);

/**
 * Where an app's processing events are sent (pipelines-phase-0.md, D8). The
 * secret is stored as plain text so the dashboard can show it again; it
 * signs every delivery (Standard Webhooks). Apps are soft-deleted, so
 * `softDeleteApp` deletes these rows itself.
 */
export const webhookEndpoints = pgTable(
    "webhook_endpoints",
    {
        id: text("id").primaryKey(),
        appId: text("app_id")
            .notNull()
            .references(() => apps.id, { onDelete: "cascade" }),
        url: text("url").notNull(),
        secret: text("secret").notNull(),
        enabled: boolean("enabled").notNull().default(true),
        events: text("events").array().notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        updatedAt: timestamp("updated_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => ({
        app: index("webhook_endpoints_app_idx").on(table.appId),
    }),
);
