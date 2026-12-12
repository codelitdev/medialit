import { z } from "zod";
import mediaService from "../../media/service";
import { validateUploadConstraints } from "../../media/storage-middleware";
import type { MedialitMcpContext, MedialitMcpTool } from "../context";
import { medialitTool } from "../tool";
import { toolError, versionMismatch } from "./errors";
import { pathTaken } from "./media";
import {
    InvalidPathError,
    PathTakenError,
    isFolderGroup,
    uniqueLocation,
} from "../../media/media-path";
import { ifVersionSchema, mediaSchema } from "./schemas";
import {
    PreconditionFailedError,
    ReplaceRejectedError,
    ReplaceTargetGoneError,
} from "../../media/replace";

const BASE64_ERROR = toolError("validation_failed", {
    reason: "invalid_base64",
    message: "Invalid file data: could not decode base64 content.",
});

function isValidBase64(str: string): boolean {
    // Base64 must be non-empty and match the expected pattern
    if (str.length === 0) return false;
    // Allow standard base64 with optional padding
    return /^[A-Za-z0-9+/]*={0,2}$/.test(str);
}

const uploadInputSchema = z.object({
    fileBase64: z
        .string()
        .min(1, "Base64 content cannot be empty")
        .describe("Base64-encoded file content"),
    fileName: z
        .string()
        .min(1, "Filename cannot be empty")
        .describe("Filename with extension"),
    mimeType: z
        .string()
        .min(1, "MIME type cannot be empty")
        .describe("MIME type of the file"),
    caption: z.string().optional().describe("Optional caption for the file"),
    access: z
        .enum(["public", "private"])
        .optional()
        .describe("Access level (default: private)"),
    group: z
        .string()
        .optional()
        .describe(
            "Group for organizing files. A group starting with /, such as /photos/2026, is a folder: the file always keeps a unique path in it. Other groups are free-text labels",
        ),
    uniquePath: z
        .boolean()
        .optional()
        .describe(
            "Keep the file at a unique path: group is its folder and fileName its name. Always on for a group starting with /. Fails with a conflict when a sealed file in the app is already there, ignoring case",
        ),
    replaces: z
        .string()
        .optional()
        .describe(
            "The mediaId of a sealed file whose content this upload replaces when sealed. The file keeps its mediaId, URLs, path, caption and access, so access, group, caption and uniquePath are ignored. fileName must have the same extension. Sealing returns the replaced file",
        ),
    replacesVersion: ifVersionSchema.describe(
        "With replaces: only replace the file if it is still at this version, from its `version` field, when uploaded and when sealed. Fails with conflict (reason version_mismatch, with the current version) otherwise",
    ),
});

export const uploadTools = (): MedialitMcpTool[] => [
    medialitTool({
        name: "upload_media",
        title: "Upload media",
        risk: "write",
        description:
            "Upload a file to MediaLit storage from base64-encoded content. The upload is temporary until sealed.",
        inputSchema: uploadInputSchema,
        outputSchema: mediaSchema,
        annotations: { openWorldHint: true },
        handler: handleUploadMediaTool,
    }),
];

export async function handleUploadMediaTool({
    context,
    args,
}: {
    context: MedialitMcpContext;
    args: z.infer<typeof uploadInputSchema>;
}) {
    const { user, userId, appId } = context;

    if (args.replacesVersion !== undefined && !args.replaces) {
        return toolError("validation_failed", {
            reason: "replaces_version_without_replaces",
            message: "replacesVersion needs replaces",
        });
    }

    // Always on in a folder group, such as /photos.
    const uniquePath =
        !args.replaces &&
        (Boolean(args.uniquePath) || isFolderGroup(args.group));
    if (uniquePath) {
        try {
            uniqueLocation(args.group, args.fileName);
        } catch (err) {
            if (!(err instanceof InvalidPathError)) throw err;
            return toolError("validation_failed", {
                reason: "invalid_path",
                message: err.message,
            });
        }
    }

    // Validate base64
    if (!isValidBase64(args.fileBase64)) {
        return BASE64_ERROR;
    }

    let buffer: Buffer;
    try {
        buffer = Buffer.from(args.fileBase64, "base64");
        // Check that the decode actually consumed content and
        // that we didn't silently produce an empty buffer from garbage
        if (buffer.length === 0) {
            return BASE64_ERROR;
        }
    } catch {
        return BASE64_ERROR;
    }

    const validation = await validateUploadConstraints({
        size: buffer.length,
        user,
    });
    if (!validation.valid) {
        return toolError(
            validation.reason === "file_size_exceeded"
                ? "validation_failed"
                : "forbidden",
            { reason: validation.reason, message: validation.error },
        );
    }

    let mediaId: string;
    try {
        mediaId = await mediaService.upload({
            userId,
            appId,
            body: buffer,
            fileName: args.fileName,
            mimeType: args.mimeType,
            access: args.access || "private",
            caption: args.caption || "",
            group: args.group,
            uniquePath,
            replaces: args.replaces,
            replacesVersion: args.replacesVersion,
        });
    } catch (err) {
        if (err instanceof PreconditionFailedError) {
            return versionMismatch(err);
        }
        if (err instanceof ReplaceTargetGoneError) {
            return toolError("not_found", {
                reason: "replace_target_gone",
                message: err.message,
            });
        }
        if (err instanceof ReplaceRejectedError) {
            return toolError("validation_failed", {
                reason: "replace_rejected",
                message: err.message,
            });
        }
        if (err instanceof PathTakenError) {
            return await pathTaken(err, appId);
        }
        throw err;
    }
    return await mediaService.getMediaDetails({
        userId,
        appId,
        mediaId,
    });
}
