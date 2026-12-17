/// <reference types="bun" />
/**
 * Renders the app's icons from the official MediaLit logo in the CodeLit
 * design system, the way the desktop app's icon is made:
 *
 *   bun scripts/make-icons.ts
 *
 * The mark is not redrawn: the logo's OKLCH colours are converted to sRGB
 * and its view box trimmed to the mark (see the desktop app's
 * scripts/make-icon.ts), then it is placed on the design system's
 * background colour where a platform needs an opaque icon.
 */
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import sharp from "sharp";
import { iconSvg } from "../../desktop/scripts/make-icon";
import { light as colors } from "../src/tokens";

const require = createRequire(import.meta.url);
const logoPath = require.resolve(
    "@codelitdev/design-system/assets/logo-medialit.svg",
);
const out = join(import.meta.dir, "..", "assets");

/** The mark at `markShare` of a `size` square, on `background` or clear. */
async function render(
    svg: string,
    size: number,
    markShare: number,
    background?: string,
): Promise<Buffer> {
    const mark = Math.round(size * markShare);
    const markPng = await sharp(Buffer.from(svg), { density: 1200 })
        .resize(mark, mark)
        .png()
        .toBuffer();
    return sharp({
        create: {
            width: size,
            height: size,
            channels: 4,
            background: background ?? { r: 0, g: 0, b: 0, alpha: 0 },
        },
    })
        .composite([{ input: markPng, gravity: "center" }])
        .png()
        .toBuffer();
}

if (import.meta.main) {
    const svg = iconSvg(await readFile(logoPath, "utf8"));
    // Android draws only the alpha of a monochrome icon.
    const mono = svg.replace(
        /rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)/g,
        (_, _r, _g, _b, alpha) =>
            alpha === undefined ? "rgb(0,0,0)" : `rgba(0,0,0,${alpha})`,
    );
    await mkdir(out, { recursive: true });
    const files: [string, Promise<Buffer>][] = [
        // iOS and the stores want an opaque square.
        ["icon.png", render(svg, 1024, 0.62, colors.background)],
        // Android masks adaptive icons to the middle 66%.
        ["android-icon-foreground.png", render(svg, 1024, 0.5)],
        ["android-icon-monochrome.png", render(mono, 1024, 0.5)],
        ["splash-icon.png", render(svg, 512, 0.9)],
        ["favicon.png", render(svg, 48, 0.9)],
        // Shown in the app's header.
        ["logo.png", render(svg, 192, 1)],
    ];
    for (const [name, png] of files) {
        await sharp(await png).toFile(join(out, name));
        console.log(`wrote assets/${name}`);
    }
}
