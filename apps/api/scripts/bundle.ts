/**
 * Bundles the API for its Docker image, so the image needs no node_modules:
 *
 *   bun apps/api/scripts/bundle.ts <output directory>
 *
 * Each entry point keeps its path. `apps/api/src/worker.ts` becomes
 * `worker.js`, with `worker.ts` linking to it, so the commands in Compose
 * files, Kubernetes manifests and the docs work with the bundle and with the
 * source alike. Add new commands that people run in the image to `entries`.
 */
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dir, "../../..");
const outdir = process.argv[2] && path.resolve(process.argv[2]);
if (!outdir) {
    console.error("Usage: bun apps/api/scripts/bundle.ts <output directory>");
    process.exit(1);
}

const entries = [
    "src/index.ts",
    "src/worker.ts",
    "src/db/migrate.ts",
    "src/billing/adopt.ts",
    "scripts/check-storage.ts",
    "scripts/jobs.ts",
    "scripts/transcribe-model.ts",
].map((entry) => path.join("apps/api", entry));

const result = await Bun.build({
    entrypoints: entries.map((entry) => path.join(root, entry)),
    root,
    outdir,
    target: "bun",
    splitting: true,
    // Not minified further: logs and error reports show function and class
    // names, and Bun prints the line an uncaught error comes from.
    minify: { syntax: true },
    // Without this, Bun writes the build machine's NODE_ENV ("development")
    // into the bundle, and the one set where the image runs is ignored.
    define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
    sourcemap: "linked",
    // Serves its own files from disk, so it stays a package.
    external: ["swagger-ui-dist"],
});
for (const log of result.logs) console.warn(log);

// Stack traces need the source maps' positions, not the source code in them.
// Bun refuses a map without `sourcesContent`, so it is emptied, not removed.
// The sources' paths are made to work from where the bundle will run, a copy
// of the repository's layout, so traces show paths in the repository.
for (const file of await readdir(outdir, { recursive: true })) {
    if (!file.endsWith(".map")) continue;
    const mapPath = path.join(outdir, file);
    const map = JSON.parse(await readFile(mapPath, "utf8"));
    const mapDir = path.dirname(file);
    map.sources = map.sources.map((source: string) =>
        path.relative(
            path.join(root, mapDir),
            // Bun writes them relative to `outdir`, wherever the map is.
            path.resolve(outdir, source),
        ),
    );
    map.sourcesContent = map.sources.map(() => "");
    await writeFile(mapPath, JSON.stringify(map));
}

for (const entry of entries) {
    const js = entry.replace(/\.ts$/, ".js");
    await symlink(path.basename(js), path.join(outdir, entry));
}
