import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import type { runLimited } from "@medialit/images";
import {
    DEFAULT_MODEL_CACHE_DIR,
    DEFAULT_MODEL_REPO,
    DEFAULT_MODEL_REVISION,
    ensureModel,
    modelDirFor,
    modelSourceFromEnv,
    type ModelSource,
} from "./model.js";

const REVISION = "d90ca5fe260221311c53c58e660288d3deb8d356";

function source(cacheDir: string): ModelSource {
    return {
        repo: "Systran/faster-whisper-tiny",
        revision: REVISION,
        cacheDir,
        python: "/py",
        downloadScript: "/download.py",
    };
}

/** Stands in for download_model.py: writes model.bin into the directory it
 * is given, or fails. */
function fakeDownload(calls: string[][], fail = false): typeof runLimited {
    return async (command, args) => {
        calls.push([command, ...args]);
        const target = args[args.length - 1];
        mkdirSync(target, { recursive: true });
        writeFileSync(path.join(target, "model.bin"), "weights");
        if (fail) throw new Error("download failed");
        return { stdout: "" };
    };
}

describe("transcription model", () => {
    test("the source comes from the environment, pinned to a commit", () => {
        assert.deepEqual(modelSourceFromEnv({}), {
            repo: DEFAULT_MODEL_REPO,
            revision: DEFAULT_MODEL_REVISION,
            cacheDir: DEFAULT_MODEL_CACHE_DIR,
            python: "/opt/transcribe/venv/bin/python",
            downloadScript: "/opt/transcribe/download_model.py",
        });
        // A model provided some other way turns the download off.
        assert.equal(modelSourceFromEnv({ TRANSCRIBE_MODEL_DIR: "/m" }), null);
        assert.throws(
            () => modelSourceFromEnv({ TRANSCRIBE_MODEL_REVISION: "main" }),
            /40-character commit/,
        );
        assert.throws(
            () => modelSourceFromEnv({ TRANSCRIBE_MODEL_REPO: "../../etc" }),
            /owner\/name/,
        );
    });

    test("downloads once, then finds the model in the cache", async () => {
        const cache = mkdtempSync(path.join(tmpdir(), "model-cache-"));
        const calls: string[][] = [];
        const first = await ensureModel(source(cache), fakeDownload(calls));
        assert.equal(first.downloaded, true);
        assert.equal(first.dir, modelDirFor(source(cache)));
        assert.ok(existsSync(path.join(first.dir, "model.bin")));
        assert.deepEqual(calls[0].slice(0, 5), [
            "/py",
            "-I",
            "/download.py",
            "Systran/faster-whisper-tiny",
            REVISION,
        ]);
        // Downloaded next to the model, then renamed into place.
        assert.ok(calls[0][5].startsWith(`${first.dir}.partial-`));

        const second = await ensureModel(source(cache), fakeDownload(calls));
        assert.deepEqual(second, { dir: first.dir, downloaded: false });
        assert.equal(calls.length, 1);
        assert.deepEqual(readdirSync(cache), [path.basename(first.dir)]);
    });

    test("a failed download leaves nothing that looks like the model", async () => {
        const cache = mkdtempSync(path.join(tmpdir(), "model-cache-"));
        await assert.rejects(
            ensureModel(source(cache), fakeDownload([], true)),
            /download failed/,
        );
        assert.deepEqual(readdirSync(cache), []);
    });

    test("an unfinished download is replaced; old abandoned ones are removed", async () => {
        const cache = mkdtempSync(path.join(tmpdir(), "model-cache-"));
        const dir = modelDirFor(source(cache));
        // A model directory without its marker, from an interrupted run.
        mkdirSync(dir);
        writeFileSync(path.join(dir, "model.bin"), "half");
        const old = `${dir}.partial-old`;
        const recent = `${dir}.partial-recent`;
        mkdirSync(old);
        mkdirSync(recent);
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        utimesSync(old, twoHoursAgo, twoHoursAgo);

        const result = await ensureModel(source(cache), fakeDownload([]));
        assert.equal(result.downloaded, true);
        assert.deepEqual(readdirSync(cache).sort(), [
            path.basename(dir),
            path.basename(recent),
        ]);
    });
});
