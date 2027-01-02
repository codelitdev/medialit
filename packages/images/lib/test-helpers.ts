import { deflateSync } from "node:zlib";

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function crc32(bytes: Buffer): number {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
}

/**
 * A valid RGB PNG of `width` × `height`. With `rows`, only that many rows of
 * pixel data are written, so a huge declared size stays a few bytes: a
 * stand-in for a decompression bomb that no decoder should be handed.
 */
export function makePng(width: number, height: number, rows = height): Buffer {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
        row[1 + x * 3] = (x * 37) & 0xff;
        row[2 + x * 3] = (x * 91) & 0xff;
        row[3 + x * 3] = 128;
    }
    const raw = Buffer.concat(Array.from({ length: rows }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

/** A JPEG APP1 segment whose EXIF holds only `Orientation`. */
export function exifSegment(
    orientation: number,
    order: "II" | "MM" = "II",
): Buffer {
    const segment = Buffer.alloc(36);
    const little = order === "II";
    const u16 = (value: number, at: number) =>
        little
            ? segment.writeUInt16LE(value, at)
            : segment.writeUInt16BE(value, at);
    const u32 = (value: number, at: number) =>
        little
            ? segment.writeUInt32LE(value, at)
            : segment.writeUInt32BE(value, at);
    segment.writeUInt16BE(0xffe1, 0);
    segment.writeUInt16BE(segment.length - 2, 2);
    segment.write("Exif\0\0", 4, "latin1");
    segment.write(order, 10, "latin1");
    u16(42, 12);
    u32(8, 14); // the first IFD, from the byte order mark
    u16(1, 18); // one entry
    u16(0x0112, 20); // Orientation
    u16(3, 22); // SHORT
    u32(1, 24); // one value
    u16(orientation, 28);
    return segment;
}

/** Puts an EXIF orientation at the start of a JPEG. */
export function withOrientation(jpeg: Buffer, orientation: number): Buffer {
    return Buffer.concat([
        jpeg.subarray(0, 2),
        exifSegment(orientation),
        jpeg.subarray(2),
    ]);
}
