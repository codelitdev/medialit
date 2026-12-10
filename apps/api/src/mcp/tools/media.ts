import { z } from "zod";
import { VIDEO_STREAMING_VALUES } from "@medialit/models";
import mediaService from "../../media/service";
import mediaQueries from "../../media/queries";
import { storageStats } from "../../billing/usage";
import { NOT_ENOUGH_STORAGE, SUCCESS } from "../../config/strings";
import type { MedialitMcpTool } from "../context";
import { medialitTool } from "../tool";
import { notFound, toolError } from "./errors";
import { SEAL_IN_PROGRESS } from "../../media/seal";
import { normalizeFolderFilter, PathTakenError } from "../../media/media-path";
import {
    mediaListSchema,
    mediaSchema,
    storageSchema,
    successMessageSchema,
} from "./schemas";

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
                folder:
                    args.folder === undefined
                        ? undefined
                        : normalizeFolderFilter(args.folder),
            });
            return { mediaItems };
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
            "Permanently deletes a media item. This action cannot be undone.",
        inputSchema: z.object({
            mediaId: z.string().describe("ID of the media item to delete"),
        }),
        outputSchema: successMessageSchema,
        annotations: { openWorldHint: true },
        async handler({ context, args }) {
            await mediaService.deleteMedia({
                userId: context.userId,
                appId: context.appId,
                mediaId: args.mediaId,
            });
            return { message: SUCCESS };
        },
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
                    return toolError("conflict", {
                        reason: "path_taken",
                        message: error.message,
                    });
                }
                if (message === SEAL_IN_PROGRESS) {
                    return toolError("conflict", {
                        reason: "seal_in_progress",
                        message: SEAL_IN_PROGRESS,
                    });
                }
                throw error;
            }
        },
    }),
];
