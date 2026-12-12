/**
 * Renders the app icon from the official MediaLit logo in the CodeLit
 * design system, on a transparent background, for `tauri icon`:
 *
 *   bun scripts/make-icon.ts icon-source.png
 *   bun x tauri icon icon-source.png
 *
 * The logo's colours are OKLCH, which the SVG renderer does not read, so
 * they are converted to sRGB here. The view box is trimmed to the mark so
 * it fills the icon; the mark itself is unchanged.
 */
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const logoPath = require.resolve(
    "@codelitdev/design-system/assets/logo-medialit.svg",
);

/** OKLCH (lightness 0–1, chroma, hue in degrees) to 8-bit sRGB. */
export function oklchToRgb(l: number, c: number, h: number): number[] {
    const a = c * Math.cos((h * Math.PI) / 180);
    const b = c * Math.sin((h * Math.PI) / 180);
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const linear = [
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
    ];
    return linear.map((v) => {
        const x = Math.min(1, Math.max(0, v));
        const srgb =
            x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
        return Math.round(srgb * 255);
    });
}

/** The logo SVG with sRGB colours and a view box trimmed to the mark. */
export function iconSvg(logo: string): string {
    return logo
        .replace(
            /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)/g,
            (_, l, c, h, alpha) => {
                const [r, g, b] = oklchToRgb(+l, +c, +h);
                return alpha === undefined
                    ? `rgb(${r},${g},${b})`
                    : `rgba(${r},${g},${b},${alpha})`;
            },
        )
        .replace('viewBox="0 0 64 64"', 'viewBox="6 6 52 52"');
}

if (import.meta.main) {
    const svg = iconSvg(await readFile(logoPath, "utf8"));
    await sharp(Buffer.from(svg), { density: 1200 })
        .resize(1024, 1024)
        .png()
        .toFile(process.argv[2] ?? "icon-source.png");
}
