import { z } from "zod";
import { VIDEO_STREAMING_VALUES } from "@medialit/models";
import mediaService from "../../media/service";
import mediaQueries from "../../media/queries";
import { storageStats } from "../../billing/usage";
import { NOT_ENOUGH_STORAGE, SUCCESS } from "../../config/strings";
import type { MedialitMcpTool } from "../context";
import { medialitTool } from "../tool";
import { listFolders } from "@/db";
import { notFound, toolError, versionMismatch } from "./errors";
import { SEAL_IN_PROGRESS } from "../../media/seal";
import {
    InvalidPathError,
    normalizeFolderFilter,
    PathTakenError,
} from "../../media/media-path";
import {
    MediaBusyError,
    PreconditionFailedError,
    ReplaceTargetGoneError,
} from "../../media/replace";
import { pathTakenBody } from "../../media/preconditions";
import { MediaNotFoundError, updateMedia } from "../../media/update";
import {
    emptyTrashSchema,
    mediaListSchema,
    ifVersionSchema,
    mediaSchema,
    storageSchema,
    successMessageSchema,
    trashSchema,
} from "./schemas";
import {
    deleteTrashedMedia,
    emptyTrash,
    listTrash,
    restoreMedia,
    TrashedMediaNotFoundError,
} from "../../media/trash";

export const mediaTools = (): MedialitMcpTool[] => [
    medialitTool({
        name: "list_media",
        title: "List media",
        risk: "read",
        description:
            "Returns a paginated list of media items. Optionally filter by access level (public or private), group label, folder (such as /photos, which includes the folders below it), or SHA-256 of the file (to check whether a file is already uploaded).",
        inputSchema: z.object({
            page: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe("Page number (default: 1)"),
            limit: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe("Items per page (default: 10)"),
            access: z
                .enum(["public", "private"])
                .optional()
                .describe("Filter by access level"),
            group: z.string().optional().describe("Filter by group label"),
            sha256: z
                .string()
                .regex(/^[0-9a-fA-F]{64}$/)
                .optional()
                .describe("Filter by the SHA-256 of the file, in hex"),
            folder: z
                .string()
                .max(1024)
                .optional()
                .describe(
                    "Only files whose group is this folder or below it, such as /photos for /photos and /photos/2026, ignoring case",
                ),
            subfolders: z
                .boolean()
                .optional()
                .describe(
                    "false lists only the files directly in folder (/ when folder is left out), not those in the folders below it; list those folders with list_folders",
                ),
        }),
        outputSchema: mediaListSchema,
        annotations: { idempotentHint: true },
        async handler({ context, args }) {
            const mediaItems = await mediaService.getPage({
                userId: context.userId,
                appId: context.appId,
                access: args.access,
                page: args.page || 1,
                group: args.group,
                recordsPerPage: args.limit || 10,
                sha256: args.sha256?.toLowerCase(),
                ...(args.subfolders === false
                    ? { inFolder: normalizeFolderFilter(args.folder ?? "/") }
                    : {
                          folder:
                              args.folder === undefined
                                  ? undefined
                                  : normalizeFolderFilter(args.folder),
                      }),
            });
            return { mediaItems };
        },
    }),

    medialitTool({
        name: "list_folders",
        title: "List folders",
        risk: "read",
        description:
            "Lists the folders directly inside a folder (/ for the top), with how many files each holds and their size. Folders come from the files' groups: a file in /photos/2026 puts 2026 inside /photos. To browse a folder, call this, then list_media with folder and subfolders: false for its files.",
        inputSchema: z.object({
            folder: z
                .string()
                .max(1024)
                .optional()
                .describe("The folder to look in, such as /photos (default /)"),
        }),
        outputSchema: z.object({
            folder: z.string(),
            folders: z.array(
                z.object({
                    name: z.string(),
                    path: z.string(),
                    files: z.number(),
                    size: z.number(),
                }),
            ),
        }),
        annotations: { idempotentHint: true },
        async handler({ context, args }) {
            const folder = normalizeFolderFilter(args.folder ?? "/");
            const folders = await listFolders({
                userId: String(context.userId),
                appId: context.appId,
                folder,
            });
            return { folder, folders };
        },
    }),

    medialitTool({
        name: "get_media",
        title: "Get media",
        risk: "read",
        description:
            "Returns full metadata for a single media item identified by its ID.",
        inputSchema: z.object({
            mediaId: z.string().describe("Media item ID"),
        }),
        outputSchema: mediaSchema,
        annotations: { idempotentHint: true },
        async handler({ context, args }) {
            const media = await mediaService.getMediaDetails({
                userId: context.userId,
                appId: context.appId,
                mediaId: args.mediaId,
            });
            return media ?? notFound();
        },
    }),

    medialitTool({
        name: "get_media_count",
        title: "Get media count",
        risk: "read",
        description:
            "Returns the total number of media items in the connected app.",
        inputSchema: z.object({}),
        outputSchema: z.object({ count: z.number() }),
        annotations: { idempotentHint: true },
        async handler({ context }) {
            const count = await mediaQueries.getMediaCount({
                userId: context.userId,
                appId: context.appId,
            });
            return { count };
        },
    }),

    medialitTool({
        name: "get_total_storage",
        title: "Get total storage",
        risk: "read",
        description:
            "Returns the total storage used by the connected app and the account storage limit, both in bytes.",
        inputSchema: z.object({}),
        outputSchema: storageSchema,
        annotations: { idempotentHint: true },
        handler: ({ context }) => storageStats(context.user, context.appId),
    }),

    medialitTool({
        name: "delete_media",
        title: "Delete media",
        risk: "destructive",
        description:
            "Moves a media item to the trash. It disappears from the app at once and its public URL stops serving, but restore_media brings it back with the same mediaId and URLs for 30 days. After that it is permanently deleted.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item to delete"),
            ifVersion: ifVersionSchema,
        }),
        outputSchema: successMessageSchema,
        annotations: { openWorldHint: true },
        async handler({ context, args }) {
            try {
                await mediaService.deleteMedia({
                    userId: context.userId,
                    appId: context.appId,
                    mediaId: args.mediaId,
                    ifVersion: args.ifVersion,
                });
            } catch (error) {
                if (error instanceof PreconditionFailedError) {
                    return versionMismatch(error);
                }
                if (error instanceof MediaBusyError) {
                    return toolError("conflict", {
                        reason: "media_busy",
                        message: error.message,
                    });
                }
                throw error;
            }
            return { message: SUCCESS };
        },
    }),

    medialitTool({
        name: "list_trash",
        title: "List trash",
        risk: "read",
        description:
            "Returns a page of the app's trash: deleted media, most recently deleted first, with when each will be permanently deleted, and how many files and bytes the trash holds.",
        inputSchema: z.object({
            page: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe("Page number (default: 1)"),
            limit: z
                .number()
                .int()
                .min(1)
                .max(100)
                .optional()
                .describe("Items per page (default: 10)"),
        }),
        outputSchema: trashSchema,
        annotations: { idempotentHint: true },
        async handler({ context, args }) {
            const trash = await listTrash({
                userId: context.userId,
                appId: context.appId,
                page: args.page,
                limit: args.limit,
            });
            return {
                ...trash,
                items: trash.items.map((item) => ({
                    ...item,
                    trashedAt: item.trashedAt.toISOString(),
                    deleteAt: item.deleteAt.toISOString(),
                })),
            };
        },
    }),

    medialitTool({
        name: "restore_media",
        title: "Restore media",
        risk: "write",
        description:
            "Brings a media item back from the trash with the same mediaId, URLs, group and name. Fails with conflict when it has a unique path and another file is there now.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item to restore"),
        }),
        outputSchema: mediaSchema,
        annotations: { idempotentHint: false, openWorldHint: true },
        async handler({ context, args }) {
            try {
                await restoreMedia({
                    userId: context.userId,
                    appId: context.appId,
                    mediaId: args.mediaId,
                });
            } catch (error) {
                if (error instanceof TrashedMediaNotFoundError) {
                    return notFound();
                }
                if (error instanceof PathTakenError) {
                    return await pathTaken(error, context.appId);
                }
                if (error instanceof MediaBusyError) {
                    return toolError("conflict", {
                        reason: "media_busy",
                        message: error.message,
                    });
                }
                throw error;
            }
            const media = await mediaService.getMediaDetails({
                userId: context.userId,
                appId: context.appId,
                mediaId: args.mediaId,
            });
            return media ?? notFound();
        },
    }),

    medialitTool({
        name: "delete_from_trash",
        title: "Delete from trash",
        risk: "destructive",
        description:
            "Permanently deletes a media item in the trash, freeing its storage. This can't be undone.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item in the trash"),
        }),
        outputSchema: successMessageSchema,
        annotations: { openWorldHint: true },
        async handler({ context, args }) {
            try {
                await deleteTrashedMedia({
                    userId: context.userId,
                    appId: context.appId,
                    mediaId: args.mediaId,
                });
            } catch (error) {
                if (error instanceof TrashedMediaNotFoundError) {
                    return notFound();
                }
                if (error instanceof MediaBusyError) {
                    return toolError("conflict", {
                        reason: "media_busy",
                        message: error.message,
                    });
                }
                throw error;
            }
            return { message: SUCCESS };
        },
    }),

    medialitTool({
        name: "empty_trash",
        title: "Empty trash",
        risk: "destructive",
        description:
            "Permanently deletes everything in the app's trash, freeing its storage. This can't be undone.",
        inputSchema: z.object({}),
        outputSchema: emptyTrashSchema,
        annotations: { openWorldHint: true },
        handler: ({ context }) =>
            emptyTrash({ userId: context.userId, appId: context.appId }),
    }),

    medialitTool({
        name: "seal_media",
        title: "Seal media",
        // Sealing can't be undone, and a public upload becomes public.
        risk: "destructive",
        description:
            "Finalizes a temporary upload for retention, preventing automatic cleanup. Public uploads become publicly accessible. Already sealed items are returned unchanged. `processing` overrides the app's processing settings for this upload only.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item to seal"),
            processing: z
                .object({
                    videoStreaming: z
                        .enum(VIDEO_STREAMING_VALUES)
                        .optional()
                        .describe(
                            "How this video is prepared for playback, instead of the app's setting",
                        ),
                    generateCaptions: z
                        .boolean()
                        .optional()
                        .describe(
                            "Make captions for this video or audio file, instead of the app's setting",
                        ),
                    useWebP: z
                        .boolean()
                        .optional()
                        .describe(
                            "Convert this JPEG or PNG image to WebP, instead of the app's setting. false keeps the file exactly as uploaded",
                        ),
                })
                .strict()
                .optional()
                .describe(
                    "Processing settings for this upload. A field left out uses the app's setting.",
                ),
        }),
        outputSchema: mediaSchema,
        annotations: { openWorldHint: true },
        async handler({ context, args }) {
            try {
                return await mediaService.sealMedia({
                    userId: context.userId,
                    appId: context.appId,
                    mediaId: args.mediaId,
                    processing: args.processing,
                });
            } catch (error) {
                const message = (error as Error | undefined)?.message;
                if (message === "Media not found") return notFound();
                if (message === NOT_ENOUGH_STORAGE) {
                    return toolError("forbidden", {
                        reason: "not_enough_storage",
                        message: NOT_ENOUGH_STORAGE,
                    });
                }
                if (error instanceof PathTakenError) {
                    return await pathTaken(error, context.appId);
                }
                if (message === SEAL_IN_PROGRESS) {
                    return toolError("conflict", {
                        reason: "seal_in_progress",
                        message: SEAL_IN_PROGRESS,
                    });
                }
                if (error instanceof ReplaceTargetGoneError) {
                    return toolError("not_found", {
                        reason: "replace_target_gone",
                        message: error.message,
                    });
                }
                if (error instanceof MediaBusyError) {
                    return toolError("conflict", {
                        reason: "media_busy",
                        message: error.message,
                    });
                }
                if (error instanceof PreconditionFailedError) {
                    return versionMismatch(error);
                }
                throw error;
            }
        },
    }),

    medialitTool({
        name: "update_media",
        title: "Update media",
        risk: "destructive",
        description:
            "Moves, renames or re-captions a sealed media item. Confirm the changes with the user before overwriting existing metadata. Its mediaId, URLs, content and access stay. A file uploaded with uniquePath keeps a unique path, so a move to a path another file has fails with conflict. The new name must keep the file's extension.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item to update"),
            group: z
                .string()
                .nullable()
                .optional()
                .describe(
                    "The new group. For a file with a unique path, its folder, such as /photos/2026; empty or null moves it to /",
                ),
            name: z
                .string()
                .min(1)
                .optional()
                .describe("The new file name, with the same extension"),
            caption: z
                .string()
                .nullable()
                .optional()
                .describe("The new caption; empty or null clears it"),
            ifVersion: ifVersionSchema,
        }),
        outputSchema: mediaSchema,
        annotations: { idempotentHint: true },
        async handler({ context, args }) {
            const { mediaId, ifVersion, ...update } = args;
            if (
                update.group === undefined &&
                update.name === undefined &&
                update.caption === undefined
            ) {
                return toolError("validation_failed", {
                    reason: "nothing_to_update",
                    message: "Send group, name or caption",
                });
            }
            try {
                await updateMedia({
                    userId: context.userId,
                    appId: context.appId,
                    mediaId,
                    update,
                    ifVersion,
                });
            } catch (error) {
                if (error instanceof PreconditionFailedError) {
                    return versionMismatch(error);
                }
                if (error instanceof MediaBusyError) {
                    return toolError("conflict", {
                        reason: "media_busy",
                        message: error.message,
                    });
                }
                if (error instanceof MediaNotFoundError) return notFound();
                if (error instanceof InvalidPathError) {
                    return toolError("validation_failed", {
                        reason: "invalid_path",
                        message: error.message,
                    });
                }
                if (error instanceof PathTakenError) {
                    return await pathTaken(error, context.appId);
                }
                throw error;
            }
            const media = await mediaService.getMediaDetails({
                userId: context.userId,
                appId: context.appId,
                mediaId,
            });
            return media ?? notFound();
        },
    }),
];

/** A path_taken conflict, naming the file at the path when it is found. */
export async function pathTaken(error: PathTakenError, appId: string) {
    const { existing } = await pathTakenBody(error, appId);
    return toolError("conflict", {
        reason: "path_taken",
        message: error.message,
        ...(existing
            ? {
                  existingMediaId: existing.mediaId,
                  existingVersion: existing.version,
                  existingSha256: existing.sha256,
              }
            : {}),
    });
}
