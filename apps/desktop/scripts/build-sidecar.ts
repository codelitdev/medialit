/**
 * Compiles the sync sidecar into one executable for this platform, named the
 * way Tauri's `externalBin` expects: medialit-sync-<target triple>[.exe].
 * Pass --target <rust triple> to build for another platform.
 */
import { $ } from "bun";
import { mkdir } from "node:fs/promises";

const BUN_TARGETS: Record<string, string> = {
    "x86_64-pc-windows-msvc": "bun-windows-x64",
    "aarch64-pc-windows-msvc": "bun-windows-arm64",
    "x86_64-apple-darwin": "bun-darwin-x64",
    "aarch64-apple-darwin": "bun-darwin-arm64",
    "x86_64-unknown-linux-gnu": "bun-linux-x64",
    "aarch64-unknown-linux-gnu": "bun-linux-arm64",
};

const flag = process.argv.indexOf("--target");
const triple =
    flag !== -1
        ? process.argv[flag + 1]
        : (await $`rustc -vV`.text()).match(/^host: (.+)$/m)?.[1]?.trim();
if (!triple || !BUN_TARGETS[triple]) {
    throw new Error(`No Bun target for ${triple ?? "this platform"}`);
}

await $`bun --filter @medialit/uploader build`.quiet();
await mkdir("src-tauri/binaries", { recursive: true });
const ext = triple.includes("windows") ? ".exe" : "";
const outfile = `src-tauri/binaries/medialit-sync-${triple}${ext}`;
await $`bun build --compile --minify --target=${BUN_TARGETS[triple]} sidecar/main.ts --outfile ${outfile}`;
console.log(`Built ${outfile}`);
