import { describe, expect, test } from "bun:test";
import {
    conflictPath,
    createIgnore,
    normalizeFolder,
    pathProblem,
    toLocal,
    toRemote,
} from "../src/paths";

describe("paths", () => {
    test("maps local paths to MediaLit folders and back", () => {
        expect(toRemote("a.jpg")).toEqual({ group: "/", name: "a.jpg" });
        expect(toRemote("x/y/a.jpg", "/Sync")).toEqual({
            group: "/Sync/x/y",
            name: "a.jpg",
        });
        expect(toLocal("/Sync/x/y", "a.jpg", "/sync")).toBe("x/y/a.jpg");
        expect(toLocal(null, "a.jpg")).toBe("a.jpg");
        expect(toLocal("/Other", "a.jpg", "/Sync")).toBeNull();
        expect(toLocal("/Syncing", "a.jpg", "/Sync")).toBeNull();
    });

    test("normalizes folders like the server", () => {
        expect(normalizeFolder("a\\b//c/")).toBe("/a/b/c");
        expect(normalizeFolder("")).toBe("/");
    });

    test("compares names in NFC", () => {
        const nfd = "Café.jpg";
        expect(toRemote(nfd).name).toBe("Café.jpg");
    });

    test("rejects what MediaLit rejects", () => {
        expect(pathProblem("ok/name.jpg")).toBeNull();
        expect(pathProblem("a:b.jpg")).toMatch(/character/);
        expect(pathProblem("dir./a.jpg")).toMatch(/ends with/);
        expect(pathProblem("a.jpg ")).toMatch(/ends with/);
        expect(pathProblem("x".repeat(256))).toMatch(/longer than 255/);
        expect(pathProblem("..\\x.bat")).toMatch(/character/);
        expect(pathProblem("a\\b.jpg")).toMatch(/character/);
    });

    test("names conflict copies", () => {
        const when = new Date(2026, 11, 12, 15, 30);
        expect(conflictPath("a/doc.final.txt", "Sero's PC", when)).toBe(
            "a/doc.final (conflict, Sero's PC, 2026-12-12 1530).txt",
        );
        expect(conflictPath("README", "Mac/Book", when)).toBe(
            "README (conflict, Mac-Book, 2026-12-12 1530)",
        );
    });

    test("ignores temp files and user patterns", () => {
        const ignored = createIgnore(["*.psd", "build/**"]);
        expect(ignored("~$doc.docx")).toBe(true);
        expect(ignored("a/.DS_Store")).toBe(true);
        expect(ignored("a/b/.medialit-partial-12ab")).toBe(true);
        expect(ignored("x/art.PSD")).toBe(true);
        expect(ignored("build/out/a.js")).toBe(true);
        expect(ignored("src/build.js")).toBe(false);
        expect(ignored("photo.jpg")).toBe(false);
    });
});
