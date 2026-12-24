import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { absolute } from "../src/local";

describe("absolute", () => {
    test("keeps a normal path under the root", () => {
        expect(absolute("/sync", "a/b.jpg")).toBe(
            win32 === undefined
                ? "/sync/a/b.jpg"
                : require("node:path").join("/sync", "a", "b.jpg"),
        );
    });
    test("throws when the path escapes the root", () => {
        expect(() => absolute("/sync", "../evil.bat")).toThrow(/escapes/);
        expect(() => absolute("/sync", "a/../../evil")).toThrow(/escapes/);
    });
});
