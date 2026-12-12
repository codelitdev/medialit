import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCliArgs } from "../src/args";
import { describeActivity, stateDir, summarize } from "../src/sync";

test("sync takes --once, --dir and repeated --ignore", () => {
    const { values, positionals } = parseCliArgs([
        "sync",
        "./photos",
        "--once",
        "--dir",
        "/Desktop",
        "--ignore",
        "*.psd",
        "--ignore",
        "drafts/**",
    ]);
    assert.deepEqual(positionals, ["sync", "./photos"]);
    assert.equal(values.once, true);
    assert.equal(values.dir, "/Desktop");
    assert.deepEqual(values.ignore, ["*.psd", "drafts/**"]);
});

test("describes what a sync did, line by line and in sum", () => {
    assert.equal(
        describeActivity({ kind: "upload", path: "a/b.png" }),
        "uploaded: a/b.png",
    );
    assert.equal(
        describeActivity({
            kind: "move-local",
            path: "new.txt",
            from: "old.txt",
        }),
        "moved here: new.txt (was old.txt)",
    );
    assert.equal(
        summarize({ activity: [], issues: [], pending: false }),
        "Already in sync.",
    );
    assert.equal(
        summarize({ activity: [], issues: [], pending: true }),
        "Nothing to copy yet; some files are still being written.",
    );
    assert.equal(
        summarize({
            activity: [
                { kind: "upload", path: "a" },
                { kind: "upload", path: "b" },
                { kind: "download", path: "c" },
            ],
            issues: [],
            pending: false,
        }),
        "Done: 2 uploaded, 1 downloaded.",
    );
    const issue = { path: "a.txt", message: "refused", permanent: true };
    assert.equal(
        summarize({ activity: [], issues: [issue, issue], pending: false }),
        "2 files not synced; see above.",
    );
    assert.equal(
        summarize({
            activity: [{ kind: "upload", path: "b" }],
            issues: [issue],
            pending: false,
        }),
        "Done: 1 uploaded. 1 file not synced; see above.",
    );
});

test("keeps each folder pair's state apart, in the config folder", () => {
    process.env.MEDIALIT_CONFIG_DIR = "/tmp/medialit-config";
    try {
        const a = stateDir("https://api\napp:1\n/home/me/a\n/");
        const b = stateDir("https://api\napp:1\n/home/me/b\n/");
        assert.notEqual(a, b);
        assert.equal(a, stateDir("https://api\napp:1\n/home/me/a\n/"));
        assert.match(a, /medialit-config[\\/]sync[\\/][0-9a-f]{16}$/);
    } finally {
        delete process.env.MEDIALIT_CONFIG_DIR;
    }
});
