/**
 * Changing a sealed media's path or caption in place (issue #308). Its ID,
 * URLs, content and access stay. A media with a unique path keeps it
 * unique; others take the group and name as given.
 */
import {
    findReplaceTarget,
    meetsVersion,
    updateMediaDetails,
    type IfVersion,
    type MediaDetailsUpdate,
    type MediaRecord,
} from "@/db";
import {
    queueMediaUpdatedWebhooks,
    type MediaUpdateField,
} from "../webhooks/delivery";
import { trackEvent } from "../services/events";
import logger from "../services/log";
import {
    InvalidPathError,
    PathTakenError,
    isFolderGroup,
    joinPath,
    normalizeFileName,
    uniqueLocation,
} from "./media-path";
import {
    extensionOf,
    MediaBusyError,
    PreconditionFailedError,
} from "./replace";

export class MediaNotFoundError extends Error {
    readonly status = 404;
    constructor(mediaId: string) {
        super(`Media not found: ${mediaId}`);
    }
}

export type MediaUpdateInput = {
    /** The new group; null or "" clears it (the root, for a unique path). */
    group?: string | null;
    /** The new name, with the same extension as now. */
    name?: string;
    /** The new caption; null or "" clears it. */
    caption?: string | null;
};

/** What changed between two versions of a media, for `media.updated`. */
export function changedFields(
    before: Pick<MediaRecord, "group" | "originalFileName" | "caption">,
    after: Pick<MediaRecord, "group" | "originalFileName" | "caption">,
): MediaUpdateField[] {
    const changed: MediaUpdateField[] = [];
    if (
        (before.group ?? null) !== (after.group ?? null) ||
        before.originalFileName !== after.originalFileName
    ) {
        changed.push("path");
    }
    if ((before.caption ?? null) !== (after.caption ?? null)) {
        changed.push("caption");
    }
    return changed;
}

/**
 * The stored values for an update: a unique path's folder and name are
 * normalized, and a new name must keep the extension, since the stored
 * file keeps it. Throws `InvalidPathError` (400).
 */
export function planUpdate(
    media: Pick<MediaRecord, "group" | "originalFileName" | "uniquePath">,
    input: MediaUpdateInput,
): MediaDetailsUpdate {
    const update: MediaDetailsUpdate = {};
    if (input.name !== undefined) {
        const name = normalizeFileName(input.name.trim());
        if (extensionOf(name) !== extensionOf(media.originalFileName)) {
            throw new InvalidPathError(
                "The new name must keep the file's extension",
            );
        }
        update.originalFileName = name;
    }
    if (input.group !== undefined) {
        update.group = input.group ? input.group : null;
    }
    const group = update.group === undefined ? media.group : update.group;
    // A file keeps a unique path, and one moved or renamed in a folder
    // group, such as /photos, gets one.
    const unique = media.uniquePath || isFolderGroup(group);
    if (unique && (input.group !== undefined || input.name)) {
        const location = uniqueLocation(
            group,
            update.originalFileName ?? media.originalFileName,
        );
        update.group = location.folder;
        update.originalFileName = location.fileName;
        if (!media.uniquePath) update.uniquePath = true;
    }
    if (input.caption !== undefined) {
        update.caption = input.caption ? input.caption : null;
    }
    return update;
}

/**
 * Updates a sealed media's path or caption and queues `media.updated` with
 * the change. With `ifVersion`, only a media still at that version changes
 * (issue #309). Throws `MediaNotFoundError` (404), `InvalidPathError` (400),
 * `PathTakenError` or `MediaBusyError` (409), or `PreconditionFailedError`
 * (412).
 */
export async function updateMedia(input: {
    userId: string;
    appId: string;
    mediaId: string;
    update: MediaUpdateInput;
    ifVersion?: IfVersion;
}): Promise<MediaRecord> {
    const { userId, appId, mediaId, ifVersion } = input;
    const media = await findReplaceTarget({ userId, appId, mediaId });
    if (!meetsVersion(media?.version ?? null, ifVersion)) {
        throw new PreconditionFailedError(mediaId, media?.version ?? null);
    }
    if (!media) throw new MediaNotFoundError(mediaId);
    const update = planUpdate(media, input.update);
    let changed: MediaUpdateField[] = [];
    const result = await updateMediaDetails({
        userId,
        appId,
        mediaId,
        update,
        ifVersion,
        inTransaction: async (tx, { before, after }) => {
            changed = changedFields(before, after);
            await queueMediaUpdatedWebhooks(tx, {
                media: { ...after, group: after.group ?? null },
                changed,
            });
        },
    });
    if (result.status === "missing") throw new MediaNotFoundError(mediaId);
    if (result.status === "stale") {
        throw new PreconditionFailedError(mediaId, result.version);
    }
    if (result.status === "busy") throw new MediaBusyError(mediaId);
    if (result.status === "path_taken") {
        throw new PathTakenError(
            joinPath(
                update.group ?? media.group ?? "/",
                update.originalFileName ?? media.originalFileName,
            ),
        );
    }
    if (changed.length > 0) {
        logger.info(
            { media_id: mediaId, app_id: appId, changed },
            "media updated",
        );
        trackEvent({
            event: "media.updated",
            source: "media.update",
            appId,
            userId,
            properties: { media_id: mediaId, changed },
        });
    }
    return result.after;
}
