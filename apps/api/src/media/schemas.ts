import Joi from "joi";
import {
    AccessControl,
    VIDEO_STREAMING_VALUES,
    type MediaDerivative,
    type MediaMetadata,
    type MediaProcessing,
} from "@medialit/models";
import {
    MEDIA_CHANGES_DEFAULT_LIMIT,
    MEDIA_CHANGES_MAX_LIMIT,
} from "../config/constants";

export const uploadMediaSchema = Joi.object({
    caption: Joi.string().optional().allow(""),
    access: Joi.string().valid("public", "private").optional(),
    group: Joi.string().optional(),
    uniquePath: Joi.string()
        .valid("true", "false", "1", "0")
        .optional()
        .description(
            "`true` keeps the file at a unique path: `group` is its folder, such as `/photos/2026`, and the file name its name. Both are checked and normalized, and the upload fails with 409 when a sealed file in the app is already at that path, ignoring case. Always on when `group` starts with `/`.",
        ),
    replaces: Joi.string()
        .max(64)
        .optional()
        .description(
            "The mediaId of a sealed file in the app whose content this upload replaces when it is sealed. The file keeps its mediaId, URLs, path, caption and access; the new file must have the same extension.",
        ),
    replacesVersion: Joi.string()
        .pattern(/^[1-9][0-9]{0,8}$/)
        .optional()
        .messages({
            "string.pattern.base":
                '"replacesVersion" must be a version, a whole number from 1',
        })
        .description(
            "With `replaces`: the file's `version` this replacement is based on. The upload fails with 412 if the file has changed since, and so does the seal if it changes while the upload runs.",
        ),
});

/** `PATCH /media/:mediaId` (issue #308): the fields to change. */
export const updateMediaSchema = Joi.object({
    group: Joi.string()
        .max(1024)
        .allow("", null)
        .description(
            "The new group. For a file with a unique path, its folder, such as `/photos/2026`; empty or null moves it to `/`.",
        ),
    name: Joi.string()
        .min(1)
        .max(255)
        .description(
            "The new file name (`originalFileName`). It must keep the file's extension.",
        ),
    caption: Joi.string()
        .allow("", null)
        .description("The new caption; empty or null clears it."),
})
    .min(1)
    .unknown(false);

/** The seal request's optional `processing` override (pipelines-phase-2.md,
 * D9). Other top-level fields are ignored, as before phase 2, so a client
 * that sends extra fields keeps working. Unknown fields inside `processing` are refused, so a typo
 * doesn't silently fall back to the app's setting. */
export const sealMediaSchema = Joi.object({
    processing: Joi.object({
        videoStreaming: Joi.string()
            .valid(...VIDEO_STREAMING_VALUES)
            .optional(),
        generateCaptions: Joi.boolean().strict().optional(),
        useWebP: Joi.boolean().strict().optional(),
    })
        .optional()
        .allow(null),
}).unknown(true);

export const getMediaSchema = Joi.object({
    page: Joi.number().positive(),
    limit: Joi.number().positive(),
    access: Joi.string().valid("public", "private"),
    group: Joi.string(),
    sha256: Joi.string()
        .hex()
        .length(64)
        .lowercase()
        .description(
            "Only media whose main file has this SHA-256 (hex), for example to check whether a file is already uploaded",
        ),
    folder: Joi.string()
        .max(1024)
        .allow("")
        .description(
            "Only media whose group is this folder or a folder below it, such as `/photos` for `/photos` and `/photos/2026`, ignoring case. Unlike `group`, `/photos` doesn't match `/photos-old`. `/` matches every group that starts with `/`.",
        ),
    subfolders: Joi.boolean()
        .default(true)
        .description(
            "With `false`, only media directly in `folder` (`/` when `folder` is left out), not in the folders below it, as a file browser shows a folder. List those folders with POST /media/folders. A group without a leading slash, such as `avatars`, counts as the folder `/avatars`.",
        ),
});

export const mediaFoldersSchema = Joi.object({
    folder: Joi.string()
        .max(1024)
        .allow("")
        .default("/")
        .description(
            "The folder to look in, such as `/photos`; `/` (the default) for the top. Case is ignored.",
        ),
});

const folderEntrySchema = Joi.object({
    name: Joi.string()
        .required()
        .description("The folder's name, such as `2026`"),
    path: Joi.string()
        .required()
        .description(
            "The folder's path, such as `/photos/2026`: pass it as `folder` to look inside",
        ),
    files: Joi.number()
        .integer()
        .required()
        .description("Files in this folder and the folders below it"),
    size: Joi.number().required().description("Their total size in bytes"),
});

export const mediaFoldersResponseSchema = Joi.object({
    folder: Joi.string()
        .required()
        .description("The folder listed, normalized, such as `/photos`"),
    folders: Joi.array()
        .items(folderEntrySchema)
        .required()
        .description(
            "The folders directly inside it, by name. A folder exists while it holds a file; at most 1000 are listed.",
        ),
});

export const mediaChangesSchema = Joi.object({
    cursor: Joi.string()
        .max(2048)
        .description(
            "The cursor from the last response. Leave it out to start from the beginning: every sealed media, then what changes after",
        ),
    limit: Joi.number()
        .integer()
        .min(1)
        .max(MEDIA_CHANGES_MAX_LIMIT)
        .default(MEDIA_CHANGES_DEFAULT_LIMIT),
    folder: Joi.string()
        .max(1024)
        .description(
            "Only changes in this folder or a folder below it, ignoring case, matched like the folder filter of POST /media/get",
        ),
});

export interface MediaResponse {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    /** SHA-256 of the main file, lowercase hex. Null until known. */
    sha256: string | null;
    /** The file holds a unique path: group + originalFileName. */
    uniquePath: boolean;
    /** Goes up by one on each change a client makes; send it back in
     * If-Match to make a write conditional (issue #309). */
    version: number;
    access: AccessControl;
    file: string;
    thumbnail: string;
    caption?: string;
    group?: string;
    /** Background processing of sealed media. */
    processing: MediaProcessing;
    /** Outputs made from the original, by name. `url` is set once ready. */
    derivatives: Record<string, MediaDerivative>;
    /** Duration, size, codecs and format, read at seal. Null before seal,
     * or when the file couldn't be read. */
    metadata: MediaMetadata | null;
}

export interface MediaListItemResponse {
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
}

export const mediaResponseSchema = Joi.object<MediaResponse>({
    mediaId: Joi.string().required(),
    originalFileName: Joi.string().required(),
    mimeType: Joi.string().required(),
    size: Joi.number().required(),
    sha256: Joi.string()
        .pattern(/^[0-9a-f]{64}$/)
        .allow(null)
        .required()
        .description(
            "SHA-256 of the main file's bytes, lowercase hex. Null until it is known: media uploaded before hashes were kept gets it from a background job. Changes when seal converts the file to WebP.",
        ),
    uniquePath: Joi.boolean()
        .required()
        .description(
            "The file was uploaded with `uniquePath`: no other sealed file in the app has the same `group` and `originalFileName`, ignoring case.",
        ),
    version: Joi.number()
        .integer()
        .min(1)
        .required()
        .description(
            "Goes up by one each time the file's content is replaced or its group, name or caption changes. Send it back as `If-Match` (PATCH and delete) or `replacesVersion` (a replacement upload) to make the write fail with 412 if the file has changed since.",
        ),
    access: Joi.string().valid("public", "private").required(),
    file: Joi.string().uri().required(),
    thumbnail: Joi.string().uri().optional().allow(""),
    caption: Joi.string().optional().allow(""),
    group: Joi.string().optional(),
    processing: Joi.object({
        status: Joi.string()
            .valid("pending", "processing", "ready", "failed")
            .required(),
        error: Joi.string().optional(),
    }).required(),
    derivatives: Joi.object()
        .pattern(
            Joi.string(),
            Joi.object({
                status: Joi.string()
                    .valid("queued", "processing", "ready", "failed")
                    .required(),
                url: Joi.string().uri().optional(),
                mimeType: Joi.string().optional(),
                size: Joi.number().optional(),
                error: Joi.string().optional(),
                language: Joi.string().optional(),
                files: Joi.object({
                    vtt: Joi.string().uri().required(),
                    text: Joi.string().uri().required(),
                    json: Joi.string().uri().required(),
                }).optional(),
            }),
        )
        .required(),
    metadata: Joi.object({
        kind: Joi.string().valid("video", "audio", "image").required(),
        durationSeconds: Joi.number().optional(),
        width: Joi.number().optional(),
        height: Joi.number().optional(),
        rotation: Joi.number().valid(0, 90, 180, 270).optional(),
        frameRate: Joi.number().optional(),
        videoCodec: Joi.string().optional(),
        audioCodec: Joi.string().optional(),
        bitrate: Joi.number().optional(),
        sampleRate: Joi.number().optional(),
        channels: Joi.number().optional(),
        format: Joi.string().optional(),
    })
        .allow(null)
        .description(
            "Duration, size, codecs and format, read at seal. Null before seal or when the file couldn't be read.",
        ),
});

export const mediaListItemResponseSchema = Joi.object<MediaListItemResponse>({
    mediaId: Joi.string().required(),
    originalFileName: Joi.string().required(),
    mimeType: Joi.string().required(),
    size: Joi.number().required(),
    sha256: Joi.string()
        .pattern(/^[0-9a-f]{64}$/)
        .allow(null)
        .required()
        .description(
            "SHA-256 of the main file's bytes, lowercase hex. Null until it is known: media uploaded before hashes were kept gets it from a background job. Changes when seal converts the file to WebP.",
        ),
    uniquePath: Joi.boolean()
        .required()
        .description(
            "The file was uploaded with `uniquePath`: no other sealed file in the app has the same `group` and `originalFileName`, ignoring case.",
        ),
    version: Joi.number()
        .integer()
        .min(1)
        .required()
        .description(
            "Goes up by one each time the file's content is replaced or its group, name or caption changes. Send it back as `If-Match` (PATCH and delete) or `replacesVersion` (a replacement upload) to make the write fail with 412 if the file has changed since.",
        ),
    access: Joi.string().valid("public", "private").required(),
    thumbnail: Joi.string().uri().optional().allow(""),
    caption: Joi.string().optional().allow(""),
    group: Joi.string().optional(),
    createdAt: Joi.date().iso().required(),
});

export const trashQuerySchema = Joi.object({
    page: Joi.number().integer().positive(),
    limit: Joi.number()
        .integer()
        .positive()
        .max(100)
        .description("Files per page, up to 100. Default 10."),
});

export const trashResponseSchema = Joi.object({
    items: Joi.array()
        .items(
            (mediaListItemResponseSchema as Joi.ObjectSchema).keys({
                thumbnail: Joi.string()
                    .uri()
                    .optional()
                    .allow("")
                    .description(
                        "A signed URL of the thumbnail while the file is in the trash",
                    ),
                trashedAt: Joi.date().iso().required(),
                deleteAt: Joi.date()
                    .iso()
                    .required()
                    .description("When the file is permanently deleted"),
            }),
        )
        .required(),
    total: Joi.number()
        .integer()
        .required()
        .description("How many files the trash holds"),
    size: Joi.number()
        .required()
        .description(
            "Bytes the trash takes, counted toward storage like other files",
        ),
});

export const mediaChangesResponseSchema = Joi.object({
    changes: Joi.array()
        .items(
            Joi.object({
                type: Joi.string().valid("upsert", "delete").required(),
                media: (mediaListItemResponseSchema as Joi.ObjectSchema)
                    .keys({ updatedAt: Joi.date().iso().required() })
                    .description(
                        "For an upsert: the media as it is now. Its file and derivatives come from POST /media/get/{mediaId}.",
                    ),
                mediaId: Joi.string().description("For a delete"),
                group: Joi.string().description(
                    "For a delete: the group the media left. Absent when it had none.",
                ),
                originalFileName: Joi.string().description(
                    "For a delete: the file name the media left",
                ),
                deletedAt: Joi.date().iso().description("For a delete"),
            }),
        )
        .required(),
    cursor: Joi.string()
        .required()
        .description("Send this next time to get the changes after these"),
    hasMore: Joi.boolean()
        .required()
        .description("More changes follow; ask again at once with `cursor`"),
});

export const mediaCountResponseSchema = Joi.object({
    count: Joi.number().required(),
});

export const mediaSizeResponseSchema = Joi.object({
    storage: Joi.number().required(),
    maxStorage: Joi.number().required(),
    processingMinutes: Joi.object({
        used: Joi.number().required(),
        allowed: Joi.number()
            .allow(null)
            .required()
            .description("Null when there is no limit"),
    }).description("Video processing minutes this calendar month (UTC)"),
});
