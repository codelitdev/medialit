import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    checkReplaceFlags,
    mediaUpdate,
    upload,
    uploadTarget,
} from "../src/commands";

describe("--path and --dir on upload", () => {
    test("--path splits into a group and a file name", () => {
        assert.deepEqual(
            uploadTarget("beach.jpg", { path: "/trips/2026/sea.jpg" }),
            {
                group: "/trips/2026",
                fileName: "sea.jpg",
                uniquePath: true,
            },
        );
        assert.deepEqual(
            uploadTarget("beach.jpg", { path: "trips\\sea.jpg" }),
            {
                group: "trips",
                fileName: "sea.jpg",
                uniquePath: true,
            },
        );
        assert.deepEqual(uploadTarget("beach.jpg", { path: "sea.jpg" }), {
            group: "/",
            fileName: "sea.jpg",
            uniquePath: true,
        });
        assert.deepEqual(uploadTarget("beach.jpg", { path: "/sea.jpg" }), {
            group: "/",
            fileName: "sea.jpg",
            uniquePath: true,
        });
        assert.throws(
            () => uploadTarget("beach.jpg", { path: "trips/" }),
            /must end with a file name/,
        );
    });

    test("--dir keeps the file's name in that folder", () => {
        assert.deepEqual(uploadTarget("beach.jpg", { dir: "/trips/2026" }), {
            group: "/trips/2026",
            fileName: "beach.jpg",
            uniquePath: true,
        });
    });

    test("without either, uploads as before", () => {
        assert.deepEqual(uploadTarget("beach.jpg", { group: "avatars" }), {
            group: "avatars",
            fileName: "beach.jpg",
            uniquePath: false,
        });
    });

    test("refuses --path with several files, with --dir, or with --group", async () => {
        await assert.rejects(
            upload(["a.jpg", "b.jpg"], { path: "x.jpg" }),
            /--path names one file/,
        );
        await assert.rejects(
            upload(["a.jpg"], { path: "x.jpg", dir: "y" }),
            /--path or --dir, not both/,
        );
        await assert.rejects(
            upload(["a.jpg"], { dir: "y", group: "z" }),
            /Leave out --group/,
        );
    });
});

describe("upload --replace", () => {
    test("replaces one file and refuses flags that set its place", () => {
        checkReplaceFlags(["a.jpg"], { replace: "m1" });
        assert.throws(
            () => checkReplaceFlags(["a.jpg", "b.jpg"], { replace: "m1" }),
            /one file/,
        );
        assert.throws(
            () => checkReplaceFlags(["a.jpg"], { replace: " " }),
            /takes the ID/,
        );
        for (const flags of [
            { path: "/a/b.jpg" },
            { dir: "/a" },
            { group: "g" },
            { caption: "c" },
            { public: true },
        ]) {
            assert.throws(
                () => checkReplaceFlags(["a.jpg"], { replace: "m1", ...flags }),
                /doesn't apply with --replace/,
            );
        }
    });
});

describe("update", () => {
    test("--path sets the folder and name", () => {
        assert.deepEqual(mediaUpdate({ path: "/trips/sea.jpg" }), {
            group: "/trips",
            name: "sea.jpg",
        });
        assert.deepEqual(mediaUpdate({ dir: "/trips", name: "b.jpg" }), {
            group: "/trips",
            name: "b.jpg",
        });
        assert.deepEqual(mediaUpdate({ caption: "" }), { caption: null });
    });

    test("needs one change and one place", () => {
        assert.throws(() => mediaUpdate({}), /Pass --path/);
        assert.throws(
            () => mediaUpdate({ path: "/a/b.jpg", dir: "/c" }),
            /Pass one of/,
        );
        assert.throws(
            () => mediaUpdate({ path: "/a/b.jpg", name: "c.jpg" }),
            /Leave out --name/,
        );
    });
});
