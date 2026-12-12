import Joi from "joi";
import { NOT_ENOUGH_STORAGE, NOT_FOUND, SUCCESS } from "../config/strings";
import logger from "../services/log";
import mediaService from "./service";
import * as trash from "./trash";
import { getMediaCount as getCount } from "./queries";
import { maxUploadFor } from "../billing/entitlements";
import { storageStats } from "../billing/usage";
import {
    maxFileUploadSizeSubscribed,
    UPLOAD_HEARTBEAT_MS,
} from "../config/constants";
import { listFolders, touchUploadingMediaRecord, type MediaRecord } from "@/db";
import { abandonUpload, finalizeStoredUpload, startUpload } from "./ingest";
import { SEAL_IN_PROGRESS } from "./seal";
import { MULTIPART_OVERHEAD_BYTES } from "./upload-guards";
import {
    receiveMultipartUpload,
    UploadRejectedError,
    type ReceivedUpload,
} from "./multipart-upload";
import { getSignatureFromReq } from "../signature/utils";
import {
    getMediaSchema,
    mediaFoldersSchema,
    mediaChangesSchema,
    trashQuerySchema,
    sealMediaSchema,
    updateMediaSchema,
    uploadMediaSchema,
} from "./schemas";
import {
    MediaNotFoundError,
    updateMedia as updateMediaDetails,
} from "./update";
import {
    CursorExpiredError,
    InvalidCursorError,
    getMediaChanges as listChanges,
} from "./changes";
import {
    MediaBusyError,
    PreconditionFailedError,
    ReplaceRejectedError,
    ReplaceTargetGoneError,
    checkSignatureUse,
    replacesValue,
    replacesVersionValue,
    resolveReplacement,
} from "./replace";
import {
    InvalidIfMatchError,
    parseIfMatch,
    pathTakenBody,
    preconditionFailedBody,
    versionETag,
} from "./preconditions";
import {
    InvalidPathError,
    PathTakenError,
    normalizeFolderFilter,
    wantsUniquePath,
    uniqueLocation,
} from "./media-path";

function validateUploadOptions(
    fields: Record<string, string>,
): Joi.ValidationResult {
    const { caption, access, group, uniquePath, replaces, replacesVersion } =
        fields;
    return uploadMediaSchema.validate({
        caption,
        access,
        group,
        uniquePath,
        replaces,
        replacesVersion,
    });
}

export async function uploadMedia(
    req: any,
    res: any,
    next: (...args: any[]) => void,
) {
    const userId = req.user.id;
    const appId = req.appId;

    let received: ReceivedUpload;
    try {
        const maxFileSize = Math.min(
            await maxUploadFor({ id: req.user._id ?? req.user.id }),
            maxFileUploadSizeSubscribed,
        );
        // Content-Length covers the whole form; the file is most of it.
        const declared = Number(req.headers["content-length"]);
        const declaredSize = Number.isFinite(declared)
            ? Math.max(0, declared - MULTIPART_OVERHEAD_BYTES)
            : 0;
        received = await receiveMultipartUpload(req, {
            maxFileSize,
            begin: async (target, file) => {
                await startUpload(target, {
                    userId,
                    appId,
                    originalFileName: file.originalFileName,
                    mimeType: file.mimeType,
                    declaredSize,
                });
                // Tells the stale-upload sweep this upload is alive, however
                // long a big file on a slow link takes.
                const heartbeat = setInterval(() => {
                    touchUploadingMediaRecord(target.mediaId).catch(() => {});
                }, UPLOAD_HEARTBEAT_MS);
                res.on("close", () => clearInterval(heartbeat));
            },
        });
    } catch (err: any) {
        if (err instanceof UploadRejectedError) {
            return res.status(err.status).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }

    const { access, caption } = received.fields;
    // A signature's group wins over the form's.
    const group = req.group ?? received.fields.group;
    // Always on in a folder group, such as /photos. A replacement keeps its
    // target's path, so its group and uniquePath don't count.
    const uniquePath =
        !received.fields.replaces &&
        wantsUniquePath(received.fields.uniquePath, group);

    const { error } = validateUploadOptions(received.fields);
    let invalid = error?.message;
    if (!invalid && uniquePath) {
        try {
            uniqueLocation(group, received.originalFileName);
        } catch (err) {
            if (!(err instanceof InvalidPathError)) throw err;
            invalid = err.message;
        }
    }
    if (invalid) {
        await abandonUpload(received);
        return res.status(400).json({ error: invalid });
    }

    // A replacement upload (issue #308), checked before the file is kept,
    // with the version it is based on (issue #309).
    const replacesId = replacesValue(received.fields.replaces);
    const replacesVersion =
        replacesVersionValue(received.fields.replacesVersion) ?? undefined;
    if (replacesVersion !== undefined && !replacesId) {
        await abandonUpload(received);
        return res
            .status(400)
            .json({ error: '"replacesVersion" needs "replaces"' });
    }
    let replaces: MediaRecord | undefined;
    try {
        checkSignatureUse(req.signatureAuth, replacesId);
        if (replacesId) {
            replaces = await resolveReplacement({
                userId,
                appId,
                mediaId: replacesId,
                originalFileName: received.originalFileName,
                signature: req.signatureAuth,
                replacesVersion,
            });
        }
    } catch (err: any) {
        await abandonUpload(received);
        if (err instanceof PreconditionFailedError) {
            return res.status(412).json(preconditionFailedBody(err));
        }
        if (
            err instanceof ReplaceRejectedError ||
            err instanceof ReplaceTargetGoneError
        ) {
            return res.status(err.status).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }

    try {
        const mediaId = await finalizeStoredUpload({
            transport: "form",
            mediaId: received.mediaId,
            ext: received.ext,
            key: received.key,
            userId,
            appId,
            originalFileName: received.originalFileName,
            mimeType: received.mimeType,
            access,
            caption,
            group,
            signature: getSignatureFromReq(req),
            hash: received.hash,
            uniquePath,
            replaces: replaces
                ? {
                      mediaId: replaces.mediaId,
                      accessControl: replaces.accessControl,
                      version: replacesVersion,
                  }
                : undefined,
        });

        const media = await mediaService.getMediaDetails({
            userId,
            appId,
            mediaId,
        });

        return res.status(200).json(media);
    } catch (err: any) {
        if (err.message === NOT_ENOUGH_STORAGE) {
            return res.status(403).json({ error: err.message });
        }
        if (err instanceof PathTakenError) {
            return res.status(409).json(await pathTakenBody(err, appId));
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

export async function getMedia(
    req: any,
    res: any,
    next: (...args: any[]) => void,
) {
    const filters =
        req.body && Object.keys(req.body).length > 0 ? req.body : req.query;
    const { page, limit, access, group, sha256, folder, subfolders } = filters;

    const { error, value } = getMediaSchema.validate({
        page,
        limit,
        access,
        group,
        sha256,
        folder,
        subfolders,
    });

    if (error) {
        return res.status(400).json({ error: error.message });
    }

    try {
        const result = await mediaService.getPage({
            userId: req.user._id,
            appId: req.appId,
            access,
            page,
            group,
            recordsPerPage: limit,
            sha256: value.sha256,
            ...(value.subfolders === false
                ? { inFolder: normalizeFolderFilter(value.folder ?? "/") }
                : {
                      folder:
                          value.folder === undefined
                              ? undefined
                              : normalizeFolderFilter(value.folder),
                  }),
        });
        return res.status(200).json(result);
    } catch (err: any) {
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

export async function getMediaFolders(req: any, res: any) {
    const { error, value } = mediaFoldersSchema.validate(req.body ?? {});
    if (error) {
        return res.status(400).json({ error: error.message });
    }
    try {
        const folder = normalizeFolderFilter(value.folder);
        const folders = await listFolders({
            userId: String(req.user._id ?? req.user.id),
            appId: req.appId,
            folder,
        });
        return res.status(200).json({ folder, folders });
    } catch (err: any) {
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

export async function getMediaChanges(req: any, res: any) {
    const { error, value } = mediaChangesSchema.validate(req.body ?? {});
    if (error) {
        return res.status(400).json({ error: error.message });
    }

    try {
        const result = await listChanges({
            userId: req.user._id ?? req.user.id,
            appId: req.appId,
            cursor: value.cursor,
            limit: value.limit,
            folder:
                value.folder === undefined
                    ? undefined
                    : normalizeFolderFilter(value.folder),
        });
        return res.status(200).json(result);
    } catch (err: any) {
        if (
            err instanceof InvalidCursorError ||
            err instanceof InvalidPathError
        ) {
            return res.status(400).json({ error: err.message });
        }
        // Deletes after the cursor were pruned; start again without one.
        if (err instanceof CursorExpiredError) {
            return res.status(410).json({
                error: "cursor_expired",
                message:
                    "The cursor is too old. Sync again from the start, without a cursor.",
            });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

export async function getMediaCount(req: any, res: any) {
    const userId = req.user._id;
    const appId = req.appId;

    try {
        const totalMediaFiles = await getCount({ userId, appId });
        return res.status(200).json({ count: totalMediaFiles });
    } catch (err: any) {
        return res.status(500).json({ error: err.message });
    }
}

export async function getTotalSpaceOccupied(req: any, res: any) {
    try {
        return res.status(200).json(await storageStats(req.user, req.appId));
    } catch (err: any) {
        return res.status(500).json({ error: err.message });
    }
}

export async function getMediaDetails(req: any, res: any) {
    const { mediaId } = req.params;

    try {
        const media = await mediaService.getMediaDetails({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
        });
        if (!media) {
            return res.status(404).json({ error: NOT_FOUND });
        }

        // The version, for If-Match on a later write (issue #309).
        res.set("ETag", versionETag(media.version));
        return res.status(200).json(media);
    } catch (err: any) {
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

export async function deleteMedia(req: any, res: any) {
    const { mediaId } = req.params;

    try {
        await mediaService.deleteMedia({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
            ifVersion: parseIfMatch(req.headers["if-match"]),
        });

        return res.status(200).json({ message: SUCCESS });
    } catch (err: any) {
        if (err instanceof InvalidIfMatchError) {
            return res.status(400).json({ error: err.message });
        }
        if (err instanceof PreconditionFailedError) {
            return res.status(412).json(preconditionFailedBody(err));
        }
        if (err instanceof MediaBusyError) {
            return res.status(409).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

/* Changes a sealed media's path or caption (issue #308). Its ID, URLs and
   content stay. */
export async function updateMedia(req: any, res: any) {
    const { mediaId } = req.params;
    const { error, value } = updateMediaSchema.validate(req.body ?? {});
    if (error) {
        return res.status(400).json({ error: error.message });
    }

    try {
        await updateMediaDetails({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
            update: value,
            ifVersion: parseIfMatch(req.headers["if-match"]),
        });
        const media = await mediaService.getMediaDetails({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
        });
        return res.status(200).json(media);
    } catch (err: any) {
        if (err instanceof PreconditionFailedError) {
            return res.status(412).json(preconditionFailedBody(err));
        }
        if (err instanceof PathTakenError) {
            return res.status(409).json(await pathTakenBody(err, req.appId));
        }
        if (
            err instanceof MediaNotFoundError ||
            err instanceof InvalidPathError ||
            err instanceof InvalidIfMatchError ||
            err instanceof MediaBusyError
        ) {
            return res.status(err.status).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

/* HTTP status for an error from mediaService.sealMedia. Shared by the
   API-key route and the dashboard's session route. */
export function sealErrorStatus(err: { message?: string }): number {
    if (err.message === "Media not found") return 404;
    if (err.message === "Media is already sealed") return 409;
    if (err.message === NOT_ENOUGH_STORAGE) return 403;
    // Another request is sealing it; retrying returns the sealed media.
    if (err.message === SEAL_IN_PROGRESS) return 503;
    // Another sealed media in the app is at this unique path; the media
    // stays temporary.
    if (err instanceof PathTakenError) return 409;
    // A replacement upload whose media is gone, still processing, or being
    // replaced by another upload.
    if (err instanceof ReplaceTargetGoneError) return 404;
    if (err instanceof MediaBusyError) return 409;
    // The replaced media changed since the version the upload named.
    if (err instanceof PreconditionFailedError) return 412;
    return 500;
}

export async function sealMedia(req: any, res: any) {
    const { mediaId } = req.params;
    // A seal without a body (every client before phase 2) is valid.
    const { error, value } = sealMediaSchema.validate(req.body ?? {});
    if (error) {
        return res.status(400).json({ error: error.message });
    }

    try {
        const media = await mediaService.sealMedia({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
            processing: value.processing ?? undefined,
        });

        return res.status(200).json(media);
    } catch (err: any) {
        const statusCode = sealErrorStatus(err);
        if (statusCode === 500) {
            logger.error({ err, ...logContext(req) }, err.message);
        }
        if (statusCode === 503) res.set("Retry-After", "1");
        if (err instanceof PreconditionFailedError) {
            return res.status(412).json(preconditionFailedBody(err));
        }
        if (err instanceof PathTakenError) {
            return res.status(409).json(await pathTakenBody(err, req.appId));
        }
        return res.status(statusCode).json({ error: err.message });
    }
}

/* The IDs a handler's log line carries, when the request names them. */
function logContext(req: any): { app_id?: string; media_id?: string } {
    const mediaId = req.params?.mediaId ?? req.body?.mediaId;
    return {
        ...(req.appId ? { app_id: String(req.appId) } : {}),
        ...(typeof mediaId === "string" ? { media_id: mediaId } : {}),
    };
}

/** Lists the app's trash (issue #320). */
export async function listTrash(req: any, res: any) {
    const filters =
        req.body && Object.keys(req.body).length > 0 ? req.body : req.query;
    const { error, value } = trashQuerySchema.validate({
        page: filters?.page,
        limit: filters?.limit,
    });
    if (error) return res.status(400).json({ error: error.message });
    try {
        const result = await trash.listTrash({
            userId: req.user.id,
            appId: req.appId,
            page: value.page,
            limit: value.limit,
        });
        return res.status(200).json(result);
    } catch (err: any) {
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

/** Restores a media from the trash and returns it. */
export async function restoreTrashed(req: any, res: any) {
    const { mediaId } = req.params;
    try {
        await trash.restoreMedia({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
        });
        const media = await mediaService.getMediaDetails({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
        });
        if (!media) return res.status(404).json({ error: NOT_FOUND });
        res.set("ETag", versionETag(media.version));
        return res.status(200).json(media);
    } catch (err: any) {
        if (err instanceof trash.TrashedMediaNotFoundError) {
            return res.status(404).json({ error: err.message });
        }
        if (err instanceof PathTakenError) {
            return res.status(409).json(await pathTakenBody(err, req.appId));
        }
        if (err instanceof MediaBusyError) {
            return res.status(409).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

/** Permanently deletes a media in the trash. */
export async function deleteTrashed(req: any, res: any) {
    const { mediaId } = req.params;
    try {
        await trash.deleteTrashedMedia({
            userId: req.user.id,
            appId: req.appId,
            mediaId,
        });
        return res.status(200).json({ message: SUCCESS });
    } catch (err: any) {
        if (err instanceof trash.TrashedMediaNotFoundError) {
            return res.status(404).json({ error: err.message });
        }
        if (err instanceof MediaBusyError) {
            return res.status(409).json({ error: err.message });
        }
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}

/** Permanently deletes everything in the app's trash. */
export async function emptyTrash(req: any, res: any) {
    try {
        const result = await trash.emptyTrash({
            userId: req.user.id,
            appId: req.appId,
        });
        return res.status(200).json(result);
    } catch (err: any) {
        logger.error({ err, ...logContext(req) }, err.message);
        return res.status(500).json({ error: err.message });
    }
}
