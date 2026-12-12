/** Draws the source icon (four purple petals) for `tauri icon`. */
import { deflateSync } from "node:zlib";

const size = 1024;
const px = new Uint8Array(size * size * 4);
const purple = [147, 92, 214];
function inPetal(
    x: number,
    y: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
) {
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
}
for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        // Rounded square background.
        const r = 200,
            m = 40;
        const dx = Math.max(m + r - x, 0, x - (size - m - r));
        const dy = Math.max(m + r - y, 0, y - (size - m - r));
        const inside =
            x >= m &&
            y >= m &&
            x < size - m &&
            y < size - m &&
            dx * dx + dy * dy <= r * r;
        if (!inside) continue;
        const c = size / 2;
        const petal =
            inPetal(x, y, c, c - 230, 70, 160) ||
            inPetal(x, y, c, c + 230, 70, 160) ||
            inPetal(x, y, c - 230, c, 160, 70) ||
            inPetal(x, y, c + 230, c, 160, 70);
        const [cr, cg, cb] = petal ? purple : [250, 247, 244];
        px.set([cr, cg, cb, 255], i);
    }
}
const rows = new Uint8Array(size * (size * 4 + 1));
for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0;
    rows.set(
        px.subarray(y * size * 4, (y + 1) * size * 4),
        y * (size * 4 + 1) + 1,
    );
}
const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
};
const ihdr = new Uint8Array(13);
new DataView(ihdr.buffer).setUint32(0, size);
new DataView(ihdr.buffer).setUint32(4, size);
ihdr.set([8, 6, 0, 0, 0], 8);
await Bun.write(
    process.argv[2] ?? "icon-source.png",
    new Blob([
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", ihdr),
        chunk("IDAT", new Uint8Array(deflateSync(rows))),
        chunk("IEND", new Uint8Array()),
    ]),
);
