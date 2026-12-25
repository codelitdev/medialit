import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";

const script = path.resolve(__dirname, "../scripts/bundle.ts");
let outdir: string;
let code = "";

before(async () => {
    outdir = await mkdtemp(path.join(tmpdir(), "medialit-bundle-"));
    // As in the Docker build, where NODE_ENV is not set.
    const env = { ...process.env };
    delete env.NODE_ENV;
    await promisify(execFile)("bun", [script, outdir], { env });
    for (const file of await readdir(outdir, { recursive: true })) {
        if (file.endsWith(".js") && !file.includes("node_modules")) {
            code += await readFile(path.join(outdir, file), "utf8");
        }
    }
});

after(() => rm(outdir, { recursive: true, force: true }));

test("the image's bundle reads NODE_ENV when it runs", () => {
    const start = code.indexOf("async function sendSignInCode(");
    assert.notEqual(start, -1);
    const body = code.slice(start, code.indexOf("\n}\n", start));
    assert.match(
        body,
        /if \(process\.env\.NODE_ENV !== "production"\)\s*\{?\s*\S+\.info\(\{ otp \}/,
    );
});
