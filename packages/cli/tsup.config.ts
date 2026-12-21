import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node18",
    clean: true,
    banner: { js: "#!/usr/bin/env node" },
    outExtension: () => ({ js: ".mjs" }),
    // Private workspace packages, so they ship inside the CLI's bundle.
    noExternal: ["@medialit/auth", "@medialit/sync-core"],
});
