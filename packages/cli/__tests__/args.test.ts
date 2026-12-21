import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseCliArgs } from "../src/args";

// Media IDs are 40 characters and can start with "-".
const DASH_ID = "-P4vD2ycjsp8wmqBcUOCIoaZXNlpg3fZxo680aWx";
const OTHER_ID = "Ls0yf_AkaIQC7cmwTRvOwXqlqP3_lD0vPC3scyfH";

describe("IDs that start with a dash", () => {
    test("are a command's argument", () => {
        for (const command of ["get", "seal", "rm", "update"]) {
            const { positionals } = parseCliArgs([command, DASH_ID]);
            assert.deepEqual(positionals, [command, DASH_ID]);
        }
    });

    test("keep their order among other arguments and options", () => {
        const { values, positionals } = parseCliArgs([
            "rm",
            OTHER_ID,
            DASH_ID,
            "--json",
            OTHER_ID,
        ]);
        assert.deepEqual(positionals, ["rm", OTHER_ID, DASH_ID, OTHER_ID]);
        assert.equal(values.json, true);

        const update = parseCliArgs([
            "update",
            DASH_ID,
            "--group",
            "/photos",
            "--name",
            "beach.png",
        ]);
        assert.deepEqual(update.positionals, ["update", DASH_ID]);
        assert.equal(update.values.group, "/photos");
        assert.equal(update.values.name, "beach.png");
    });

    test("are the value of --replace", () => {
        const { values, positionals } = parseCliArgs([
            "upload",
            "new.png",
            "--replace",
            DASH_ID,
            "--json",
        ]);
        assert.equal(values.replace, DASH_ID);
        assert.equal(values.json, true);
        assert.deepEqual(positionals, ["upload", "new.png"]);
        assert.equal(
            parseCliArgs(["upload", "new.png", `--replace=${DASH_ID}`]).values
                .replace,
            DASH_ID,
        );
    });

    test("still work after --", () => {
        const { positionals } = parseCliArgs(["get", "--", DASH_ID]);
        assert.deepEqual(positionals, ["get", DASH_ID]);
    });
});

describe("other arguments", () => {
    test("parse as before", () => {
        const { values, positionals } = parseCliArgs([
            "upload",
            "a.png",
            "b.png",
            "--group",
            "/photos",
            "--public",
            "-h",
        ]);
        assert.deepEqual(positionals, ["upload", "a.png", "b.png"]);
        assert.equal(values.group, "/photos");
        assert.equal(values.public, true);
        assert.equal(values.help, true);
    });

    test("a mistyped option is still refused", () => {
        assert.throws(() => parseCliArgs(["ls", "--josn"]), /Unknown option/);
        assert.throws(() => parseCliArgs(["ls", "-x"]), /Unknown option/);
    });

    test("an option missing its value is still refused", () => {
        assert.throws(
            () => parseCliArgs(["upload", "a.png", "--replace", "--json"]),
            /ambiguous/,
        );
    });
});
