import { AccessControl } from "./access-control";

export interface Media {
    fileName: string;
    mediaId: string;
    /** Internal ID of the app the media belongs to. */
    appId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    /** SHA-256 of the main file's bytes, lowercase hex. Null until it is
     * known; missing on older servers. */
    sha256?: string | null;
    /** Uploaded with `uniquePath`: no other sealed file in the app has the
     * same group and originalFileName, ignoring case. Missing on older
     * servers. */
    uniquePath?: boolean;
    /** Goes up by one on each change a client makes: a content replace or
     * a new group, name or caption. Send it back to make a write
     * conditional. Missing on older servers. */
    version?: number;
    thumbnailGenerated: boolean;
    accessControl: AccessControl;
    group?: string;
    caption?: string;
    file?: string;
    temp?: boolean;
    /** Background processing of sealed media: `pending` until seal. */
    processing?: MediaProcessing;
    /** Outputs made from the original, by name (`thumbnail`, `mp4`,
     * `hls`). `url` is set once a derivative is ready. */
    derivatives?: Record<string, MediaDerivative>;
    /** Duration, size, codecs and format, read at seal. Null before seal,
     * or when the file couldn't be read. Missing on older servers. */
    metadata?: MediaMetadata | null;
}

export type ProcessingStatus = "pending" | "processing" | "ready" | "failed";

export interface MediaProcessing {
    status: ProcessingStatus;
    error?: string;
}

export interface MediaDerivative {
    status: "queued" | "processing" | "ready" | "failed";
    url?: string;
    mimeType?: string;
    size?: number;
    error?: string;
    /** Captions only: the spoken language, ISO 639-1. */
    language?: string;
    /** Captions only: the WebVTT, the plain transcript and the JSON
     * transcript (segments with start and end times). */
    files?: CaptionFiles;
}

export interface CaptionFiles {
    vtt: string;
    text: string;
    json: string;
}

/** Technical metadata, read when the media is sealed. Fields that don't
 * apply are left out. Width and height are as displayed. */
export interface MediaMetadata {
    kind: "video" | "audio" | "image";
    durationSeconds?: number;
    width?: number;
    height?: number;
    rotation?: 0 | 90 | 180 | 270;
    frameRate?: number;
    videoCodec?: string;
    audioCodec?: string;
    /** Bits per second, the whole file. */
    bitrate?: number;
    sampleRate?: number;
    channels?: number;
    /** The container or image format. */
    format?: string;
}
