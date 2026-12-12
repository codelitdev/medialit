import {
    HLS_RENDITIONS,
    VIDEO_STREAMING_VALUES,
} from "../../media-settings/video";
import { z } from "zod";

const accessSchema = z.enum(["public", "private"]);

export const mediaSchema = z.object({
    mediaId: z.string(),
    originalFileName: z.string(),
    mimeType: z.string(),
    size: z.number(),
    sha256: z
        .string()
        .nullable()
        .describe(
            "SHA-256 of the main file, lowercase hex. Null until it is known",
        ),
    version: z
        .number()
        .int()
        .describe(
            "Goes up by one each time the file's content, path or caption changes. Send it back as ifVersion so a write happens only if nobody changed the file since",
        ),
    uniquePath: z
        .boolean()
        .describe(
            "Uploaded with uniquePath: no other sealed file in the app has the same group and originalFileName, ignoring case",
        ),
    access: accessSchema,
    file: z.string(),
    thumbnail: z.string().optional(),
    caption: z.string().optional(),
    group: z.string().optional(),
    processing: z
        .object({
            status: z.enum(["pending", "processing", "ready", "failed"]),
            error: z.string().optional(),
        })
        .optional()
        .describe("Background processing of the media after seal"),
    derivatives: z
        .record(
            z.object({
                status: z.enum(["queued", "processing", "ready", "failed"]),
                url: z.string().optional(),
                mimeType: z.string().optional(),
                size: z.number().optional(),
                error: z.string().optional(),
                language: z
                    .string()
                    .optional()
                    .describe("Captions: the spoken language, ISO 639-1"),
                files: z
                    .object({
                        vtt: z.string(),
                        text: z.string(),
                        json: z.string(),
                    })
                    .optional()
                    .describe(
                        "Captions: URLs of the WebVTT, plain transcript and JSON transcript",
                    ),
            }),
        )
        .optional()
        .describe("Outputs made from the original, by name"),
    metadata: z
        .object({
            kind: z.enum(["video", "audio", "image"]),
            durationSeconds: z.number().optional(),
            width: z.number().optional(),
            height: z.number().optional(),
            rotation: z.number().optional(),
            frameRate: z.number().optional(),
            videoCodec: z.string().optional(),
            audioCodec: z.string().optional(),
            bitrate: z.number().optional(),
            sampleRate: z.number().optional(),
            channels: z.number().optional(),
            format: z.string().optional(),
        })
        .nullable()
        .optional()
        .describe(
            "Duration, size, codecs and format, read at seal. Null before seal",
        ),
});

export const mediaListItemSchema = mediaSchema.omit({
    file: true,
    processing: true,
    derivatives: true,
    metadata: true,
});

export const mediaListSchema = z.object({
    mediaItems: z.array(mediaListItemSchema),
});

export const trashSchema = z.object({
    items: z.array(
        mediaListItemSchema.extend({
            trashedAt: z.string().describe("When it was deleted"),
            deleteAt: z
                .string()
                .describe("When it will be permanently deleted"),
        }),
    ),
    total: z.number().int().describe("How many files the trash holds"),
    size: z
        .number()
        .describe("Bytes the trash takes; they count toward storage"),
});

export const emptyTrashSchema = z.object({
    deleted: z.number().int(),
    failed: z.number().int(),
});

export const storageSchema = z.object({
    storage: z.number(),
    maxStorage: z.number(),
    /** This month's video processing minutes; `allowed` is null when there
     * is no limit. */
    processingMinutes: z.object({
        used: z.number(),
        allowed: z.number().nullable(),
    }),
});

export const mediaSettingsSchema = z.object({
    useWebP: z.boolean(),
    webpOutputQuality: z.number().min(1).max(100),
    videoStreaming: z.enum(VIDEO_STREAMING_VALUES),
    hlsRenditions: z.array(z.enum(HLS_RENDITIONS)),
    generateCaptions: z.boolean(),
    captionsAvailable: z.boolean(),
});

export const successMessageSchema = z.object({
    message: z.string(),
});

export const signatureSchema = z.object({
    signature: z.string(),
});

export const whoamiSchema = z.object({
    auth: z.enum(["oauth", "apikey"]),
    email: z.string(),
    app: z.object({
        id: z.string(),
        name: z.string(),
        default: z.boolean(),
    }),
    files: z.number(),
    storage: z.number(),
    maxStorage: z.number(),
});

/** The `ifVersion` input of a conditional write (issue #309). */
export const ifVersionSchema = z
    .number()
    .int()
    .min(1)
    .max(999_999_999)
    .optional()
    .describe(
        "Only write if the file is still at this version, from its `version` field. Fails with conflict (reason version_mismatch, with the current version) otherwise",
    );
