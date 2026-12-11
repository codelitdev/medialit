/**
 * The changes feed (issue #307): what changed in an app since a cursor, so
 * a sync client fetches only that instead of listing every file.
 */
import { Constants, type AccessControl } from "@medialit/models";
import {
    getMediaChangeCounter,
    listMediaChanges,
    pruneMediaTombstones,
    type MediaChange,
} from "@/db";
import { MEDIA_CHANGES_RETENTION_DAYS } from "../config/constants";
import logger from "../services/log";
import { getThumbnailUrl } from "./utils/get-public-urls";

/** The cursor is too old: deletes after it were pruned. */
export class CursorExpiredError extends Error {
    constructor() {
        super("cursor_expired");
    }
}

export class InvalidCursorError extends Error {
    constructor() {
        super("Invalid cursor");
    }
}

/* What a cursor holds: the position after the last change returned (`s`,
   `i`), and the counter when the reader started (`f`), before which
   deletes don't concern it. */
type Cursor = { v: 1; s: number; i: string; f: number };

function encodeCursor(cursor: Omit<Cursor, "v">): string {
    return Buffer.from(JSON.stringify({ v: 1, ...cursor })).toString(
        "base64url",
    );
}

function decodeCursor(value: string): Cursor {
    let parsed: any;
    try {
        parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    } catch {
        throw new InvalidCursorError();
    }
    if (
        !parsed ||
        parsed.v !== 1 ||
        !Number.isSafeInteger(parsed.s) ||
        parsed.s < -1 ||
        typeof parsed.i !== "string" ||
        parsed.i.length > 256 ||
        !Number.isSafeInteger(parsed.f) ||
        parsed.f < 0
    ) {
        throw new InvalidCursorError();
    }
    return parsed;
}

export type MediaChangeResponse =
    | {
          type: "upsert";
          media: {
              mediaId: string;
              originalFileName: string;
              mimeType: string;
              size: number;
              sha256: string | null;
              uniquePath: boolean;
              version: number;
              access: AccessControl;
              thumbnail: string;
              caption?: string;
              group?: string;
              createdAt: Date;
              updatedAt: Date;
          };
      }
    | {
          type: "delete";
          mediaId: string;
          group?: string;
          originalFileName: string;
          deletedAt: Date;
      };

function toResponse(change: MediaChange): MediaChangeResponse {
    if (change.type === "delete") {
        return {
            type: "delete",
            mediaId: change.mediaId,
            group: change.group || undefined,
            originalFileName: change.originalFileName,
            deletedAt: change.deletedAt,
        };
    }
    const media = change.media;
    return {
        type: "upsert",
        media: {
            mediaId: media.mediaId,
            originalFileName: media.originalFileName,
            mimeType: media.mimeType,
            size: media.size,
            sha256: media.sha256,
            uniquePath: media.uniquePath,
            version: media.version,
            access:
                media.accessControl === Constants.AccessControl.PRIVATE
                    ? Constants.AccessControl.PRIVATE
                    : Constants.AccessControl.PUBLIC,
            thumbnail: media.thumbnailGenerated
                ? getThumbnailUrl(media as any)
                : "",
            caption: media.caption,
            group: media.group,
            createdAt: media.createdAt,
            updatedAt: media.updatedAt,
        },
    };
}

/**
 * Changes after `cursor`, oldest first. Without a cursor, every sealed
 * media in the app and then what changes after. `folder` is normalized.
 */
export async function getMediaChanges(input: {
    userId: string;
    appId: string;
    cursor?: string;
    limit: number;
    folder?: string;
}): Promise<{
    changes: MediaChangeResponse[];
    cursor: string;
    hasMore: boolean;
}> {
    let position: Cursor;
    if (input.cursor) {
        position = decodeCursor(input.cursor);
    } else {
        // Deletes up to now are of media this reader never saw.
        const { lastSeq } = await getMediaChangeCounter(input.appId);
        position = { v: 1, s: -1, i: "", f: lastSeq };
    }
    const { changes, hasMore } = await listMediaChanges({
        userId: input.userId,
        appId: input.appId,
        after: { seq: position.s, mediaId: position.i },
        floor: position.f,
        limit: input.limit,
        folder: input.folder,
    });
    // Read after listing: a prune that ran meanwhile shows here, so a
    // delete it took is never silently missed.
    if (input.cursor) {
        const { prunedSeq } = await getMediaChangeCounter(input.appId);
        if (Math.max(position.s, position.f) < prunedSeq) {
            throw new CursorExpiredError();
        }
    }
    const last = changes[changes.length - 1];
    const next = last
        ? {
              s: last.seq,
              i: last.type === "upsert" ? last.media.mediaId : last.mediaId,
              f: position.f,
          }
        : { s: position.s, i: position.i, f: position.f };
    return {
        changes: changes.map(toResponse),
        cursor: encodeCursor(next),
        hasMore,
    };
}

/** Prunes deletes older than the retention window. Runs as a periodic job. */
export async function pruneMediaChanges(): Promise<void> {
    const before = new Date(
        Date.now() - MEDIA_CHANGES_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    try {
        const count = await pruneMediaTombstones(before);
        if (count > 0) logger.info({ count }, "Pruned media tombstones");
    } catch (err: any) {
        logger.error({ err }, "Error pruning media tombstones");
        throw err;
    }
}
