/** Bundles the settings window and the tray panel into dist/, which Tauri serves. */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

await rm("dist", { recursive: true, force: true });
await mkdir("dist/fonts", { recursive: true });
const result = await Bun.build({
    entrypoints: ["ui/main.ts", "ui/panel.ts"],
    outdir: "dist",
    target: "browser",
    minify: true,
});
if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
}
for (const file of ["index.html", "panel.html", "style.css", "panel.css"]) {
    await cp(`ui/${file}`, `dist/${file}`);
}

// CodeLit's design system: its tokens and component classes, as the package
// ships them. Its fonts.css loads Google Fonts, which the app's content
// security policy blocks and which needs a network, so the fonts are bundled
// from Fontsource instead (fonts.css below).
const system = dirname(require.resolve("@codelitdev/design-system/styles.css"));
const sheets = [
    "tokens/colors.css",
    "tokens/products.css",
    "tokens/typography.css",
    "tokens/layout.css",
    "components.css",
];
const css = await Promise.all(
    sheets.map((sheet) => readFile(join(system, sheet), "utf8")),
);
await writeFile("dist/codelit.css", css.join("\n"));

const fonts: [string, string][] = [
    [
        "@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2",
        "hanken-grotesk.woff2",
    ],
    [
        "@fontsource/spline-sans-mono/files/spline-sans-mono-latin-400-normal.woff2",
        "spline-sans-mono-400.woff2",
    ],
    [
        "@fontsource/spline-sans-mono/files/spline-sans-mono-latin-500-normal.woff2",
        "spline-sans-mono-500.woff2",
    ],
];
for (const [from, to] of fonts) {
    await cp(require.resolve(from), `dist/fonts/${to}`);
}
await cp("ui/fonts.css", "dist/fonts.css");

// The official logo, as the design system ships it.
await cp(
    require.resolve("@codelitdev/design-system/assets/logo-medialit.svg"),
    "dist/logo-medialit.svg",
);
console.log("Built dist/");
