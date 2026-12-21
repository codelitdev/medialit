/**
 * Compiles the sync sidecar into one executable for this platform, named the
 * way Tauri's `externalBin` expects: medialit-sync-<target triple>[.exe].
 * Pass --target <rust triple> to build for another platform, or
 * --target universal-apple-darwin for one macOS executable that runs on
 * Apple silicon and Intel, as `tauri build --target universal-apple-darwin`
 * expects.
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
const UNIVERSAL = "universal-apple-darwin";
const MAC_TRIPLES = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

if (!triple || (triple !== UNIVERSAL && !BUN_TARGETS[triple])) {
    throw new Error(`No Bun target for ${triple ?? "this platform"}`);
}

const outfileFor = (target: string) =>
    `src-tauri/binaries/medialit-sync-${target}${target.includes("windows") ? ".exe" : ""}`;

async function compile(target: string): Promise<string> {
    const outfile = outfileFor(target);
    await $`bun build --compile --minify --target=${BUN_TARGETS[target]} sidecar/main.ts --outfile ${outfile}`;
    return outfile;
}

await $`bun --filter @medialit/uploader build`.quiet();
await mkdir("src-tauri/binaries", { recursive: true });
if (triple === UNIVERSAL) {
    // One executable per architecture, joined into one with lipo.
    const parts = [];
    for (const target of MAC_TRIPLES) parts.push(await compile(target));
    const outfile = outfileFor(UNIVERSAL);
    await $`lipo -create -output ${outfile} ${parts}`;
    console.log(`Built ${outfile}`);
} else {
    console.log(`Built ${await compile(triple)}`);
}
