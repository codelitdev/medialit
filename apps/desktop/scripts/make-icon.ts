/**
 * Renders the app icon from the official MediaLit logo in the CodeLit
 * design system, on a transparent background, for `tauri icon`:
 *
 *   bun scripts/make-icon.ts icon-source.png
 *   bun x tauri icon icon-source.png
 *
 * and the macOS menu bar icon, a template image: the same mark in black,
 * keeping its opacity, which macOS tints to match the menu bar:
 *
 *   bun scripts/make-icon.ts --menu-bar src-tauri/icons/menu-bar.png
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

/** The mark's height in the menu bar, in points: Apple suggests about 16
 * for a menu bar icon, which matches the system's own icons. */
export const MENU_BAR_MARK = 16;
/** The menu bar is 22 points high; the image fills it, around the mark. */
const MENU_BAR_HEIGHT = 22;

/**
 * The logo as a macOS template image: every colour black at the logo's own
 * opacity, since macOS reads only the alpha of a template image. The view
 * box keeps the mark at MENU_BAR_MARK points in a MENU_BAR_HEIGHT image,
 * centred, so it is the size of the icons beside it.
 */
export function menuBarSvg(logo: string): string {
    const mark = 52; // the trimmed view box iconSvg uses, 6 to 58
    const side = (mark * MENU_BAR_HEIGHT) / MENU_BAR_MARK;
    const origin = 32 - side / 2;
    return iconSvg(logo)
        .replace(
            /rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)/g,
            (_, _r, _g, _b, alpha) =>
                alpha === undefined ? "rgb(0,0,0)" : `rgba(0,0,0,${alpha})`,
        )
        .replace(
            'viewBox="6 6 52 52"',
            `viewBox="${origin} ${origin} ${side} ${side}"`,
        );
}

/** 22 points high at 2x, the size of a menu bar icon on a Retina screen. */
export const MENU_BAR_SIZE = 44;

if (import.meta.main) {
    const logo = await readFile(logoPath, "utf8");
    const menuBar = process.argv[2] === "--menu-bar";
    const svg = menuBar ? menuBarSvg(logo) : iconSvg(logo);
    const size = menuBar ? MENU_BAR_SIZE : 1024;
    await sharp(Buffer.from(svg), { density: 1200 })
        .resize(size, size)
        .png()
        .toFile(
            (menuBar ? process.argv[3] : process.argv[2]) ??
                (menuBar ? "menu-bar.png" : "icon-source.png"),
        );
}
