import { describe, test } from "node:test";
import assert from "node:assert";
import {
    InvalidPathError,
    MAX_PATH_LENGTH,
    isFolderGroup,
    isUniquePathFlag,
    joinPath,
    normalizeFolder,
    normalizeFolderFilter,
    uniqueLocation,
} from "./media-path";

describe("unique paths", () => {
    test("tidies the group into a folder, keeping case", () => {
        assert.strictEqual(normalizeFolder("Photos/2026/"), "/Photos/2026");
        assert.strictEqual(normalizeFolder("\\a\\\\b"), "/a/b");
        assert.strictEqual(normalizeFolder("//a//b//"), "/a/b");
        assert.strictEqual(normalizeFolder(undefined), "/");
        assert.strictEqual(normalizeFolder(""), "/");
        assert.strictEqual(normalizeFolder("/"), "/");
    });

    test("joins a folder and a file name", () => {
        assert.strictEqual(joinPath("/", "a.jpg"), "/a.jpg");
        assert.strictEqual(joinPath("/a/b", "c.jpg"), "/a/b/c.jpg");
        assert.deepStrictEqual(uniqueLocation("a/b", "Beach.jpg"), {
            folder: "/a/b",
            fileName: "Beach.jpg",
            path: "/a/b/Beach.jpg",
        });
    });

    test("normalizes Unicode so macOS and Windows names match", () => {
        const decomposed = "café";
        assert.strictEqual(
            uniqueLocation(decomposed, `${decomposed}.jpg`).path,
            "/café/café.jpg",
        );
    });

    test("refuses folders and names that can't be written everywhere", () => {
        const bad: Array<[string | undefined, string]> = [
            ["a/../b", "x.jpg"],
            ["a/./b", "x.jpg"],
            ["a/b ", "x.jpg"],
            ["a/b.", "x.jpg"],
            ["a:b", "x.jpg"],
            ["a", "x?.jpg"],
            ["a", "x.jpg."],
            ["a", "x.jpg "],
            ["a", "sub/x.jpg"],
            ["a", "sub\\x.jpg"],
            ["a", ""],
            ["a", ".."],
            ["a", "tab\there.jpg"],
            ["a", "x".repeat(256)],
            ["x".repeat(256), "a.jpg"],
            [
                Array.from({ length: 10 }, () => "x".repeat(110)).join("/"),
                "a.jpg",
            ],
        ];
        for (const [group, name] of bad) {
            assert.throws(
                () => uniqueLocation(group, name),
                InvalidPathError,
                `${group} + ${name}`,
            );
        }
    });

    test("allows a path at the length limit", () => {
        const name = "x".repeat(200);
        const folder = Array.from({ length: 4 }, () => "y".repeat(200)).join(
            "/",
        );
        const path = uniqueLocation(folder, name).path;
        assert.ok(path.length <= MAX_PATH_LENGTH);
    });

    test("tidies a folder filter without checking it", () => {
        assert.strictEqual(normalizeFolderFilter("photos/"), "/photos");
        assert.strictEqual(normalizeFolderFilter(""), "/");
        assert.strictEqual(normalizeFolderFilter("a b /c"), "/a b /c");
    });

    test("reads the uniquePath flag from form fields and tus metadata", () => {
        assert.strictEqual(isUniquePathFlag("true"), true);
        assert.strictEqual(isUniquePathFlag("1"), true);
        assert.strictEqual(isUniquePathFlag(true), true);
        assert.strictEqual(isUniquePathFlag("false"), false);
        assert.strictEqual(isUniquePathFlag(undefined), false);
        assert.strictEqual(isUniquePathFlag(""), false);
    });

    test("a group starting with a slash is a folder; others are labels", () => {
        for (const group of ["/", "/photos", "/Photos/2026/", "\\photos"]) {
            assert.strictEqual(isFolderGroup(group), true, group);
        }
        for (const group of [
            "avatars",
            "acme.courselit.app",
            "ticket-attachments:team-1",
            "",
            " /photos",
            undefined,
            null,
        ]) {
            assert.strictEqual(isFolderGroup(group), false, String(group));
        }
    });
});
