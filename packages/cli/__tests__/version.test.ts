import { test } from "node:test";
import assert from "node:assert/strict";
import { versionFlag } from "../src/commands";
import { parseCliArgs } from "../src/args";

test("--if-version takes a whole number from 1", () => {
    assert.equal(versionFlag({}), undefined);
    assert.equal(versionFlag({ ifVersion: "3" }), 3);
    for (const bad of ["0", "-1", "1.5", "abc", "", "1234567890"]) {
        assert.throws(() => versionFlag({ ifVersion: bad }), /--if-version/);
    }
});

test("--if-version parses next to a dash ID", () => {
    const { values, positionals } = parseCliArgs([
        "rm",
        "-P4vAbCdEfGhIjKlMnOpQr",
        "--if-version",
        "2",
    ]);
    assert.equal(values["if-version"], "2");
    assert.deepEqual(positionals, ["rm", "-P4vAbCdEfGhIjKlMnOpQr"]);
});
