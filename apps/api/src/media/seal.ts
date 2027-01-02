/**
 * Seal (pipelines-phase-0.md, D5): claim the media, convert it to WebP when
 * the app or the seal's override asks for it, publish it to its final keys, and commit, holding no
 * transaction, row lock or pool connection while converting or copying.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { convertToWebp, ProcessLimitError } from "@medialit/images";
import {
    Constants,
    type MediaWithUserId,
    type ProcessingOverride,
} from "@medialit/models";
import {
    DISABLE_TAGGING,
    cloudBucket,
    cloudPublicBucket,
    imagePattern,
    DEFAULT_WEBP_QUALITY,
    MEDIA_CACHE_CONTROL,
} from "../config/constants";
import { NOT_ENOUGH_STORAGE } from "../config/strings";
import {
    copyObject,
    downloadObject,
    generateSignedUrl,
    getObjectHead,
    getObjectTagging,
    headObject,
    putObject,
    type CopyParams,
} from "../services/s3";
import logger, { captureException } from "../services/log";
import { imageMetadata, probeMedia, type MediaMetadata } from "./probe";
import { describeError } from "../jobs/errors";
import { trackEvent } from "../services/events";
import { mediaKind } from "./kind";
import { deleteQuietly, makeWorkDir, removeWorkDir } from "./work-files";
import {
    resolveAccountPlan,
    storageLimitFor,
    type AccountPlan,
} from "../billing/entitlements";
import {
    effectiveVideoSettings,
    type VideoSettings,
} from "../media-settings/video";
import {
    captionsInEffect,
    isOverride,
    planProcessing,
    webpInEffect,
    withOverride,
} from "./processing-plan";
import { recordWebpBusy } from "../operations/checks";
import { PathTakenError, joinPath } from "./media-path";
import {
    claimReplaceTarget,
    claimSeal,
    commitReplace,
    commitSeal,
    findReplaceTarget,
    findSealedMediaIdAtPath,
    getDb,
    getMediaSettingsRecord,
    isBackgroundDerivative,
    isMediaBusy,
    listDerivatives,
    releaseSealClaim,
    renewSealClaim,
    type MediaRecord,
} from "@/db";
import {
    afterSealCommit,
    deleteMediaFolders,
    deleteOldDerivativeFiles,
    queueReplacementJobs,
    recordPlannedDerivatives,
} from "./derivatives";
import { queueMediaHash } from "./content-hash";
import { invalidateMediaFiles } from "../services/cdn";
import { queueMediaUpdatedWebhooks } from "../webhooks/delivery";
import {
    MediaBusyError,
    PreconditionFailedError,
    ReplaceTargetGoneError,
} from "./replace";
import { sha256OfFile } from "./content-hash";
import { getMedia, getTotalSpace } from "./queries";
import generateKey from "./utils/generate-key";
import { webpLimits, webpSlots } from "./webp-limits";
import { numberFromEnv } from "../config/env";

/** Thrown when another request holds the seal and didn't finish within
 * `SEAL_WAIT_MS`. The first seal still completes; retrying returns it. */
export const SEAL_IN_PROGRESS =
    "The media is being sealed by another request. Try again shortly.";

export interface SealConfig {
    /** How long a claim lasts without renewal. */
    claimMs: number;
    /** How long a seal waits for another seal's claim. */
    waitMs: number;
    /** How often a waiting seal checks again. */
    pollMs: number;
}

/** `SEAL_CLAIM_MS` (120 s) and `SEAL_WAIT_MS` (15 s), read on each seal. */
export function sealConfig(): SealConfig {
    return {
        claimMs: numberFromEnv("SEAL_CLAIM_MS", 120_000),
        waitMs: numberFromEnv("SEAL_WAIT_MS", 15_000),
        pollMs: 250,
    };
}

/** Test seams: awaited at each step, so tests can stall a seal there. */
export const sealHooks: {
    afterClaim?: (token: string) => Promise<void>;
    beforeSharedWrite?: (token: string, key: string) => Promise<void>;
    beforeCommit?: (token: string) => Promise<void>;
    /** After the commit, before the private bucket is cleaned up. */
    afterCommit?: (token: string) => Promise<void>;
} = {};

class ClaimLost extends Error {
    constructor() {
        super("The seal claim was lost");
    }
}

type WebpOutcome =
    | { kind: "none" }
    | { kind: "converted"; key: string; size: number; sha256: string }
    | {
          kind: "skipped" | "failed";
          reason: string;
          message: string;
      };

/** What a seal that committed did, for its log line and event. */
type SealInput = {
    userId: string;
    appId: string;
    mediaId: string;
    /** The seal request's override of the app's processing settings
     * (pipelines-phase-2.md, D9). Ignored when the media is already sealed. */
    processing?: ProcessingOverride;
};

type SealResult = {
    /** Derivative jobs queued in the commit. */
    jobsQueued: number;
    /** The value in effect: the app's, or the seal's override. */
    videoStreaming: VideoSettings["videoStreaming"];
    generateCaptions: boolean;
    processingOverridden: boolean;
    webp: WebpOutcome["kind"];
    /** Why WebP was skipped or failed. */
    reason?: string;
    /** For a replacement upload: the media it replaced. */
    replaced?: string;
};

/** A seal failure as a fixed class, for the `seal failed` log line. */
/** The folder, name and path of a media that asked for a unique path. */
function uniquePathOf(media: {
    uniquePath?: boolean;
    group?: string | null;
    originalFileName: string;
}): { folder: string; fileName: string; path: string } | undefined {
    if (!media.uniquePath) return undefined;
    const folder = media.group || "/";
    return {
        folder,
        fileName: media.originalFileName,
        path: joinPath(folder, media.originalFileName),
    };
}

function sealFailureReason(err: unknown): string {
    const message = err instanceof Error ? err.message : "";
    if (message === SEAL_IN_PROGRESS) return "timeout";
    if (message === "Media not found") return "media_gone";
    if (message === NOT_ENOUGH_STORAGE) return "not_enough_storage";
    if (err instanceof PathTakenError) return "path_taken";
    if (err instanceof ClaimLost) return "claim_lost";
    if (err instanceof MediaBusyError) return "busy";
    if (err instanceof ReplaceTargetGoneError) return "replace_target_gone";
    return "storage";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Seals temp media. Returns once the media is sealed, by this call or by a
 * concurrent one, with the sealed media's ID: its own, or for a replacement
 * upload (issue #308) the ID of the media it replaced. Throws "Media not
 * found", `NOT_ENOUGH_STORAGE`, or `SEAL_IN_PROGRESS` when another seal
 * held it for longer than `SEAL_WAIT_MS`; for a replacement also
 * `ReplaceTargetGoneError` and `MediaBusyError`.
 */
export async function sealStoredMedia(input: SealInput): Promise<string> {
    const startedAt = Date.now();
    try {
        return await sealOrWait(input, startedAt);
    } catch (err) {
        logger.warn(
            {
                media_id: input.mediaId,
                app_id: input.appId,
                reason: sealFailureReason(err),
                duration_ms: Date.now() - startedAt,
            },
            "seal failed",
        );
        throw err;
    }
}

async function sealOrWait(
    input: SealInput,
    startedAt: number,
): Promise<string> {
    const userId = String(input.userId);
    const { appId, mediaId } = input;
    const media = await getMedia({ userId, appId, mediaId });
    if (!media) throw new Error("Media not found");
    if (!media.temp) return mediaId;
    const replacing = media.replacesMediaId;
    if (replacing && media.replacedAt) return replacing;
    // The media a replacement upload replaces. Checked before any copy to
    // its keys; the commit checks again.
    let target: MediaRecord | undefined;
    if (replacing) {
        target =
            (await findReplaceTarget({ userId, appId, mediaId: replacing })) ??
            undefined;
        if (!target) throw new ReplaceTargetGoneError(replacing);
        if (await isMediaBusy(getDb(), target.id)) {
            throw new MediaBusyError(replacing);
        }
    }
    // Checked before any copy; the commit checks again for a race.
    const unique = uniquePathOf(media);
    if (
        unique &&
        (await findSealedMediaIdAtPath({
            appId,
            folder: unique.folder,
            fileName: unique.fileName,
        }))
    ) {
        throw new PathTakenError(unique.path);
    }

    // The total already includes this unsealed upload. Over the limit means
    // uploads raced past the check at upload time. A replacement frees what
    // it replaces.
    const plan = await resolveAccountPlan({ id: userId });
    const limit = storageLimitFor(plan);
    if ((await getTotalSpace({ userId })) - (target?.size ?? 0) > limit) {
        throw new Error(NOT_ENOUGH_STORAGE);
    }

    const config = sealConfig();
    const deadline = Date.now() + config.waitMs;
    for (;;) {
        const token = randomBytes(16).toString("hex");
        const claim = await claimSeal({
            userId,
            appId,
            mediaId,
            token,
            claimMs: config.claimMs,
        });
        if (claim.status === "claimed") {
            const claimedAt = Date.now();
            const result = await runSeal(
                media,
                appId,
                claim.mediaRowId,
                token,
                config,
                limit,
                plan,
                input.processing,
                target,
            );
            if (result) {
                reportSealed(media, appId, result, {
                    duration_ms: Date.now() - startedAt,
                    wait_ms: claimedAt - startedAt,
                });
            }
            return target?.mediaId ?? mediaId;
        }
        if (claim.status === "sealed") return mediaId;
        if (claim.status === "replaced") return claim.mediaId;
        if (claim.status === "missing") throw new Error("Media not found");
        // Another seal holds an unexpired claim. Wait for it to commit, or
        // for its claim to expire (it died), then take over.
        if (Date.now() >= deadline) throw new Error(SEAL_IN_PROGRESS);
        await sleep(Math.min(config.pollMs, deadline - Date.now()));
    }
}

async function runSeal(
    media: MediaWithUserId & {
        /** For a replacement upload: the version its target must have. */
        replacesVersion?: number;
    },
    appId: string,
    mediaRowId: string,
    token: string,
    config: SealConfig,
    storageLimit: number,
    plan: AccountPlan,
    processing: ProcessingOverride | undefined,
    /** For a replacement upload: the media whose content it replaces. Its
     * keys are the final keys, and it is the media committed. */
    target?: MediaRecord,
): Promise<SealResult | null> {
    const { mediaId } = media;
    const userId = String(media.userId);
    const isPublic =
        (target ?? media).accessControl === Constants.AccessControl.PUBLIC;
    const ext = path.extname(media.fileName).replace(".", "");
    const privateKey = (filename: string) =>
        generateKey({ mediaId, path: Constants.PathKey.PRIVATE, filename });
    const finalId = target?.mediaId ?? mediaId;
    const finalPrivateKey = (filename: string) =>
        generateKey({
            mediaId: finalId,
            path: Constants.PathKey.PRIVATE,
            filename,
        });
    const publicKey = (filename: string) =>
        generateKey({
            mediaId: finalId,
            path: Constants.PathKey.PUBLIC,
            filename,
        });
    const privateMain = privateKey(`main.${ext}`);

    const controller = new AbortController();
    const { signal } = controller;
    let lost = false;
    let committedOk = false;
    // A replacement also claims the media it replaces before writing to its
    // files, so two replacements of one media can't both write to them.
    let targetClaimed = false;
    let targetLost = false;
    const renew = async (): Promise<boolean> => {
        if (lost || targetLost) return false;
        if (committedOk) return true;
        const held = await renewSealClaim({
            mediaRowId,
            token,
            claimMs: config.claimMs,
        });
        if (!held) {
            if (!lost) {
                lost = true;
                controller.abort(new ClaimLost());
            }
            return false;
        }
        if (target && targetClaimed) {
            const targetHeld = await renewSealClaim({
                mediaRowId: target.id,
                token,
                claimMs: config.claimMs,
            });
            if (!targetHeld) {
                if (!targetLost) {
                    targetLost = true;
                    controller.abort(new MediaBusyError(target.mediaId));
                }
                return false;
            }
        }
        return true;
    };
    const renewal = setInterval(() => {
        renew().catch((err) => {
            // A failed renewal isn't a lost claim. The fenced renewal before
            // each shared write decides.
            logger.warn(
                { err, media_id: mediaId },
                "Seal claim renewal failed",
            );
        });
    }, config.claimMs / 4);
    renewal.unref?.();

    // Keys only this attempt writes: `seal/<token>/…`.
    const ownKeys: Array<{ Key: string; Bucket: string }> = [];
    // Final keys this attempt wrote, which another attempt could also write.
    const finalKeys: Array<{ Key: string; Bucket: string }> = [];
    let workDir: string | undefined;

    /** Copies to a final key, renewing the claim right before. */
    const fencedCopy = async (copy: CopyParams) => {
        await sealHooks.beforeSharedWrite?.(token, copy.destinationKey);
        if (!(await renew())) {
            if (targetLost && target) throw new MediaBusyError(target.mediaId);
            throw new ClaimLost();
        }
        finalKeys.push({
            Key: copy.destinationKey,
            Bucket: copy.destinationBucket || cloudBucket,
        });
        await copyObject({
            ...copy,
            CacheControl: MEDIA_CACHE_CONTROL,
            abortSignal: signal,
        });
    };

    try {
        await sealHooks.afterClaim?.(token);
        if (target) {
            // With a version from the upload, only a media still at it is
            // claimed, before anything is written to its files.
            const claimed = await claimReplaceTarget({
                targetRowId: target.id,
                token,
                claimMs: config.claimMs,
                ifVersion: media.replacesVersion ?? undefined,
            });
            if (claimed.status === "stale") {
                if (claimed.version === null) {
                    throw new ReplaceTargetGoneError(target.mediaId);
                }
                throw new PreconditionFailedError(
                    target.mediaId,
                    claimed.version,
                );
            }
            if (claimed.status === "busy") {
                throw new MediaBusyError(target.mediaId);
            }
            targetClaimed = true;
        }
        const settings = await getMediaSettingsRecord(userId, appId);
        const tags = await sourceTags(privateMain);

        // Step 2: convert to this attempt's own key.
        let webp: WebpOutcome = { kind: "none" };
        if (
            webpInEffect(settings?.useWebP, processing) &&
            imagePattern.test(media.mimeType)
        ) {
            workDir = await makeWorkDir("seal");
            webp = await convertMain({
                sourceKey: privateMain,
                destinationKey: privateKey(`seal/${token}/main.webp`),
                workDir,
                quality: settings?.webpOutputQuality || DEFAULT_WEBP_QUALITY,
                tags,
                signal,
                onStored: (Key) => ownKeys.push({ Key, Bucket: cloudBucket }),
            });
        }

        // Step 3: check storage against the WebP size. The original fits
        // (checked before the claim), so a WebP that doesn't is dropped.
        if (webp.kind === "converted") {
            const total = await getTotalSpace({ userId });
            const freed = target?.size ?? 0;
            if (total - freed - media.size + webp.size > storageLimit) {
                webp = {
                    kind: "skipped",
                    reason: "not_enough_storage",
                    message: "Not enough storage for the WebP version",
                };
            }
        }
        if (webp.kind === "skipped" || webp.kind === "failed") {
            if (webp.reason === "busy") recordWebpBusy();
            logger.info(
                { media_id: mediaId, reason: webp.reason },
                "webp skipped",
            );
        }
        const converted = webp.kind === "converted" ? webp : undefined;

        // Step 4: publish to the final keys, fenced.
        if (converted && !isPublic) {
            await fencedCopy({
                sourceKey: converted.key,
                sourceBucket: cloudBucket,
                destinationKey: finalPrivateKey("main.webp"),
                destinationBucket: cloudBucket,
                ContentType: "image/webp",
                Tagging: tags,
            });
        }
        if (isPublic) {
            await fencedCopy({
                sourceKey: converted ? converted.key : privateMain,
                sourceBucket: cloudBucket,
                destinationKey: publicKey(
                    converted ? "main.webp" : `main.${ext}`,
                ),
                destinationBucket: cloudPublicBucket,
                ContentType: converted ? "image/webp" : media.mimeType,
                Tagging: tags,
            });
        }
        // A replacement's original moves to the replaced media's key; a new
        // upload's is already where it stays.
        if (target && !converted && !isPublic) {
            await fencedCopy({
                sourceKey: privateMain,
                sourceBucket: cloudBucket,
                destinationKey: finalPrivateKey(`main.${ext}`),
                destinationBucket: cloudBucket,
                ContentType: media.mimeType,
                Tagging: tags,
            });
        }
        if (media.thumbnailGenerated) {
            await fencedCopy({
                sourceKey: privateKey("thumb.webp"),
                sourceBucket: cloudBucket,
                destinationKey: publicKey("thumb.webp"),
                destinationBucket: cloudPublicBucket,
                ContentType: "image/webp",
                Tagging: tags,
            });
        }

        // Metadata (phase 1, D2). Never fails the seal.
        const metadata = await readSealMetadata({
            mediaId,
            appId,
            mimeType: media.mimeType,
            key: privateMain,
            convertedToWebp: Boolean(converted),
            signal,
        });

        // The jobs to queue in the commit (phase 1, D11), with the settings
        // in effect now copied into them.
        const video = withOverride(
            effectiveVideoSettings(settings),
            processing,
        );
        const generateCaptions = captionsInEffect(
            settings?.generateCaptions,
            processing,
        );
        const planned = planProcessing({
            mimeType: media.mimeType,
            metadata,
            video,
            generateCaptions,
            plan,
        });

        // Step 5: commit.
        await sealHooks.beforeCommit?.(token);
        const processingStatus = planned.some(
            (job) => !isBackgroundDerivative(job.derivative),
        )
            ? "processing"
            : webp.kind === "failed"
              ? "failed"
              : "ready";
        const processingError =
            webp.kind === "skipped" || webp.kind === "failed"
                ? webp.message
                : undefined;
        if (target) {
            const finalFileName = converted ? "main.webp" : media.fileName;
            const thumbnailSize = media.thumbnailGenerated
                ? ((await listDerivatives(getDb(), mediaRowId)).find(
                      (d) => d.name === "thumbnail",
                  )?.size ?? 0)
                : 0;
            const replaced = await commitReplace({
                uploadRowId: mediaRowId,
                token,
                content: {
                    fileName: finalFileName,
                    mimeType: converted ? "image/webp" : media.mimeType,
                    size: converted ? converted.size : media.size,
                    sha256: converted
                        ? converted.sha256
                        : (media.sha256 ?? null),
                    thumbnailGenerated: media.thumbnailGenerated,
                    thumbnailSize,
                    metadata,
                    processingStatus,
                    processingError,
                },
                inTransaction: async (tx, targetRowId, locked) => {
                    await recordPlannedDerivatives(tx, targetRowId, planned);
                    const sha256 = converted
                        ? converted.sha256
                        : (media.sha256 ?? null);
                    if (!sha256) {
                        await queueMediaHash(tx, {
                            mediaRowId: targetRowId,
                            appId,
                        });
                    }
                    await queueMediaUpdatedWebhooks(tx, {
                        media: {
                            mediaId: target.mediaId,
                            appId,
                            originalFileName: locked.originalFileName,
                            group: locked.group ?? null,
                            caption: locked.caption ?? null,
                            mimeType: converted ? "image/webp" : media.mimeType,
                            size: converted ? converted.size : media.size,
                            sha256,
                            version: locked.version + 1,
                        },
                        changed: ["content"],
                    });
                },
            });
            if (replaced.status === "missing") {
                // The upload expired meanwhile; the replaced media keeps
                // whatever reached its keys.
                lost = true;
                throw new MediaGone();
            }
            if (replaced.status === "target_gone") {
                await deleteQuietly(finalKeys, mediaId);
                finalKeys.length = 0;
                throw new ReplaceTargetGoneError(target.mediaId);
            }
            if (replaced.status === "busy") {
                logger.error(
                    { media_id: target.mediaId, upload_id: mediaId },
                    "Replaced media became busy after its files were written",
                );
                throw new MediaBusyError(target.mediaId);
            }
            if (replaced.status === "stale") {
                // The target claim checked the version, so this should not
                // happen.
                logger.error(
                    { media_id: target.mediaId, upload_id: mediaId },
                    "Replaced media changed version after its files were written",
                );
                throw new PreconditionFailedError(
                    target.mediaId,
                    replaced.version,
                );
            }
            if (replaced.status !== "committed") {
                lost = true;
                throw new ClaimLost();
            }
            committedOk = true;
            await sealHooks.afterCommit?.(token);

            // Step 6: delete what the replaced media no longer has, then
            // start the new content's processing.
            await deleteMediaFolders(mediaId).catch((err) =>
                logger.warn(
                    { err, media_id: mediaId },
                    "Failed to delete a replacement upload's files",
                ),
            );
            const before = replaced.before;
            const stale: string[] = [];
            const beforePublic =
                before.accessControl === Constants.AccessControl.PUBLIC;
            if (before.fileName !== finalFileName) {
                stale.push(
                    beforePublic
                        ? publicKey(before.fileName)
                        : finalPrivateKey(before.fileName),
                );
            }
            if (before.thumbnailGenerated && !media.thumbnailGenerated) {
                stale.push(publicKey("thumb.webp"));
            }
            if (stale.length > 0) {
                await deleteQuietly(
                    stale.map((Key) => ({
                        Key,
                        Bucket:
                            beforePublic || Key.endsWith("thumb.webp")
                                ? cloudPublicBucket
                                : cloudBucket,
                    })),
                    finalId,
                );
            }
            const keep = new Set<string>();
            if (media.thumbnailGenerated) keep.add("public:thumb.webp");
            keep.add(`${isPublic ? "public" : "private"}:${finalFileName}`);
            await deleteOldDerivativeFiles(
                finalId,
                replaced.oldDerivatives.filter((d) => d.name !== "thumbnail"),
                keep,
            );
            await queueReplacementJobs(replaced.targetRowId, planned);
            await invalidateMediaFiles(finalId);
            return {
                jobsQueued: planned.length,
                videoStreaming: video.videoStreaming,
                generateCaptions,
                processingOverridden: isOverride(processing),
                webp: webp.kind,
                replaced: finalId,
                reason:
                    webp.kind === "skipped" || webp.kind === "failed"
                        ? webp.reason
                        : undefined,
            };
        }
        const committed = await commitSeal({
            metadata,
            mediaRowId,
            token,
            // Captions don't hold the media in processing (phase 2, D8).
            processingStatus,
            processingError,
            webp: converted
                ? {
                      fileName: "main.webp",
                      mimeType: "image/webp",
                      size: converted.size,
                      sha256: converted.sha256,
                  }
                : undefined,
            inTransaction: (tx, id) => afterSealCommit(tx, id, planned),
        });
        if (committed === "path_taken") {
            // Nothing else can commit this media while the claim is ours,
            // so the final keys this attempt wrote are no one's.
            await deleteQuietly(finalKeys, mediaId);
            finalKeys.length = 0;
            throw new PathTakenError(uniquePathOf(media)?.path ?? "");
        }
        if (committed !== "committed") {
            lost = true;
            throw committed === "missing" ? new MediaGone() : new ClaimLost();
        }
        committedOk = true;
        await sealHooks.afterCommit?.(token);

        // Step 6: delete what the private bucket no longer needs.
        const unneeded = [...ownKeys.map((k) => k.Key)];
        if (converted) {
            unneeded.push(privateMain);
            if (isPublic) unneeded.push(privateKey("main.webp"));
        } else if (isPublic) {
            unneeded.push(privateMain);
        }
        // The thumbnail is in the public bucket now.
        if (media.thumbnailGenerated) unneeded.push(privateKey("thumb.webp"));
        await deleteQuietly(unneeded, mediaId);
        return {
            jobsQueued: planned.length,
            videoStreaming: video.videoStreaming,
            generateCaptions,
            processingOverridden: isOverride(processing),
            webp: webp.kind,
            reason:
                webp.kind === "skipped" || webp.kind === "failed"
                    ? webp.reason
                    : undefined,
        };
    } catch (err) {
        if (target && targetClaimed) {
            await releaseSealClaim({ mediaRowId: target.id, token }).catch(
                () => {},
            );
        }
        await deleteQuietly(ownKeys, mediaId);
        const current = await getMedia({ userId, appId, mediaId }).catch(
            () => undefined,
        );
        if (current === null || err instanceof MediaGone) {
            // Deleted meanwhile: no seal can commit it, so nothing this
            // attempt wrote is anyone's. A replacement's final keys are the
            // replaced media's own files, so they stay.
            if (!target) await deleteQuietly(finalKeys, mediaId);
            throw new Error("Media not found");
        }
        if (target && targetLost && !lost) {
            // Another replacement took over the replaced media.
            await releaseSealClaim({ mediaRowId, token }).catch(() => {});
            throw new MediaBusyError(target.mediaId);
        }
        if (lost || err instanceof ClaimLost) {
            // Another seal owns the final keys now; leave them alone.
            // Another seal committed it, and reports it.
            if (current && !current.temp) return null;
            throw new Error(SEAL_IN_PROGRESS);
        }
        await releaseSealClaim({ mediaRowId, token }).catch(() => {});
        throw err;
    } finally {
        clearInterval(renewal);
        await removeWorkDir(workDir);
    }
}

function reportSealed(
    media: MediaWithUserId,
    appId: string,
    result: SealResult,
    timing: { duration_ms: number; wait_ms: number },
): void {
    const fields = {
        media_id: media.mediaId,
        app_id: appId,
        webp: result.webp,
        jobs_queued: result.jobsQueued,
        video_streaming: result.videoStreaming,
        generate_captions: result.generateCaptions,
        processing_overridden: result.processingOverridden,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(result.replaced ? { replaced_media_id: result.replaced } : {}),
        ...timing,
    };
    logger.info(fields, "seal committed");
    trackEvent({
        event: "media.sealed",
        source: "media.seal",
        appId,
        userId: String(media.userId),
        properties: {
            ...fields,
            media_kind: mediaKind(media.mimeType),
            access: media.accessControl,
        },
    });
}

/** ffprobe's limits at seal: seal waits for it (D2). ffprobe opens a new
 * connection for every seek, so with a bucket on another continent an
 * ordinary MP4 takes 3 to 4 s. */
export const SEAL_PROBE_TIMEOUT_MS = 6_000;
export const SEAL_PROBE_BYTES = 2_000_000;
/** Enough of an image's start for its header in practice; a JPEG whose
 * frame header comes later gets no metadata. */
const IMAGE_HEAD_BYTES = 256 * 1024;

/**
 * Reads the original's metadata before seal commits: the image header for
 * images, ffprobe over a presigned URL for audio and video. Returns null
 * when it can't be read, and logs why. Never throws for the file itself.
 */
async function readSealMetadata(input: {
    mediaId: string;
    appId: string;
    mimeType: string;
    key: string;
    convertedToWebp: boolean;
    signal: AbortSignal;
}): Promise<MediaMetadata | null> {
    const type = input.mimeType.toLowerCase();
    const startedAt = Date.now();
    const fields = { media_id: input.mediaId, app_id: input.appId };
    try {
        let metadata: MediaMetadata | null = null;
        if (type.startsWith("image/")) {
            const head = await getObjectHead({
                Key: input.key,
                Bucket: cloudBucket,
                bytes: IMAGE_HEAD_BYTES,
            });
            metadata = await imageMetadata(head);
            // Converting keeps the size as shown and changes the format.
            if (metadata && input.convertedToWebp) metadata.format = "webp";
        } else if (type.startsWith("video/") || type.startsWith("audio/")) {
            const url = await generateSignedUrl(input.key, cloudBucket);
            metadata =
                (
                    await probeMedia(url, {
                        timeoutMs: SEAL_PROBE_TIMEOUT_MS,
                        probeBytes: SEAL_PROBE_BYTES,
                        signal: input.signal,
                    })
                )?.metadata ?? null;
        } else {
            return null;
        }
        if (!metadata) {
            logger.warn(
                { ...fields, reason: "unreadable" },
                "metadata probe failed",
            );
            return null;
        }
        logger.debug(
            {
                ...fields,
                media_kind: metadata.kind,
                duration_ms: Date.now() - startedAt,
            },
            "metadata read",
        );
        return metadata;
    } catch (err) {
        if (input.signal.aborted) throw new ClaimLost();
        const reason =
            err instanceof ProcessLimitError && err.reason === "timeout"
                ? "timeout"
                : "failed";
        // The message names the presigned URL; never log or send it.
        const error = describeError(err);
        logger.warn({ ...fields, reason, error }, "metadata probe failed");
        // ffprobe killed by a signal is a crash, not an unreadable file.
        if (err instanceof ProcessLimitError && err.exit.signal) {
            captureException({
                error: new Error(error),
                source: "api.metadata_probe",
                severity: "warning",
                context: fields,
            });
        }
        return null;
    }
}

class MediaGone extends Error {
    constructor() {
        super("Media not found");
    }
}

/** The source object's tags, to carry over to the copies. */
async function sourceTags(key: string): Promise<string | undefined> {
    if (DISABLE_TAGGING) return undefined;
    try {
        const response = await getObjectTagging({
            Key: key,
            Bucket: cloudBucket,
        });
        if (response.TagSet && response.TagSet.length > 0) {
            return response.TagSet.map(
                (tag: any) => `${tag.Key}=${tag.Value}`,
            ).join("&");
        }
    } catch (err: any) {
        logger.warn({ err }, "Failed to get tags from source object");
    }
    return undefined;
}

/** Converts the private original to WebP at `destinationKey`, within the
 * image limits. Never throws for the image itself, only for storage errors
 * and a lost claim. */
async function convertMain(input: {
    sourceKey: string;
    destinationKey: string;
    workDir: string;
    quality: number;
    tags?: string;
    signal: AbortSignal;
    onStored: (key: string) => void;
}): Promise<WebpOutcome> {
    const limits = webpLimits();
    const head = await headObject({
        Key: input.sourceKey,
        Bucket: cloudBucket,
    });
    const bytes = head.ContentLength ?? 0;
    if (bytes > limits.maxInputBytes) {
        return {
            kind: "skipped",
            reason: "too_large",
            message: `The image is ${bytes} bytes, over the WebP limit of ${limits.maxInputBytes}`,
        };
    }
    const source = path.join(input.workDir, "source");
    const output = path.join(input.workDir, "main.webp");
    await downloadObject({
        Key: input.sourceKey,
        destination: source,
        abortSignal: input.signal,
    });
    let result;
    try {
        result = await convertToWebp(source, output, {
            quality: input.quality,
            limits,
            slots: webpSlots(),
            signal: input.signal,
            onNoPrlimit: () => {
                logger.warn(
                    "prlimit is not installed: WebP conversions run without a memory limit. Install util-linux.",
                );
            },
        });
    } catch (err) {
        if (err instanceof ProcessLimitError && err.reason === "aborted") {
            throw new ClaimLost();
        }
        throw err;
    }
    if (result.status !== "converted") {
        return {
            kind: result.status,
            reason: result.reason,
            message: result.message,
        };
    }
    const sha256 = await sha256OfFile(output);
    input.onStored(input.destinationKey);
    await putObject(
        {
            Key: input.destinationKey,
            Body: await readFile(output),
            ContentType: "image/webp",
            Tagging: input.tags,
            Bucket: cloudBucket,
        },
        { abortSignal: input.signal },
    );
    return {
        kind: "converted",
        key: input.destinationKey,
        size: result.size,
        sha256,
    };
}
