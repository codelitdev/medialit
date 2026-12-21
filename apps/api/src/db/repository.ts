import { randomUUID } from "node:crypto";
import { getUniqueId } from "@medialit/utils";
import {
    and,
    asc,
    count,
    desc,
    eq,
    gt,
    ilike,
    inArray,
    isNull,
    like,
    lt,
    ne,
    or,
    sql,
    type AnyColumn,
    type SQL,
} from "drizzle-orm";
import type { MediaKind } from "../media/kind.js";
import { getDb, type AppDb } from "./client.js";
import { recordThumbnailDerivative, type Executor } from "./derivatives.js";
import { enqueueAppPurge } from "../media/purge-queue.js";
import {
    apiKeys,
    apps,
    derivatives,
    jobs,
    media,
    mediaSettings,
    oauthAppSelections,
    oauthClient,
    profiles,
    signatures,
    tusUploads,
    user,
    webhookEndpoints,
    type ApiKeyCreatedByType,
    type ApiKeyAccessLevel,
    type ProcessingStatus,
    type VideoStreaming,
    type MediaMetadata,
} from "./schema/index.js";

const SIGNATURE_LENGTH = 100;
const SIGNATURE_VALIDITY_MINUTES = Number(
    process.env.SIGNATURE_VALIDITY_MINUTES || "1440",
);

export type AccountUser = {
    id: string;
    _id: string;
    userId: string;
    email: string;
    active: boolean;
    name?: string;
};

/** An app: the tenant that media, settings, signatures and uploads belong
 * to. `id` is internal; `appId` is the public ID. */
export type AppRecord = {
    id: string;
    appId: string;
    name: string;
    userId: string;
    default: boolean;
    deleted: boolean;
    createdAt: Date;
    updatedAt: Date;
};

/** An API key. `id` is internal, `apiKeyId` is the public ID, and `appId` is
 * the internal ID of the app it belongs to. The secret is never stored. */
export type ApiKeyRecord = {
    id: string;
    apiKeyId: string;
    appId: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
    access: ApiKeyAccessLevel;
    expiresAt?: Date;
    lastUsedAt?: Date;
    revokedAt?: Date;
    createdByType: ApiKeyCreatedByType;
    createdById?: string;
    createdAt: Date;
};

/** What authenticating with an API key resolves to. */
export type ApiKeyAuthRecord = {
    key: ApiKeyRecord;
    app: AppRecord;
    ownerActive: boolean;
};

export class ApiKeyLimitError extends Error {
    constructor(readonly limit: number) {
        super(`An app can have at most ${limit} active API keys`);
        this.name = "ApiKeyLimitError";
    }
}

export type MediaRecord = {
    id: string;
    _id: string;
    fileName: string;
    mediaId: string;
    userId: string;
    /** Internal ID of the app the media belongs to. */
    appId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    thumbnailGenerated: boolean;
    accessControl: "public" | "private";
    group?: string;
    caption?: string;
    temp: boolean;
    /** False while the file is still uploading. */
    uploaded?: boolean;
    processingStatus: ProcessingStatus;
    processingError?: string;
    metadata?: MediaMetadata;
    /** SHA-256 of the main file, lowercase hex; null until known. */
    sha256: string | null;
    /** The upload asked for a unique path: `group` is its folder and
     * `originalFileName` its name. */
    uniquePath: boolean;
    /** A replacement upload (issue #308): the media whose content it
     * replaces at seal. */
    replacesMediaId?: string;
    /** For a replacement upload: the version the replaced media must still
     * have at seal (issue #309). */
    replacesVersion?: number;
    /** Set once a replacement upload's content went to that media. */
    replacedAt?: Date;
    /** When the media went to the trash (issue #320). */
    trashedAt?: Date;
    /** Goes up by one on each change a client makes (issue #309). */
    version: number;
    createdAt: Date;
    updatedAt: Date;
};

export type AppMediaSummary = {
    /** Internal app ID. */
    appId: string;
    count: number;
    storage: number;
    images: number;
    videos: number;
    pdfs: number;
    others: number;
    imageStorage: number;
    videoStorage: number;
    pdfStorage: number;
    otherStorage: number;
    lastUpload: Date | null;
};

export type MediaSettingsRecord = {
    userId: string;
    appId: string;
    useWebP?: boolean;
    webpOutputQuality?: number;
    /** Undefined leaves it unchanged; null goes back to the default. */
    videoStreaming?: VideoStreaming | null;
    hlsRenditions?: string[] | null;
    /** Undefined leaves it unchanged; null means false. */
    generateCaptions?: boolean | null;
};

export type SignatureRecord = {
    id: string;
    userId: string;
    appId: string;
    /** The key that minted it, if it was minted with an API key. */
    apiKeyId?: string;
    signature: string;
    validTill: Date;
    group?: string;
    /** Minted to replace this media's content, and only that. */
    replacesMediaId?: string;
};

/** A signature that is still usable: its app exists and its key, if any, is
 * not revoked. `ownerActive` lets callers reject deactivated accounts. */
export type ActiveSignatureRecord = SignatureRecord & { ownerActive: boolean };

export type TusMetadata = {
    fileName: string;
    mimeType: string;
    accessControl: string;
    caption?: string;
    group?: string;
    /** The upload asked for a unique path; group and fileName are
     * normalized. */
    uniquePath?: boolean;
    /** A replacement upload: the media whose content it replaces. */
    replaces?: string;
    /** With `replaces`: the version that media must still have. */
    replacesVersion?: number;
};

export type TusUploadRecord = {
    id: string;
    _id: string;
    uploadId: string;
    userId: string;
    appId: string;
    mediaId?: string;
    uploadLength: number;
    metadata: TusMetadata;
    signature?: string;
    isComplete: boolean;
    expiresAt?: Date;
    createdAt: Date;
};

function now() {
    return new Date();
}

function mapUser(
    account: typeof user.$inferSelect,
    profile: typeof profiles.$inferSelect,
): AccountUser {
    return {
        id: account.id,
        _id: account.id,
        userId: profile.publicUserId,
        email: account.email,
        active: profile.active,
        name: account.name || undefined,
    };
}

function mapApp(row: typeof apps.$inferSelect): AppRecord {
    return {
        id: row.id,
        appId: row.appId,
        name: row.name,
        userId: row.userId,
        default: row.isDefault,
        deleted: row.deleted,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

function mapApiKey(row: typeof apiKeys.$inferSelect): ApiKeyRecord {
    return {
        id: row.id,
        apiKeyId: row.apiKeyId,
        appId: row.appId,
        name: row.name,
        keyHash: row.keyHash,
        keyPrefix: row.keyPrefix,
        access: row.access,
        expiresAt: row.expiresAt ?? undefined,
        lastUsedAt: row.lastUsedAt ?? undefined,
        revokedAt: row.revokedAt ?? undefined,
        createdByType: row.createdByType,
        createdById: row.createdById ?? undefined,
        createdAt: row.createdAt,
    };
}

export function mapMedia(row: typeof media.$inferSelect): MediaRecord {
    return {
        id: row.id,
        _id: row.id,
        fileName: row.fileName,
        mediaId: row.mediaId,
        userId: row.userId,
        appId: row.appId,
        originalFileName: row.originalFileName,
        mimeType: row.mimeType,
        size: row.size,
        thumbnailGenerated: row.thumbnailGenerated,
        accessControl: row.accessControl === "public" ? "public" : "private",
        group: row.group || undefined,
        caption: row.caption || undefined,
        temp: row.temp,
        uploaded: row.uploaded,
        processingStatus: row.processingStatus,
        processingError: row.processingError || undefined,
        metadata: row.metadata ?? undefined,
        sha256: row.sha256 ?? null,
        uniquePath: row.uniquePath,
        replacesMediaId: row.replacesMediaId ?? undefined,
        replacesVersion: row.replacesVersion ?? undefined,
        replacedAt: row.replacedAt ?? undefined,
        trashedAt: row.trashedAt ?? undefined,
        version: row.version,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export async function findUserById(id: string): Promise<AccountUser | null> {
    const db = getDb();
    const rows = await db
        .select({ account: user, profile: profiles })
        .from(user)
        .innerJoin(profiles, eq(profiles.userId, user.id))
        .where(eq(user.id, id))
        .limit(1);
    const byPublic = rows[0]
        ? rows
        : await db
              .select({ account: user, profile: profiles })
              .from(user)
              .innerJoin(profiles, eq(profiles.userId, user.id))
              .where(eq(profiles.publicUserId, id))
              .limit(1);
    const row = byPublic[0];
    return row ? mapUser(row.account, row.profile) : null;
}

export async function findUserByEmail(
    email: string,
): Promise<AccountUser | null> {
    const db = getDb();
    const rows = await db
        .select({ account: user, profile: profiles })
        .from(user)
        .innerJoin(profiles, eq(profiles.userId, user.id))
        .where(eq(user.email, email.toLowerCase()))
        .limit(1);
    const row = rows[0];
    return row ? mapUser(row.account, row.profile) : null;
}

export async function findUserByPublicId(
    publicUserId: string,
): Promise<AccountUser | null> {
    const db = getDb();
    const rows = await db
        .select({ account: user, profile: profiles })
        .from(user)
        .innerJoin(profiles, eq(profiles.userId, user.id))
        .where(eq(profiles.publicUserId, publicUserId))
        .limit(1);
    const row = rows[0];
    return row ? mapUser(row.account, row.profile) : null;
}

export async function insertAuthUser(input: {
    id?: string;
    email: string;
    name?: string;
    emailVerified?: boolean;
}): Promise<string> {
    const db = getDb();
    const id = input.id || randomUUID();
    const email = input.email.toLowerCase();
    const timestamp = now();
    await db
        .insert(user)
        .values({
            id,
            email,
            name: input.name || email.split("@")[0] || "User",
            emailVerified: input.emailVerified ?? true,
            createdAt: timestamp,
            updatedAt: timestamp,
        })
        .onConflictDoNothing({ target: user.email });
    const existing = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, email))
        .limit(1);
    if (!existing[0]) throw new Error("Failed to create user");
    return existing[0].id;
}

export async function ensureProfile(input: {
    userId: string;
    publicUserId?: string;
    active?: boolean;
}): Promise<AccountUser> {
    const db = getDb();
    const existing = await db
        .select()
        .from(profiles)
        .where(eq(profiles.userId, input.userId))
        .limit(1);
    if (!existing[0]) {
        await db.insert(profiles).values({
            userId: input.userId,
            publicUserId: input.publicUserId || getUniqueId(),
            active: input.active ?? true,
        });
    }
    // The default app has no API key: a key nobody has seen would be a live
    // credential with no use. Keys are created in the dashboard, or from
    // MEDIALIT_BOOTSTRAP_API_KEY.
    const existingApps = await db
        .select({ id: apps.id })
        .from(apps)
        .where(and(eq(apps.userId, input.userId), eq(apps.deleted, false)))
        .limit(1);
    if (!existingApps[0]) {
        await createApp({
            userId: input.userId,
            name: process.env.DEFAULT_APP_NAME || "My Store",
            isDefault: true,
        });
    }
    const account = await findUserById(input.userId);
    if (!account) throw new Error("Failed to load user profile");
    return account;
}

export async function createAccount(input: {
    id?: string;
    email: string;
    name?: string;
    publicUserId?: string;
}): Promise<AccountUser> {
    const userId = await insertAuthUser(input);
    return ensureProfile({
        userId,
        publicUserId: input.publicUserId,
    });
}

export async function createApp(input: {
    userId: string;
    name: string;
    isDefault?: boolean;
    /** Public ID; generated when omitted. The Mongo importer passes one. */
    appId?: string;
    deleted?: boolean;
}): Promise<AppRecord> {
    const db = getDb();
    const timestamp = now();
    const [row] = await db
        .insert(apps)
        .values({
            id: randomUUID(),
            appId: input.appId || getUniqueId(),
            name: input.name,
            userId: input.userId,
            deleted: input.deleted ?? false,
            isDefault: input.isDefault ?? false,
            createdAt: timestamp,
            updatedAt: timestamp,
        })
        .returning();
    if (!row) throw new Error("Failed to create app");
    return mapApp(row);
}

export async function listApps(
    userId: string,
    appId?: string,
): Promise<AppRecord[]> {
    const db = getDb();
    const filters = [eq(apps.userId, userId), eq(apps.deleted, false)];
    if (appId) filters.push(eq(apps.appId, appId));
    const rows = await db
        .select()
        .from(apps)
        .where(and(...filters))
        .orderBy(asc(apps.createdAt));
    return rows.map(mapApp);
}

/** The user's app with this public ID, unless it is deleted. */
export async function getAppByPublicId(
    userId: string,
    appId: string,
): Promise<AppRecord | null> {
    const rows = await listApps(userId, appId);
    return rows[0] ?? null;
}

/** The app with this internal ID, deleted or not. */
export async function getAppById(id: string): Promise<AppRecord | null> {
    const db = getDb();
    const [row] = await db.select().from(apps).where(eq(apps.id, id)).limit(1);
    return row ? mapApp(row) : null;
}

export async function renameApp(input: {
    userId: string;
    appId?: string;
    name?: string;
    newName: string;
}): Promise<void> {
    const db = getDb();
    const filters = [eq(apps.userId, input.userId), eq(apps.deleted, false)];
    if (input.appId) filters.push(eq(apps.appId, input.appId));
    if (input.name) filters.push(eq(apps.name, input.name));
    await db
        .update(apps)
        .set({ name: input.newName, updatedAt: now() })
        .where(and(...filters));
}

export async function setDefaultApp(
    userId: string,
    appId: string,
): Promise<void> {
    const db = getDb();
    await db.transaction(async (tx) => {
        const [target] = await tx
            .select({ id: apps.id, isDefault: apps.isDefault })
            .from(apps)
            .where(
                and(
                    eq(apps.userId, userId),
                    eq(apps.appId, appId),
                    eq(apps.deleted, false),
                ),
            )
            .limit(1);
        if (!target) throw new Error("App not found");
        if (target.isDefault) return;

        const timestamp = now();
        await tx
            .update(apps)
            .set({ isDefault: false, updatedAt: timestamp })
            .where(
                and(
                    eq(apps.userId, userId),
                    eq(apps.isDefault, true),
                    eq(apps.deleted, false),
                ),
            );
        await tx
            .update(apps)
            .set({ isDefault: true, updatedAt: timestamp })
            .where(eq(apps.id, target.id));
    });
}

/** Deletes the app, revokes all of its keys, deletes its signatures and
 * webhook endpoints, and cancels its queued and running jobs, so nothing
 * issued for it keeps working. The default app can't be deleted. */
export async function softDeleteApp(
    userId: string,
    appId: string,
): Promise<void> {
    const db = getDb();
    const existing = await getAppByPublicId(userId, appId);
    if (!existing) return;
    if (existing.default) {
        throw new Error("Default app cannot be deleted");
    }
    await db.transaction(async (tx) => {
        const timestamp = now();
        await tx
            .update(apps)
            .set({ deleted: true, updatedAt: timestamp })
            .where(eq(apps.id, existing.id));
        await tx
            .update(apiKeys)
            .set({ revokedAt: timestamp })
            .where(
                and(eq(apiKeys.appId, existing.id), isNull(apiKeys.revokedAt)),
            );
        await tx.delete(signatures).where(eq(signatures.appId, existing.id));
        // `on delete cascade` never fires for a soft delete. Running jobs
        // abort at their next heartbeat, and webhook deliveries also check
        // the app at send time.
        await tx
            .delete(webhookEndpoints)
            .where(eq(webhookEndpoints.appId, existing.id));
        await tx
            .update(jobs)
            .set({
                status: "cancelled",
                finishedAt: timestamp,
                lockedBy: null,
                lockedUntil: null,
            })
            .where(
                and(
                    eq(jobs.appId, existing.id),
                    inArray(jobs.status, ["queued", "running"]),
                ),
            );
        // Queued after the cancel above, so it isn't cancelled with the
        // app's other jobs. The purge removes the app's files (issue #324).
        await enqueueAppPurge(tx, existing.id);
    });
}

/** Not revoked and not expired. */
function activeKeyCondition(at: Date): SQL {
    return and(
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, at)),
    )!;
}

export async function insertApiKey(input: {
    appId: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
    createdByType: ApiKeyCreatedByType;
    createdById?: string;
    expiresAt?: Date;
    /** Defaults to full access. */
    access?: ApiKeyAccessLevel;
    /** When set, refuse with ApiKeyLimitError if the app already has this many
     * active keys. The app row is locked so concurrent creates can't race. */
    limit?: number;
}): Promise<ApiKeyRecord> {
    const db = getDb();
    return db.transaction(async (tx) => {
        if (input.limit !== undefined) {
            await tx
                .select({ id: apps.id })
                .from(apps)
                .where(eq(apps.id, input.appId))
                .for("update");
            const [active] = await tx
                .select({ count: count() })
                .from(apiKeys)
                .where(
                    and(
                        eq(apiKeys.appId, input.appId),
                        activeKeyCondition(now()),
                    ),
                );
            if (Number(active?.count ?? 0) >= input.limit) {
                throw new ApiKeyLimitError(input.limit);
            }
        }
        const [row] = await tx
            .insert(apiKeys)
            .values({
                id: randomUUID(),
                apiKeyId: `ak_${getUniqueId()}`,
                appId: input.appId,
                name: input.name,
                keyHash: input.keyHash,
                keyPrefix: input.keyPrefix,
                access: input.access ?? "read_write",
                expiresAt: input.expiresAt,
                createdByType: input.createdByType,
                createdById: input.createdById,
                createdAt: now(),
            })
            .returning();
        if (!row) throw new Error("Failed to create API key");
        return mapApiKey(row);
    });
}

/** The app's usable keys, oldest first. */
export async function listActiveApiKeys(
    appId: string,
): Promise<ApiKeyRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.appId, appId), activeKeyCondition(now())))
        .orderBy(asc(apiKeys.createdAt));
    return rows.map(mapApiKey);
}

/** The usable key with this hash, its app and whether the owner is active.
 * Revoked or expired keys and keys of deleted apps don't resolve. */
export async function findApiKeyForAuth(
    keyHash: string,
): Promise<ApiKeyAuthRecord | null> {
    const db = getDb();
    const [row] = await db
        .select({ key: apiKeys, app: apps, ownerActive: profiles.active })
        .from(apiKeys)
        .innerJoin(apps, eq(apps.id, apiKeys.appId))
        .innerJoin(profiles, eq(profiles.userId, apps.userId))
        .where(
            and(
                eq(apiKeys.keyHash, keyHash),
                activeKeyCondition(now()),
                eq(apps.deleted, false),
            ),
        )
        .limit(1);
    if (!row) return null;
    return {
        key: mapApiKey(row.key),
        app: mapApp(row.app),
        ownerActive: row.ownerActive,
    };
}

/** The key with this hash in any state. */
export async function findApiKeyByHash(
    keyHash: string,
): Promise<ApiKeyRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.keyHash, keyHash))
        .limit(1);
    return row ? mapApiKey(row) : null;
}

/** Revokes an active key of the app and deletes the signatures it minted.
 * Returns false when the app has no active key with that public ID. */
export async function revokeApiKey(
    appId: string,
    apiKeyId: string,
): Promise<boolean> {
    const db = getDb();
    return db.transaction(async (tx) => {
        const revoked = await tx
            .update(apiKeys)
            .set({ revokedAt: now() })
            .where(
                and(
                    eq(apiKeys.appId, appId),
                    eq(apiKeys.apiKeyId, apiKeyId),
                    activeKeyCondition(now()),
                ),
            )
            .returning({ id: apiKeys.id });
        if (!revoked[0]) return false;
        await tx
            .delete(signatures)
            .where(eq(signatures.apiKeyId, revoked[0].id));
        return true;
    });
}

/** Records use at most once every five minutes, so busy keys don't write on
 * every request. */
export async function touchApiKeyLastUsed(id: string): Promise<void> {
    const db = getDb();
    await db
        .update(apiKeys)
        .set({ lastUsedAt: now() })
        .where(
            and(
                eq(apiKeys.id, id),
                or(
                    isNull(apiKeys.lastUsedAt),
                    lt(apiKeys.lastUsedAt, sql`now() - interval '5 minutes'`),
                ),
            ),
        );
}

export type BootstrapKeyOutcome =
    | "unchanged"
    | "created"
    | "restored"
    | "conflict";

/**
 * Makes the key with this hash the one active bootstrap key. A new key goes on
 * `appId`; an existing bootstrap key stays on its app, so changing the default
 * app later doesn't move or break it. Every other active bootstrap key is
 * revoked and its signatures deleted. `conflict` means the hash belongs to a
 * key that isn't a bootstrap key.
 */
export async function syncBootstrapApiKey(input: {
    appId: string;
    keyHash: string;
    keyPrefix: string;
    name: string;
}): Promise<BootstrapKeyOutcome> {
    const db = getDb();
    return db.transaction(async (tx) => {
        const [existing] = await tx
            .select()
            .from(apiKeys)
            .where(eq(apiKeys.keyHash, input.keyHash))
            .limit(1);
        if (existing && existing.createdByType !== "bootstrap") {
            return "conflict";
        }

        const timestamp = now();
        const others = await tx
            .update(apiKeys)
            .set({ revokedAt: timestamp })
            .where(
                and(
                    eq(apiKeys.createdByType, "bootstrap"),
                    isNull(apiKeys.revokedAt),
                    ne(apiKeys.keyHash, input.keyHash),
                ),
            )
            .returning({ id: apiKeys.id });
        if (others.length > 0) {
            await tx.delete(signatures).where(
                inArray(
                    signatures.apiKeyId,
                    others.map((key) => key.id),
                ),
            );
        }

        if (existing) {
            if (!existing.revokedAt && !existing.expiresAt) return "unchanged";
            await tx
                .update(apiKeys)
                .set({ revokedAt: null, expiresAt: null })
                .where(eq(apiKeys.id, existing.id));
            return "restored";
        }

        // Another replica starting at the same time may insert it first.
        const inserted = await tx
            .insert(apiKeys)
            .values({
                id: randomUUID(),
                apiKeyId: `ak_${getUniqueId()}`,
                appId: input.appId,
                name: input.name,
                keyHash: input.keyHash,
                keyPrefix: input.keyPrefix,
                createdByType: "bootstrap",
                createdAt: timestamp,
            })
            .onConflictDoNothing({ target: apiKeys.keyHash })
            .returning({ id: apiKeys.id });
        return inserted.length > 0 ? "created" : "unchanged";
    });
}

/** Upserts so revisiting the app picker overwrites the earlier choice.
 * `appId` is the internal app ID. */
export async function setOAuthAppSelection(
    sessionId: string,
    appId: string,
): Promise<void> {
    const db = getDb();
    await db
        .insert(oauthAppSelections)
        .values({ sessionId, appId })
        .onConflictDoUpdate({
            target: oauthAppSelections.sessionId,
            set: { appId, updatedAt: now() },
        });
}

/** The public ID of the app picked for this session, or `null` if the user
 * has not picked one or the app has since been deleted. */
export async function getOAuthAppSelection(
    sessionId: string,
): Promise<{ appId: string; updatedAt: Date } | null> {
    const db = getDb();
    const [row] = await db
        .select({
            appId: apps.appId,
            updatedAt: oauthAppSelections.updatedAt,
        })
        .from(oauthAppSelections)
        .innerJoin(apps, eq(apps.id, oauthAppSelections.appId))
        .where(
            and(
                eq(oauthAppSelections.sessionId, sessionId),
                eq(apps.deleted, false),
            ),
        )
        .limit(1);
    return row ?? null;
}

function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/* SQL twin of mediaKind() in media/kind.ts; keep the two in step. The kinds
   never overlap: image and video go by type prefix, pdf is any other type
   that names pdf, and other is everything left. */
function mediaKindCondition(kind: MediaKind): SQL {
    const mimeType = sql`lower(${media.mimeType})`;
    const isImage = sql`${mimeType} like 'image/%'`;
    const isVideo = sql`${mimeType} like 'video/%'`;
    const namesPdf = sql`${mimeType} like '%pdf%'`;
    if (kind === "image") return sql`(${isImage})`;
    if (kind === "video") return sql`(${isVideo})`;
    if (kind === "pdf") {
        return sql`(not (${isImage}) and not (${isVideo}) and ${namesPdf})`;
    }
    return sql`(not (${isImage}) and not (${isVideo}) and not (${namesPdf}))`;
}

/* Media with no group, uploaded before unique paths or without one, sit at
   the root: a missing or empty group is the folder `/`. Written against
   `lower(group)` so the path lookup index serves it. */
const groupIsRoot = sql`(lower(${media.group}) is null or lower(${media.group}) in ('', '/'))`;

/** Media in `folder` or below it, ignoring case. `/` is every media whose
 * group is a folder, and every media with no group. `group` is the column
 * holding the group: the media's, or a tombstone's. */
export function folderCondition(
    folder: string,
    group: SQL | AnyColumn = media.group,
): SQL {
    if (folder === "/") {
        return sql`(lower(${group}) is null or lower(${group}) = '' or ${group} like '/%')`;
    }
    return sql`(lower(${group}) = lower(${folder}) or lower(${group}) like lower(${`${escapeLike(folder)}/%`}))`;
}

/** A media's folder as a path: its group with a leading slash and no
 * trailing one, `/` for none. A free-text group such as `avatars` reads
 * as the folder `/avatars`, so browsing by folder never hides a file. */
function folderOf(group: SQL | AnyColumn = media.group): SQL {
    return sql`coalesce(nullif(rtrim(case when left(${group}, 1) = '/' then ${group} else '/' || coalesce(${group}, '') end, '/'), ''), '/')`;
}

/** Media directly in `folder` (normalized), not in the folders below it,
 * ignoring case. */
export function inFolderCondition(folder: string): SQL {
    return sql`lower(${folderOf()}) = lower(${folder})`;
}

export interface FolderEntry {
    /** The folder's own name, as first written. */
    name: string;
    path: string;
    /** Files in it and in the folders below it. */
    files: number;
    size: number;
}

/** At most this many folders are listed in one folder. */
export const MAX_FOLDERS_LISTED = 1000;

/** The folders directly inside `folder` (normalized), by name, ignoring
 * case. Folders exist only through the files in them. */
export async function listFolders(input: {
    userId: string;
    appId: string;
    folder: string;
}): Promise<FolderEntry[]> {
    const prefix = input.folder === "/" ? "/" : `${input.folder}/`;
    const child = sql`split_part(substr(${folderOf()}, char_length(${prefix}) + 1), '/', 1)`;
    const rows = await getDb()
        .select({
            name: sql<string>`min(${child})`,
            // As stored, not as asked: `/Photos` for a request for `/photos`.
            path: sql<string>`min(left(${folderOf()}, char_length(${prefix})) || ${child})`,
            files: sql<number>`count(*)::int`,
            size: sql<number>`coalesce(sum(${media.size}), 0)::float8`,
        })
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                eq(media.temp, false),
                isNull(media.trashedAt),
                sql`lower(${folderOf()}) like lower(${`${escapeLike(prefix)}%`})`,
                sql`${child} <> ''`,
            ),
        )
        .groupBy(sql`lower(${child})`)
        .orderBy(sql`lower(min(${child}))`)
        .limit(MAX_FOLDERS_LISTED);
    return rows.map((row) => ({
        name: row.name,
        path: row.path,
        files: Number(row.files),
        size: Number(row.size),
    }));
}

/** The ID of the sealed media in the app at `folder` + `fileName`,
 * ignoring case and whether or not it asked for a unique path, or null.
 * Media with no group count as being at `/`.
 * `exceptRowId` leaves out the media being sealed. */
export async function findSealedMediaIdAtPath(
    input: {
        appId: string;
        folder: string;
        fileName: string;
        exceptRowId?: string;
    },
    db: Pick<AppDb, "select"> = getDb(),
): Promise<string | null> {
    return (await findSealedMediaAtPath(input, db))?.mediaId ?? null;
}

/** Like `findSealedMediaIdAtPath`, with the media's version and SHA-256. */
export async function findSealedMediaAtPath(
    input: {
        appId: string;
        folder: string;
        fileName: string;
        exceptRowId?: string;
    },
    db: Pick<AppDb, "select"> = getDb(),
): Promise<{ mediaId: string; version: number; sha256: string | null } | null> {
    const filters = [
        eq(media.appId, input.appId),
        eq(media.temp, false),
        isNull(media.trashedAt),
        input.folder === "/"
            ? groupIsRoot
            : sql`lower(${media.group}) = lower(${input.folder})`,
        sql`lower(${media.originalFileName}) = lower(${input.fileName})`,
    ];
    if (input.exceptRowId) filters.push(ne(media.id, input.exceptRowId));
    const [row] = await db
        .select({
            mediaId: media.mediaId,
            version: media.version,
            sha256: media.sha256,
        })
        .from(media)
        .where(and(...filters))
        .limit(1);
    return row ?? null;
}

/** True for the error Postgres raises when a sealed unique-path media takes
 * a path another one in the app already has. */
export function isPathTakenViolation(err: unknown): boolean {
    let current: any = err;
    for (let depth = 0; current && depth < 5; depth++) {
        if (
            current.code === "23505" &&
            current.constraint === "media_app_unique_path_idx"
        ) {
            return true;
        }
        current = current.cause;
    }
    return false;
}

export async function createMediaRecord(
    input: Omit<
        MediaRecord,
        | "id"
        | "_id"
        | "createdAt"
        | "updatedAt"
        | "processingStatus"
        | "processingError"
        | "sha256"
        | "uniquePath"
        | "version"
    > & {
        id?: string;
        sha256?: string | null;
        uniquePath?: boolean;
        createdAt?: Date;
        processingStatus?: ProcessingStatus;
    },
): Promise<MediaRecord> {
    const db = getDb();
    const timestamp = input.createdAt || now();
    const [row] = await db
        .insert(media)
        .values({
            id: input.id || randomUUID(),
            fileName: input.fileName,
            mediaId: input.mediaId,
            userId: input.userId,
            appId: input.appId,
            originalFileName: input.originalFileName,
            mimeType: input.mimeType,
            size: input.size,
            thumbnailGenerated: input.thumbnailGenerated,
            accessControl: input.accessControl,
            group: input.group,
            caption: input.caption,
            temp: input.temp,
            sha256: input.sha256 ?? null,
            uniquePath: input.uniquePath ?? false,
            ...(input.processingStatus
                ? { processingStatus: input.processingStatus }
                : {}),
            createdAt: timestamp,
            updatedAt: input.createdAt || timestamp,
        })
        .returning();
    if (!row) throw new Error("Failed to create media");
    return mapMedia(row);
}

export async function getMediaRecord(input: {
    userId: string;
    appId: string;
    mediaId: string;
}): Promise<MediaRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                eq(media.mediaId, input.mediaId),
                eq(media.uploaded, true),
                isNull(media.trashedAt),
            ),
        )
        .limit(1);
    return row ? mapMedia(row) : null;
}

export async function countMedia(input: {
    userId: string;
    appId: string;
    access?: "public" | "private";
    group?: string;
    search?: string;
    kind?: MediaKind;
    sha256?: string;
    /** Normalized folder; matches it and everything below, ignoring case. */
    folder?: string;
    /** Normalized folder; only media directly in it, ignoring case. */
    inFolder?: string;
}): Promise<number> {
    const db = getDb();
    const filters = [
        eq(media.userId, input.userId),
        eq(media.appId, input.appId),
        eq(media.temp, false),
        isNull(media.trashedAt),
    ];
    if (input.access) filters.push(eq(media.accessControl, input.access));
    if (input.group && input.group.trim()) {
        filters.push(like(media.group, `${escapeLike(input.group.trim())}%`));
    }
    if (input.search?.trim()) {
        filters.push(
            ilike(
                media.originalFileName,
                `%${escapeLike(input.search.trim())}%`,
            ),
        );
    }
    if (input.kind) filters.push(mediaKindCondition(input.kind));
    if (input.sha256) filters.push(eq(media.sha256, input.sha256));
    if (input.folder) filters.push(folderCondition(input.folder));
    if (input.inFolder) filters.push(inFolderCondition(input.inFolder));
    const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(media)
        .where(and(...filters));
    return Number(row?.count ?? 0);
}

export async function listMedia(input: {
    userId: string;
    appId: string;
    access?: "public" | "private";
    group?: string;
    page?: number;
    recordsPerPage?: number;
    search?: string;
    kind?: MediaKind;
    sha256?: string;
    /** Normalized folder; matches it and everything below, ignoring case. */
    folder?: string;
    /** Normalized folder; only media directly in it, ignoring case. */
    inFolder?: string;
    sort?: "newest" | "oldest" | "name" | "largest";
}): Promise<MediaRecord[]> {
    const db = getDb();
    const limit = input.recordsPerPage || 10;
    const offset = input.page ? (input.page - 1) * limit : 0;
    const filters = [
        eq(media.userId, input.userId),
        eq(media.appId, input.appId),
        eq(media.temp, false),
        isNull(media.trashedAt),
    ];
    if (input.access) filters.push(eq(media.accessControl, input.access));
    if (input.group && input.group.trim()) {
        filters.push(like(media.group, `${escapeLike(input.group.trim())}%`));
    }
    if (input.search?.trim()) {
        filters.push(
            ilike(
                media.originalFileName,
                `%${escapeLike(input.search.trim())}%`,
            ),
        );
    }
    if (input.kind) filters.push(mediaKindCondition(input.kind));
    if (input.sha256) filters.push(eq(media.sha256, input.sha256));
    if (input.folder) filters.push(folderCondition(input.folder));
    if (input.inFolder) filters.push(inFolderCondition(input.inFolder));
    const orderBy =
        input.sort === "oldest"
            ? asc(media.createdAt)
            : input.sort === "name"
              ? asc(media.originalFileName)
              : input.sort === "largest"
                ? desc(media.size)
                : desc(media.createdAt);
    const rows = await db
        .select()
        .from(media)
        .where(and(...filters))
        .orderBy(orderBy, desc(media.mediaId))
        .limit(limit)
        .offset(offset);
    return rows.map(mapMedia);
}

/** Bytes an account occupies. Pass a transaction as `db` to count inside
 * it, without taking another pool connection. */
export async function totalMediaSize(
    input: {
        userId: string;
        appId?: string;
    },
    db: Pick<AppDb, "select"> = getDb(),
): Promise<number> {
    // Unsealed uploads occupy storage too. Skipping them let an account stack
    // uploads past its quota before sealing. Media of deleted apps doesn't
    // count: the `app.purge` job is removing it (issue #324).
    const filters = [
        eq(media.userId, input.userId),
        sql`not exists (select 1 from ${apps} where ${apps.id} = ${media.appId} and ${apps.deleted})`,
    ];
    if (input.appId) filters.push(eq(media.appId, input.appId));
    const [row] = await db
        .select({ total: sql<number>`coalesce(sum(${media.size}), 0)::float8` })
        .from(media)
        .where(and(...filters));
    // Ready derivatives (posters, HLS and captions) take space too.
    // Thumbnails never counted, and still don't: storage stays the bytes
    // clients uploaded plus what processing made from them.
    const [derived] = await db
        .select({
            total: sql<number>`coalesce(sum(${derivatives.size}), 0)::float8`,
        })
        .from(derivatives)
        .innerJoin(media, eq(media.id, derivatives.mediaId))
        .where(
            and(
                eq(derivatives.status, "ready"),
                ne(derivatives.name, "thumbnail"),
                ...filters,
            ),
        );
    return Number(row?.total ?? 0) + Number(derived?.total ?? 0);
}

export async function listAppMediaSummaries(
    userId: string,
    appId?: string,
): Promise<AppMediaSummary[]> {
    const db = getDb();
    const filters = [
        eq(media.userId, userId),
        eq(media.temp, false),
        isNull(media.trashedAt),
    ];
    if (appId) filters.push(eq(media.appId, appId));
    const countOf = (kind: MediaKind) =>
        sql<number>`count(*) filter (where ${mediaKindCondition(kind)})::int`;
    const storageOf = (kind: MediaKind) =>
        sql<number>`coalesce(sum(${media.size}) filter (where ${mediaKindCondition(kind)}), 0)::float8`;
    const rows = await db
        .select({
            appId: media.appId,
            count: sql<number>`count(*)::int`,
            storage: sql<number>`coalesce(sum(${media.size}), 0)::float8`,
            images: countOf("image"),
            videos: countOf("video"),
            pdfs: countOf("pdf"),
            others: countOf("other"),
            imageStorage: storageOf("image"),
            videoStorage: storageOf("video"),
            pdfStorage: storageOf("pdf"),
            otherStorage: storageOf("other"),
            lastUpload: sql<Date | null>`max(${media.createdAt})`,
        })
        .from(media)
        .where(and(...filters))
        .groupBy(media.appId);

    return rows.map((row) => ({
        ...row,
        count: Number(row.count),
        storage: Number(row.storage),
        images: Number(row.images),
        videos: Number(row.videos),
        pdfs: Number(row.pdfs),
        others: Number(row.others),
        imageStorage: Number(row.imageStorage),
        videoStorage: Number(row.videoStorage),
        pdfStorage: Number(row.pdfStorage),
        otherStorage: Number(row.otherStorage),
        lastUpload: row.lastUpload ? new Date(row.lastUpload) : null,
    }));
}

export async function listMediaRecordsByIds(input: {
    userId: string;
    appId: string;
    mediaIds: string[];
    /** Also media in the trash (issue #320). */
    includeTrashed?: boolean;
}): Promise<MediaRecord[]> {
    if (input.mediaIds.length === 0) return [];
    const db = getDb();
    const rows = await db
        .select()
        .from(media)
        .where(
            and(
                eq(media.userId, input.userId),
                eq(media.appId, input.appId),
                inArray(media.mediaId, input.mediaIds),
                eq(media.uploaded, true),
                input.includeTrashed ? undefined : isNull(media.trashedAt),
            ),
        );
    return rows.map(mapMedia);
}

/**
 * Up to `limit` of an app's media rows, finished uploads or not, ordered by
 * row ID and starting after `afterId`. For the `app.purge` job.
 */
export async function listAppMediaForPurge(input: {
    appRowId: string;
    afterId?: string;
    limit: number;
}): Promise<MediaRecord[]> {
    const db = getDb();
    const filters = [eq(media.appId, input.appRowId)];
    if (input.afterId) filters.push(gt(media.id, input.afterId));
    const rows = await db
        .select()
        .from(media)
        .where(and(...filters))
        .orderBy(asc(media.id))
        .limit(input.limit);
    return rows.map(mapMedia);
}

/** How many media rows an app has, finished uploads or not. */
export async function countAppMediaRows(appRowId: string): Promise<number> {
    const db = getDb();
    const [row] = await db
        .select({ count: count() })
        .from(media)
        .where(eq(media.appId, appRowId));
    return Number(row?.count ?? 0);
}

export async function deleteMediaRecord(
    userId: string,
    mediaId: string,
): Promise<void> {
    const db = getDb();
    await db
        .delete(media)
        .where(and(eq(media.userId, userId), eq(media.mediaId, mediaId)));
}

/** Deletes a media row only while `token` still holds its claim (a
 * conditional delete, issue #309). False when the claim was lost. */
export async function deleteClaimedMediaRecord(input: {
    mediaRowId: string;
    token: string;
}): Promise<boolean> {
    const rows = await getDb()
        .delete(media)
        .where(
            and(
                eq(media.id, input.mediaRowId),
                eq(media.sealClaim, input.token),
            ),
        )
        .returning({ id: media.id });
    return rows.length > 0;
}

/** What `claimSeal` found. `claimed` carries the row's internal ID. */
export type SealClaim =
    | { status: "claimed"; mediaRowId: string }
    | { status: "sealed" }
    /** A replacement upload whose content already went to `mediaId`. */
    | { status: "replaced"; mediaId: string }
    | { status: "busy" }
    | { status: "missing" };

/**
 * Claims a temp media row for one seal attempt (D5, step 1): sets
 * `seal_claim` to `token` and `sealing_until` to `claimMs` from now, unless
 * another attempt holds a claim that hasn't expired. One statement, so no
 * transaction or row lock outlives it.
 */
export async function claimSeal(input: {
    userId: string;
    appId: string;
    mediaId: string;
    token: string;
    claimMs: number;
}): Promise<SealClaim> {
    const db = getDb();
    const owned = and(
        eq(media.userId, input.userId),
        eq(media.appId, input.appId),
        eq(media.mediaId, input.mediaId),
        eq(media.uploaded, true),
    );
    const claimed = await db
        .update(media)
        .set({
            sealClaim: input.token,
            sealingUntil: sql`now() + make_interval(secs => ${input.claimMs / 1000})`,
        })
        .where(
            and(
                owned,
                eq(media.temp, true),
                isNull(media.replacedAt),
                or(
                    isNull(media.sealingUntil),
                    lt(media.sealingUntil, sql`now()`),
                ),
            ),
        )
        .returning({ id: media.id });
    if (claimed.length > 0) {
        return { status: "claimed", mediaRowId: claimed[0].id };
    }
    const [row] = await db
        .select({
            temp: media.temp,
            replacedAt: media.replacedAt,
            replacesMediaId: media.replacesMediaId,
        })
        .from(media)
        .where(owned)
        .limit(1);
    if (!row) return { status: "missing" };
    if (row.replacedAt && row.replacesMediaId) {
        return { status: "replaced", mediaId: row.replacesMediaId };
    }
    return row.temp ? { status: "busy" } : { status: "sealed" };
}

/**
 * Extends a seal attempt's claim by `claimMs` from now. False when the
 * attempt no longer holds it: another attempt took it over, the seal
 * committed, or the row is gone.
 */
export async function renewSealClaim(input: {
    mediaRowId: string;
    token: string;
    claimMs: number;
}): Promise<boolean> {
    const rows = await getDb()
        .update(media)
        .set({
            sealingUntil: sql`now() + make_interval(secs => ${input.claimMs / 1000})`,
        })
        .where(
            and(
                eq(media.id, input.mediaRowId),
                eq(media.sealClaim, input.token),
            ),
        )
        .returning({ id: media.id });
    return rows.length > 0;
}

/** Gives up a seal attempt's claim after it failed, so a retry needn't
 * wait for it to expire. Does nothing if the attempt no longer holds it. */
export async function releaseSealClaim(input: {
    mediaRowId: string;
    token: string;
}): Promise<void> {
    await getDb()
        .update(media)
        .set({ sealClaim: null, sealingUntil: null })
        .where(
            and(
                eq(media.id, input.mediaRowId),
                eq(media.sealClaim, input.token),
            ),
        );
}

/**
 * Commits a seal attempt (D5, step 5) in one short transaction: locks the
 * row, checks the claim is still `token`'s, then clears `temp` and the
 * claim and records the processing status. `webp` replaces the file's name,
 * type and size when the attempt produced one; otherwise they keep the
 * original's. `inTransaction` runs in the same transaction, after the row is
 * sealed.
 */
export async function commitSeal(input: {
    mediaRowId: string;
    token: string;
    processingStatus: "ready" | "failed" | "processing";
    processingError?: string;
    webp?: {
        fileName: string;
        mimeType: string;
        size: number;
        /** The WebP's SHA-256; it replaces the original's. */
        sha256: string;
    };
    /** Read before the commit (D2); null when it couldn't be read. */
    metadata: MediaMetadata | null;
    inTransaction: (tx: Executor, mediaRowId: string) => Promise<void>;
}): Promise<"committed" | "lost" | "missing" | "path_taken"> {
    try {
        return await commitSealTransaction(input);
    } catch (err) {
        // Two seals of different media at one path committed at once.
        if (isPathTakenViolation(err)) return "path_taken";
        throw err;
    }
}

async function commitSealTransaction(
    input: Parameters<typeof commitSeal>[0],
): Promise<"committed" | "lost" | "missing" | "path_taken"> {
    return await getDb().transaction(async (tx) => {
        const [row] = await tx
            .select({
                sealClaim: media.sealClaim,
                temp: media.temp,
                appId: media.appId,
                uniquePath: media.uniquePath,
                group: media.group,
                originalFileName: media.originalFileName,
            })
            .from(media)
            .where(eq(media.id, input.mediaRowId))
            .for("update");
        if (!row) return "missing";
        if (!row.temp || row.sealClaim !== input.token) return "lost";
        // The unique index refuses a race that this check misses.
        if (
            row.uniquePath &&
            (await findSealedMediaIdAtPath(
                {
                    appId: row.appId,
                    folder: row.group ?? "/",
                    fileName: row.originalFileName,
                    exceptRowId: input.mediaRowId,
                },
                tx,
            ))
        ) {
            return "path_taken";
        }
        await tx
            .update(media)
            .set({
                temp: false,
                sealClaim: null,
                sealingUntil: null,
                processingStatus: input.processingStatus,
                processingError: input.processingError ?? null,
                metadata: input.metadata,
                ...(input.webp
                    ? {
                          fileName: input.webp.fileName,
                          mimeType: input.webp.mimeType,
                          size: input.webp.size,
                          sha256: input.webp.sha256,
                      }
                    : {}),
                updatedAt: now(),
            })
            .where(eq(media.id, input.mediaRowId));
        await input.inTransaction(tx, input.mediaRowId);
        return "committed";
    });
}

/**
 * Records an upload as it starts: a temp row that nothing else shows or
 * returns until `completeUploadingMediaRecord` marks it uploaded. `size` is
 * the declared size, so it counts toward storage while the upload runs.
 */
export async function createUploadingMediaRecord(input: {
    mediaId: string;
    userId: string;
    appId: string;
    fileName: string;
    originalFileName: string;
    mimeType: string;
    size: number;
}): Promise<void> {
    const db = getDb();
    const timestamp = now();
    await db.insert(media).values({
        id: randomUUID(),
        fileName: input.fileName,
        mediaId: input.mediaId,
        userId: input.userId,
        appId: input.appId,
        originalFileName: input.originalFileName,
        mimeType: input.mimeType,
        size: input.size,
        thumbnailGenerated: false,
        accessControl: "private",
        temp: true,
        uploaded: false,
        processingStatus: "pending",
        createdAt: timestamp,
        updatedAt: timestamp,
    });
}

/** Marks an upload finished with its final details. Returns the row's ID, or
 * null when the row is gone, for example because the temp cleanup job
 * expired it. */
export async function completeUploadingMediaRecord(input: {
    mediaId: string;
    fileName: string;
    mimeType: string;
    size: number;
    /** Hashed while the upload streamed; null when it wasn't. */
    sha256?: string | null;
    /** The upload asked for a unique path. Its group and originalFileName
     * are normalized and checked again at seal. */
    uniquePath?: boolean;
    /** Replaces the name given when the upload started (a unique path's
     * normalized name). */
    originalFileName?: string;
    thumbnailGenerated: boolean;
    /** The thumbnail's size, recorded as its `thumbnail` derivative. */
    thumbnailSize?: number;
    accessControl: "public" | "private";
    group?: string;
    caption?: string;
    /** A replacement upload: the media whose content it replaces. */
    replacesMediaId?: string;
    /** And the version that media must still have at seal (issue #309). */
    replacesVersion?: number;
}): Promise<string | null> {
    return await getDb().transaction(async (tx) => {
        const rows = await tx
            .update(media)
            .set({
                replacesMediaId: input.replacesMediaId ?? null,
                replacesVersion: input.replacesVersion ?? null,
                fileName: input.fileName,
                mimeType: input.mimeType,
                size: input.size,
                sha256: input.sha256 ?? null,
                uniquePath: input.uniquePath ?? false,
                ...(input.originalFileName
                    ? { originalFileName: input.originalFileName }
                    : {}),
                thumbnailGenerated: input.thumbnailGenerated,
                accessControl: input.accessControl,
                group: input.group ?? null,
                caption: input.caption ?? null,
                uploaded: true,
                updatedAt: now(),
            })
            .where(
                and(
                    eq(media.mediaId, input.mediaId),
                    eq(media.uploaded, false),
                ),
            )
            .returning({ id: media.id });
        if (rows.length === 0) return null;
        if (input.thumbnailGenerated) {
            await recordThumbnailDerivative(tx, {
                mediaRowId: rows[0].id,
                size: input.thumbnailSize ?? 0,
            });
        }
        return rows[0].id;
    });
}

/** Removes the row of an upload that failed or was rejected. Returns false
 * when there was no unfinished row, for example because it just finished. */
export async function deleteUploadingMediaRecord(
    mediaId: string,
): Promise<boolean> {
    const db = getDb();
    const rows = await db
        .delete(media)
        .where(and(eq(media.mediaId, mediaId), eq(media.uploaded, false)))
        .returning({ id: media.id });
    return rows.length > 0;
}

/** Marks an unfinished upload as still active, so the stale-upload sweep
 * leaves it alone. */
export async function touchUploadingMediaRecord(
    mediaId: string,
): Promise<void> {
    const db = getDb();
    await db
        .update(media)
        .set({ updatedAt: now() })
        .where(and(eq(media.mediaId, mediaId), eq(media.uploaded, false)));
}

/** No unexpired tus upload is writing this media. */
function noLiveTusUpload(): SQL {
    return sql`not exists (
        select 1 from ${tusUploads}
        where ${tusUploads.mediaId} = ${media.mediaId}
        and (${tusUploads.expiresAt} is null or ${tusUploads.expiresAt} > now())
    )`;
}

/**
 * Unfinished uploads with no activity since `cutoff`: the server died while
 * receiving them. A tus upload stays resumable until its tus row expires, so
 * one with a live tus row is never stale here; the tus cleanup handles it.
 */
export async function listStaleUploadingMedia(
    cutoff: Date,
): Promise<MediaRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(media)
        .where(
            and(
                eq(media.uploaded, false),
                lt(media.updatedAt, cutoff),
                noLiveTusUpload(),
            ),
        );
    return rows.map(mapMedia);
}

/** The declared size an unfinished upload is holding, or null. */
export async function getUploadingMediaSize(
    mediaId: string,
): Promise<number | null> {
    const db = getDb();
    const [row] = await db
        .select({ size: media.size })
        .from(media)
        .where(and(eq(media.mediaId, mediaId), eq(media.uploaded, false)))
        .limit(1);
    return row ? Number(row.size) : null;
}

export async function listExpiredTempMedia(
    cutoff: Date,
): Promise<MediaRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(media)
        .where(
            and(
                eq(media.temp, true),
                lt(media.createdAt, cutoff),
                // An unfinished tus upload stays resumable until its tus row
                // expires; the tus cleanup removes it then.
                or(eq(media.uploaded, true), noLiveTusUpload()),
            ),
        );
    return rows.map(mapMedia);
}

export async function deleteMediaById(id: string): Promise<void> {
    const db = getDb();
    await db.delete(media).where(eq(media.id, id));
}

export async function getMediaSettingsRecord(
    userId: string,
    appId: string,
): Promise<MediaSettingsRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(mediaSettings)
        .where(
            and(
                eq(mediaSettings.userId, userId),
                eq(mediaSettings.appId, appId),
            ),
        )
        .limit(1);
    if (!row) return null;
    return {
        userId: row.userId,
        appId: row.appId,
        useWebP: row.useWebP ?? undefined,
        webpOutputQuality: row.webpOutputQuality ?? undefined,
        videoStreaming: row.videoStreaming ?? null,
        hlsRenditions: row.hlsRenditions ?? null,
        generateCaptions: row.generateCaptions ?? null,
    };
}

/** How many of the account's apps have video streaming on (`hls` or
 * `mp4`). The billing page warns about them before a downgrade. */
export async function countVideoStreamingApps(userId: string): Promise<number> {
    const db = getDb();
    const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(mediaSettings)
        .innerJoin(apps, eq(apps.id, mediaSettings.appId))
        .where(
            and(
                eq(mediaSettings.userId, userId),
                eq(apps.deleted, false),
                inArray(mediaSettings.videoStreaming, ["hls", "mp4"]),
            ),
        );
    return row?.count ?? 0;
}

export async function upsertMediaSettings(
    input: MediaSettingsRecord,
): Promise<void> {
    const db = getDb();
    await db
        .insert(mediaSettings)
        .values({
            id: randomUUID(),
            userId: input.userId,
            appId: input.appId,
            useWebP: input.useWebP,
            webpOutputQuality: input.webpOutputQuality,
            videoStreaming: input.videoStreaming,
            hlsRenditions: input.hlsRenditions,
            generateCaptions: input.generateCaptions,
        })
        .onConflictDoUpdate({
            target: mediaSettings.appId,
            set: {
                useWebP: input.useWebP,
                webpOutputQuality: input.webpOutputQuality,
                videoStreaming: input.videoStreaming,
                hlsRenditions: input.hlsRenditions,
                generateCaptions: input.generateCaptions,
            },
        });
}

export async function createSignature(input: {
    userId: string;
    appId: string;
    apiKeyId?: string;
    group?: string;
    replacesMediaId?: string;
    id?: string;
    signature?: string;
    validTill?: Date;
    createdAt?: Date;
}): Promise<SignatureRecord> {
    const db = getDb();
    const [row] = await db
        .insert(signatures)
        .values({
            id: input.id || randomUUID(),
            userId: input.userId,
            appId: input.appId,
            apiKeyId: input.apiKeyId,
            signature: input.signature || getUniqueId(SIGNATURE_LENGTH),
            validTill:
                input.validTill ||
                new Date(Date.now() + SIGNATURE_VALIDITY_MINUTES * 60000),
            group: input.group,
            replacesMediaId: input.replacesMediaId ?? null,
            createdAt: input.createdAt || now(),
        })
        .returning();
    if (!row) throw new Error("Failed to create signature");
    return mapSignature(row);
}

function mapSignature(row: typeof signatures.$inferSelect): SignatureRecord {
    return {
        id: row.id,
        userId: row.userId,
        appId: row.appId,
        apiKeyId: row.apiKeyId ?? undefined,
        signature: row.signature,
        validTill: row.validTill,
        group: row.group || undefined,
        replacesMediaId: row.replacesMediaId ?? undefined,
    };
}

/** The signature, if its app is not deleted and the key that minted it (if
 * any) is not revoked. Expiry is left to the caller. */
export async function getSignature(
    signature: string,
): Promise<ActiveSignatureRecord | null> {
    const db = getDb();
    const [row] = await db
        .select({
            signature: signatures,
            ownerActive: profiles.active,
        })
        .from(signatures)
        .innerJoin(apps, eq(apps.id, signatures.appId))
        .innerJoin(profiles, eq(profiles.userId, apps.userId))
        .leftJoin(apiKeys, eq(apiKeys.id, signatures.apiKeyId))
        .where(
            and(
                eq(signatures.signature, signature),
                eq(apps.deleted, false),
                or(isNull(signatures.apiKeyId), isNull(apiKeys.revokedAt)),
            ),
        )
        .limit(1);
    if (!row) return null;
    return { ...mapSignature(row.signature), ownerActive: row.ownerActive };
}

export async function deleteSignatureById(id: string): Promise<void> {
    const db = getDb();
    await db.delete(signatures).where(eq(signatures.id, id));
}

export async function deleteSignatureValue(signature: string): Promise<void> {
    const db = getDb();
    await db.delete(signatures).where(eq(signatures.signature, signature));
}

export async function deleteExpiredSignatures(userId: string): Promise<void> {
    const db = getDb();
    await db
        .delete(signatures)
        .where(
            and(eq(signatures.userId, userId), lt(signatures.validTill, now())),
        );
}

export async function createTusUploadRecord(input: {
    uploadId: string;
    mediaId: string;
    userId: string;
    appId: string;
    uploadLength: number;
    metadata: TusMetadata;
    signature?: string;
    expiresAt: Date;
}): Promise<TusUploadRecord> {
    const db = getDb();
    const timestamp = now();
    const [row] = await db
        .insert(tusUploads)
        .values({
            id: randomUUID(),
            uploadId: input.uploadId,
            userId: input.userId,
            appId: input.appId,
            mediaId: input.mediaId,
            uploadLength: input.uploadLength,
            metadata: input.metadata,
            signature: input.signature,
            isComplete: false,
            expiresAt: input.expiresAt,
            createdAt: timestamp,
            updatedAt: timestamp,
        })
        .returning();
    if (!row) throw new Error("Failed to create tus upload");
    return mapTus(row);
}

function mapTus(row: typeof tusUploads.$inferSelect): TusUploadRecord {
    return {
        id: row.id,
        _id: row.id,
        uploadId: row.uploadId,
        userId: row.userId,
        appId: row.appId,
        mediaId: row.mediaId || undefined,
        uploadLength: row.uploadLength,
        metadata: row.metadata as TusMetadata,
        signature: row.signature || undefined,
        isComplete: row.isComplete,
        expiresAt: row.expiresAt || undefined,
        createdAt: row.createdAt,
    };
}

export async function getTusUploadRecord(
    uploadId: string,
): Promise<TusUploadRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(tusUploads)
        .where(eq(tusUploads.uploadId, uploadId))
        .limit(1);
    return row ? mapTus(row) : null;
}

export async function markTusComplete(uploadId: string): Promise<void> {
    const db = getDb();
    await db
        .update(tusUploads)
        .set({ isComplete: true, updatedAt: now() })
        .where(eq(tusUploads.uploadId, uploadId));
}

export async function deleteTusUploadRecord(uploadId: string): Promise<void> {
    const db = getDb();
    await db.delete(tusUploads).where(eq(tusUploads.uploadId, uploadId));
}

export async function listTusByUser(
    userId: string,
): Promise<TusUploadRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(tusUploads)
        .where(eq(tusUploads.userId, userId))
        .orderBy(desc(tusUploads.createdAt));
    return rows.map(mapTus);
}

export async function listExpiredTus(before: Date): Promise<TusUploadRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(tusUploads)
        .where(lt(tusUploads.expiresAt, before));
    return rows.map(mapTus);
}

export async function deleteTusById(id: string): Promise<void> {
    const db = getDb();
    await db.delete(tusUploads).where(eq(tusUploads.id, id));
}

export async function seedWebOAuthClient(input: {
    redirectUris: string[];
}): Promise<void> {
    const db = getDb();
    const existing = await db
        .select({ id: oauthClient.id })
        .from(oauthClient)
        .where(eq(oauthClient.clientId, "web-client"))
        .limit(1);
    if (existing[0]) return;
    const timestamp = now();
    await db.insert(oauthClient).values({
        id: randomUUID(),
        clientId: "web-client",
        name: "MediaLit Web",
        redirectUris: input.redirectUris,
        skipConsent: true,
        disabled: false,
        tokenEndpointAuthMethod: "none",
        grantTypes: ["authorization_code", "refresh_token"],
        responseTypes: ["code"],
        requirePKCE: true,
        scopes: ["openid", "profile", "email", "offline_access"],
        createdAt: timestamp,
        updatedAt: timestamp,
    });
}

/** A media row whose main file the `media.hash` job reads. */
export async function getMediaRowForHashing(mediaRowId: string): Promise<{
    mediaId: string;
    fileName: string;
    mimeType: string;
    accessControl: string;
    temp: boolean;
    uploaded: boolean;
    sha256: string | null;
    contentVersion: number;
} | null> {
    const [row] = await getDb()
        .select({
            mediaId: media.mediaId,
            fileName: media.fileName,
            mimeType: media.mimeType,
            accessControl: media.accessControl,
            temp: media.temp,
            uploaded: media.uploaded,
            sha256: media.sha256,
            contentVersion: media.contentVersion,
        })
        .from(media)
        .where(eq(media.id, mediaRowId))
        .limit(1);
    return row ?? null;
}

/**
 * Records the hash the `media.hash` job read. Only fills a missing hash, and
 * only while the row still names the file that was read: a WebP conversion
 * at seal changes the name and type and records its own hash, and a
 * replacement upload changes the content version even when it keeps the
 * name and type. Publishing copies the bytes unchanged, so a hash read
 * before it still holds.
 */
export async function setMissingMediaSha256(input: {
    mediaRowId: string;
    fileName: string;
    mimeType: string;
    /** The content version the job read before hashing. */
    contentVersion: number;
    sha256: string;
}): Promise<boolean> {
    const rows = await getDb()
        .update(media)
        .set({ sha256: input.sha256 })
        .where(
            and(
                eq(media.id, input.mediaRowId),
                eq(media.fileName, input.fileName),
                eq(media.mimeType, input.mimeType),
                eq(media.contentVersion, input.contentVersion),
                eq(media.uploaded, true),
                isNull(media.sha256),
            ),
        )
        .returning({ id: media.id });
    return rows.length > 0;
}

/**
 * Uploaded media with no hash, oldest first, skipping rows a `media.hash`
 * job is working on or already gave up on. `createdBefore` leaves uploads
 * that just finished to the hash their own upload queued.
 */
export async function listMediaMissingSha256(input: {
    createdBefore: Date;
    limit: number;
}): Promise<Array<{ id: string; appId: string }>> {
    return await getDb()
        .select({ id: media.id, appId: media.appId })
        .from(media)
        .where(
            and(
                isNull(media.sha256),
                eq(media.uploaded, true),
                lt(media.createdAt, input.createdBefore),
                sql`not exists (select 1 from ${jobs} where ${jobs.mediaId} = ${media.id} and ${jobs.type} = 'media.hash' and ${jobs.status} in ('queued', 'running', 'failed'))`,
            ),
        )
        .orderBy(asc(media.createdAt))
        .limit(input.limit);
}

/** Queued and running `media.hash` jobs. */
export async function countMediaHashJobsInFlight(): Promise<number> {
    const [row] = await getDb()
        .select({ count: count() })
        .from(jobs)
        .where(
            and(
                eq(jobs.type, "media.hash"),
                inArray(jobs.status, ["queued", "running"]),
            ),
        );
    return Number(row?.count ?? 0);
}
