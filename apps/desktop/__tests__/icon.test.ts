import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { iconSvg, menuBarSvg, oklchToRgb } from "../scripts/make-icon";

const logo = createRequire(import.meta.url).resolve(
    "@codelitdev/design-system/assets/logo-medialit.svg",
);

describe("app icon from the official logo", () => {
    test("converts the logo's OKLCH purple to the brand's sRGB", () => {
        // #966cd7, the same colour as assets/logo.svg.
        expect(oklchToRgb(0.62, 0.16, 300)).toEqual([150, 108, 215]);
    });

    test("keeps the mark and only swaps colours and the view box", async () => {
        const source = await readFile(logo, "utf8");
        const svg = iconSvg(source);
        expect(svg).not.toContain("oklch(");
        expect(svg).toContain('stroke="rgb(150,108,215)"');
        expect(svg).toContain('fill="rgba(150,108,215,0.15)"');
        const paths = (s: string) => s.match(/<path[^>]*>/g);
        expect(paths(svg)).toEqual(paths(source));
        // No background shape: the icon stays transparent around the mark.
        expect(svg).not.toContain("<rect");
    });

    test("the menu bar icon is the same mark in black, keeping its opacity", async () => {
        const source = await readFile(logo, "utf8");
        const svg = menuBarSvg(source);
        expect(svg).toContain('stroke="rgb(0,0,0)"');
        expect(svg).toContain('fill="rgba(0,0,0,0.15)"');
        expect(svg).not.toMatch(/rgba?\((?!0,0,0)/);
        // The mark spans 52 units, 16 of the image's 22 points, centred.
        expect(svg).toContain('viewBox="-3.75 -3.75 71.5 71.5"');
        const paths = (s: string) => s.match(/<path[^>]*>/g);
        expect(paths(svg)).toEqual(paths(source));
    });
});
