import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node18",
    clean: true,
    banner: { js: "#!/usr/bin/env node" },
    outExtension: () => ({ js: ".mjs" }),
    // A private workspace package, so it ships inside the CLI's bundle.
    noExternal: ["@medialit/auth"],
});
