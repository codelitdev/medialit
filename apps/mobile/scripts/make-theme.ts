/// <reference types="bun" />
/**
 * Writes `src/tokens.ts` from the CodeLit design system's CSS tokens, with
 * MediaLit's product accent, for light and dark:
 *
 *   bun scripts/make-theme.ts
 *
 * React Native reads neither CSS variables nor OKLCH, so the colours are
 * converted to sRGB here. Run it again after updating
 * `@codelitdev/design-system`.
 */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { oklchToRgb } from "../../desktop/scripts/make-icon";

const require = createRequire(import.meta.url);
const tokensDir = join(
    dirname(require.resolve("@codelitdev/design-system/package.json")),
    "src",
    "tokens",
);
const PRODUCT = "medialit";

/** Every `--name: value;` inside the first block whose selector matches. */
function block(css: string, selector: RegExp): Record<string, string> {
    const match = css.match(
        new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`, "m"),
    );
    if (!match) throw new Error(`No block for ${selector}`);
    const vars: Record<string, string> = {};
    for (const [, name, value] of match[1]
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .matchAll(/--([\w-]+):\s*([^;]+);/g)) {
        vars[name] = value.trim();
    }
    return vars;
}

/** `oklch(l c h / a)` to `#rrggbb` or `rgba(...)`. */
function toColor(value: string): string {
    const m = value.match(
        /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/,
    );
    if (!m) throw new Error(`Not an OKLCH colour: ${value}`);
    const [r, g, b] = oklchToRgb(Number(m[1]), Number(m[2]), Number(m[3]));
    if (m[4] !== undefined) return `rgba(${r}, ${g}, ${b}, ${Number(m[4])})`;
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

const camel = (name: string) =>
    name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

/** Resolves `var(--x)` against the palette and converts each colour. */
function palette(vars: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    const resolve = (value: string): string => {
        const ref = value.match(/^var\(--([\w-]+)\)$/);
        return ref ? resolve(vars[ref[1]]) : value;
    };
    for (const [name, value] of Object.entries(vars)) {
        const resolved = resolve(value);
        if (resolved.startsWith("oklch(")) out[camel(name)] = toColor(resolved);
    }
    return out;
}

const colorsCss = await readFile(join(tokensDir, "colors.css"), "utf8");
const productsCss = await readFile(join(tokensDir, "products.css"), "utf8");
const layoutCss = await readFile(join(tokensDir, "layout.css"), "utf8");
const typographyCss = await readFile(join(tokensDir, "typography.css"), "utf8");

const rootColors = block(colorsCss, /:root/);
const light = palette({
    ...rootColors,
    ...block(productsCss, new RegExp(`\\[data-product="${PRODUCT}"\\]`)),
});
const dark = palette({
    ...rootColors,
    ...block(colorsCss, /^\.dark/),
    ...block(
        productsCss,
        new RegExp(`\\.dark\\[data-product="${PRODUCT}"\\][^{]*`),
    ),
});
for (const key of Object.keys(light)) {
    if (key.startsWith("accent") || key.startsWith("brand")) {
        delete light[key];
        delete dark[key];
    }
}

const layout = block(layoutCss, /:root/);
const px = (value: string) => {
    const m = value.match(/^([\d.]+)(px|rem)/);
    if (!m) throw new Error(`Not a length: ${value}`);
    return Number(m[1]) * (m[2] === "rem" ? 16 : 1);
};
const space = Object.fromEntries(
    Object.entries(layout)
        .filter(([name]) => name.startsWith("space-"))
        .map(([name, value]) => [name.slice(6), px(value)]),
);
const radius = {
    control: px(layout.radius),
    small: px(layout["radius-sm"]),
    card: px(layout["radius-lg"]),
    full: px(layout["radius-full"]),
};

// `--text-h1: 700 1.75rem / 1.2 var(--font-sans);` plus the tracking noted
// beside it, as React Native text styles.
const typography = block(typographyCss, /:root/);
const tracking: Record<string, number> = {
    display: -0.02,
    h1: -0.02,
    h2: -0.015,
    eyebrow: 0.08,
};
const text: Record<
    string,
    {
        fontWeight: string;
        fontSize: number;
        lineHeight: number;
        letterSpacing?: number;
        mono?: true;
    }
> = {};
for (const [name, value] of Object.entries(typography)) {
    if (!name.startsWith("text-")) continue;
    const m = value.match(
        /^(\d+)\s+([\d.]+)rem\s*\/\s*([\d.]+)\s+var\(--font-(\w+)\)/,
    );
    if (!m) continue;
    const key = camel(name.slice(5));
    const fontSize = Number(m[2]) * 16;
    text[key] = {
        fontWeight: m[1],
        fontSize,
        lineHeight: Math.round(fontSize * Number(m[3])),
        ...(tracking[key] !== undefined
            ? { letterSpacing: +(fontSize * tracking[key]).toFixed(2) }
            : {}),
        ...(m[4] === "mono" ? { mono: true as const } : {}),
    };
}

const fonts = {
    sans: typography["font-sans"].split(",")[0].replace(/"/g, "").trim(),
    mono: typography["font-mono"].split(",")[0].replace(/"/g, "").trim(),
};

const json = (value: unknown) => JSON.stringify(value, null, 4);
const out = `// Generated by scripts/make-theme.ts from @codelitdev/design-system's
// tokens, with the ${PRODUCT} product accent. Do not edit by hand.

export const light = ${json(light)} as const;

export const dark = ${json(dark)} satisfies Record<keyof typeof light, string>;

export const space = ${json(space)} as const;

export const radius = ${json(radius)} as const;

export const fonts = ${json(fonts)} as const;

export const text = ${json(text)} as const;
`;
await writeFile(join(import.meta.dir, "..", "src", "tokens.ts"), out);
console.log("Wrote src/tokens.ts");
