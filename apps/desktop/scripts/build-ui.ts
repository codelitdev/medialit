/** Bundles the settings window into dist/, which Tauri serves. */
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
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
await cp("ui/index.html", "dist/index.html");
await cp("ui/style.css", "dist/style.css");
await cp("ui/panel.html", "dist/panel.html");
await cp("ui/panel.css", "dist/panel.css");
// The official logo, as the design system ships it.
await cp(
    createRequire(import.meta.url).resolve(
        "@codelitdev/design-system/assets/logo-medialit.svg",
    ),
    "dist/logo-medialit.svg",
);
console.log("Built dist/");
