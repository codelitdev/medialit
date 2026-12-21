export type AccessControl = "private" | "public";

export interface Media {
    fileName: string;
    mediaId: string;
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
    /** Goes up by one each time the file's content, path or caption
     * changes. Pass it as `ifVersion` so a write happens only if nobody
     * changed the file since. Missing on older servers. */
    version?: number;
    thumbnailGenerated: boolean;
    accessControl: AccessControl;
    group?: string;
    caption?: string;
    file?: string;
    temp?: boolean;
    /** Background processing of sealed media: `pending` until seal. */
    processing?: MediaProcessing;
    /** Outputs made from the original, by name (`thumbnail`; `poster`,
     * `hls` and others later). `url` is set once a derivative is ready. */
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

/** A sealed file as the changes feed returns it: what `list` returns,
 * plus when it last changed. */
export interface MediaChangeItem {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    sha256: string | null;
    uniquePath: boolean;
    /** See `Media.version`. Missing on older servers. */
    version?: number;
    access: AccessControl;
    /** Empty when the file has no thumbnail. */
    thumbnail: string;
    caption?: string;
    group?: string;
    createdAt: string;
    updatedAt: string;
}

/** One change in the feed. A move to another path comes as a `delete` at
 * the old path, then an `upsert` at the new one. */
export type MediaChange =
    | { type: "upsert"; media: MediaChangeItem }
    | {
          type: "delete";
          mediaId: string;
          /** The group the file left; missing when it had none. */
          group?: string;
          originalFileName: string;
          deletedAt: string;
      };

export interface MediaChanges {
    changes: MediaChange[];
    /** Send this to `changes` next time. */
    cursor: string;
    /** More changes follow: call `changes` again at once with `cursor`. */
    hasMore: boolean;
}

/** A file in the trash, as `listTrash` returns it. */
export interface TrashItem {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    sha256: string | null;
    uniquePath: boolean;
    version: number;
    access: AccessControl;
    /** A signed URL of its thumbnail; empty when it has none. */
    thumbnail: string;
    caption?: string;
    group?: string;
    createdAt: string;
    /** When it was deleted. */
    trashedAt: string;
    /** When it will be permanently deleted. */
    deleteAt: string;
}

export interface Trash {
    items: TrashItem[];
    /** How many files the trash holds. */
    total: number;
    /** Bytes the trash takes. They count toward storage. */
    size: number;
}
