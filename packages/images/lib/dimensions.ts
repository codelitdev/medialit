import { open } from "node:fs/promises";

export type ImageFormat = "png" | "jpeg" | "webp" | "gif";

/** How to turn the stored pixels to show the image: EXIF's `Orientation`.
 * 1 is as stored, 2 to 4 are flips and a half turn, and 5 to 8 also swap
 * width and height. */
export type ImageOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface ImageInfo {
    format: ImageFormat;
    /** Of the pixels as stored, before `orientation`. */
    width: number;
    height: number;
    /** JPEG only, and only when it isn't 1. Phones store an upright photo
     * lying on its side and set this. */
    orientation?: ImageOrientation;
}

/** Reads `length` bytes at `offset`; returns fewer at the end of the file. */
export type ByteReader = (offset: number, length: number) => Promise<Buffer>;

/** How many JPEG segments to walk before giving up on finding the frame. */
const MAX_JPEG_SEGMENTS = 4096;

function isJpegFrameMarker(marker: number): boolean {
    // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    return (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
    );
}

/** An APP1 segment holds at most this much. */
const MAX_EXIF_BYTES = 65_533;

/** The `Orientation` tag from an EXIF segment's bytes, or 1 when it doesn't
 * say or is malformed. */
function exifOrientation(segment: Buffer): ImageOrientation {
    if (segment.length < 14) return 1;
    const tiff = segment.subarray(6);
    const order = tiff.toString("latin1", 0, 2);
    if (order !== "II" && order !== "MM") return 1;
    const little = order === "II";
    const u16 = (at: number) =>
        little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
    const u32 = (at: number) =>
        little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
    if (u16(2) !== 42) return 1;
    const ifd = u32(4);
    if (ifd + 2 > tiff.length) return 1;
    const entries = u16(ifd);
    for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > tiff.length) return 1;
        if (u16(entry) !== 0x0112) continue;
        // One SHORT, stored in the entry itself.
        if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return 1;
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? (value as ImageOrientation) : 1;
    }
    return 1;
}

async function jpegSize(
    read: ByteReader,
): Promise<Omit<ImageInfo, "format"> | null> {
    let offset = 2;
    let orientation: ImageOrientation | undefined;
    for (let i = 0; i < MAX_JPEG_SEGMENTS; i++) {
        const head = await read(offset, 4);
        if (head.length < 4 || head[0] !== 0xff) return null;
        const marker = head[1];
        if (marker === 0xff) {
            // Fill byte.
            offset += 1;
            continue;
        }
        if (
            marker === 0xd8 ||
            marker === 0x01 ||
            (marker >= 0xd0 && marker <= 0xd7)
        ) {
            // Markers without a length.
            offset += 2;
            continue;
        }
        if (marker === 0xd9 || marker === 0xda) {
            // End of image, or start of scan before any frame header.
            return null;
        }
        const length = head.readUInt16BE(2);
        if (length < 2) return null;
        if (isJpegFrameMarker(marker)) {
            const frame = await read(offset + 4, 5);
            if (frame.length < 5) return null;
            return {
                height: frame.readUInt16BE(1),
                width: frame.readUInt16BE(3),
                ...(orientation && orientation !== 1 ? { orientation } : {}),
            };
        }
        if (marker === 0xe1 && orientation === undefined) {
            // Other APP1 segments, such as XMP, can come before EXIF.
            const segment = await read(
                offset + 4,
                Math.min(length - 2, MAX_EXIF_BYTES),
            );
            if (segment.toString("latin1", 0, 6) === "Exif\0\0") {
                orientation = exifOrientation(segment);
            }
        }
        offset += 2 + length;
    }
    return null;
}

/** Width and height as shown, after `orientation`. */
export function displaySize(info: ImageInfo): {
    width: number;
    height: number;
} {
    return (info.orientation ?? 1) >= 5
        ? { width: info.height, height: info.width }
        : { width: info.width, height: info.height };
}

/**
 * Reads an image's format, width and height from its header, without
 * decoding it. Supports PNG, JPEG, WebP and GIF. Returns null when the bytes
 * aren't one of these, or the header is cut short.
 *
 * Decoders allocate memory by pixels, not bytes: a small PNG can declare
 * 30,000 × 30,000 pixels and need gigabytes to decode, so check this before
 * handing an untrusted image to a decoder.
 */
export async function readImageInfo(
    read: ByteReader,
): Promise<ImageInfo | null> {
    const head = await read(0, 32);
    if (
        head.length >= 24 &&
        head.readUInt32BE(0) === 0x89504e47 &&
        head.readUInt32BE(4) === 0x0d0a1a0a
    ) {
        if (head.toString("ascii", 12, 16) !== "IHDR") return null;
        return {
            format: "png",
            width: head.readUInt32BE(16),
            height: head.readUInt32BE(20),
        };
    }
    if (
        head.length >= 3 &&
        head[0] === 0xff &&
        head[1] === 0xd8 &&
        head[2] === 0xff
    ) {
        const size = await jpegSize(read);
        return size ? { format: "jpeg", ...size } : null;
    }
    if (head.length >= 10 && head.toString("ascii", 0, 4) === "GIF8") {
        return {
            format: "gif",
            width: head.readUInt16LE(6),
            height: head.readUInt16LE(8),
        };
    }
    if (
        head.length >= 30 &&
        head.toString("ascii", 0, 4) === "RIFF" &&
        head.toString("ascii", 8, 12) === "WEBP"
    ) {
        const chunk = head.toString("ascii", 12, 16);
        if (chunk === "VP8X") {
            return {
                format: "webp",
                width: 1 + head.readUIntLE(24, 3),
                height: 1 + head.readUIntLE(27, 3),
            };
        }
        if (chunk === "VP8 ") {
            return {
                format: "webp",
                width: head.readUInt16LE(26) & 0x3fff,
                height: head.readUInt16LE(28) & 0x3fff,
            };
        }
        if (chunk === "VP8L") {
            const bits = head.readUInt32LE(21);
            return {
                format: "webp",
                width: 1 + (bits & 0x3fff),
                height: 1 + ((bits >> 14) & 0x3fff),
            };
        }
        return null;
    }
    return null;
}

/** `readImageInfo` for a local file. Reads only the header's bytes. */
export async function readImageInfoFromFile(
    path: string,
): Promise<ImageInfo | null> {
    const file = await open(path, "r");
    try {
        return await readImageInfo(async (offset, length) => {
            const bytes = new Uint8Array(length);
            const { bytesRead } = await file.read(bytes, 0, length, offset);
            return Buffer.from(bytes.buffer, 0, bytesRead);
        });
    } finally {
        await file.close();
    }
}

/** `readImageInfo` for bytes held in memory. */
export function readImageInfoFromBuffer(
    bytes: Buffer,
): Promise<ImageInfo | null> {
    return readImageInfo(async (offset, length) =>
        bytes.subarray(offset, offset + length),
    );
}
