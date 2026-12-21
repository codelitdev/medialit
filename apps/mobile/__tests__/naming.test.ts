/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
    cleanName,
    extensionOf,
    folderTitle,
    mimeTypeOf,
    numberedName,
    parentFolder,
    pickerName,
} from "../src/naming";

const at = new Date(2026, 11, 13, 14, 22, 33);

describe("cleanName", () => {
    test("keeps a name the API accepts", () => {
        expect(cleanName("IMG_1234.HEIC", "image/heic", at)).toBe(
            "IMG_1234.HEIC",
        );
        expect(cleanName("Résumé 2026.pdf", null, at)).toBe("Résumé 2026.pdf");
    });

    test("replaces characters a name can't hold", () => {
        expect(cleanName('a/b\\c:d*e?"f<g>h|.txt', null, at)).toBe(
            "a-b-c-d-e--f-g-h-.txt",
        );
        expect(cleanName("notes. ", null, at)).toBe("notes");
    });

    test("names a file that has no name from what it is and when", () => {
        expect(cleanName(null, "image/jpeg", at)).toBe(
            "Photo 2026-12-13 14.22.33.jpg",
        );
        expect(cleanName("", "video/quicktime", at)).toBe(
            "Video 2026-12-13 14.22.33.mov",
        );
        expect(cleanName(undefined, undefined, at)).toBe(
            "File 2026-12-13 14.22.33",
        );
    });

    test("adds the extension of its type when the name has none", () => {
        expect(cleanName("scan", "application/pdf", at)).toBe("scan.pdf");
    });

    test("shortens a long name and keeps its extension", () => {
        const name = cleanName(`${"x".repeat(300)}.jpg`, null, at);
        expect(name.length).toBe(255);
        expect(name.endsWith(".jpg")).toBe(true);
    });
});

describe("numberedName", () => {
    test("numbers a taken name before its extension", () => {
        expect(numberedName("IMG_1234.jpg", 2)).toBe("IMG_1234 (2).jpg");
        expect(numberedName("README", 3)).toBe("README (3)");
    });

    test("replaces an earlier number instead of adding another", () => {
        expect(numberedName("IMG_1234 (2).jpg", 3)).toBe("IMG_1234 (3).jpg");
    });
});

describe("extensionOf and mimeTypeOf", () => {
    test("reads the extension, lowercase", () => {
        expect(extensionOf("clip.MOV")).toBe("mov");
        expect(extensionOf("no-extension")).toBe("");
    });

    test("prefers the picker's type, then the extension's", () => {
        expect(mimeTypeOf("a.mov", "video/quicktime")).toBe("video/quicktime");
        expect(mimeTypeOf("a.mov", null)).toBe("video/quicktime");
        expect(mimeTypeOf("a.jpeg", "application/octet-stream")).toBe(
            "image/jpeg",
        );
        expect(mimeTypeOf("a.xyz", null)).toBe("application/octet-stream");
    });
});

describe("folders", () => {
    test("goes up a folder", () => {
        expect(parentFolder("/photos/2026")).toBe("/photos");
        expect(parentFolder("/photos")).toBe("/");
        expect(parentFolder("/")).toBe("/");
    });

    test("titles a folder by its own name", () => {
        expect(folderTitle("/photos/2026")).toBe("2026");
        expect(folderTitle("/")).toBe("All files");
    });
});

describe("pickerName", () => {
    test("drops the media-store number Android's photo picker gives", () => {
        expect(pickerName("1000000020.mp4", true)).toBeNull();
        expect(
            cleanName(pickerName("1000000020.mp4", true), "video/mp4", at),
        ).toBe("Video 2026-12-13 14.22.33.mp4");
    });

    test("keeps real names, and numbered names on other platforms", () => {
        expect(pickerName("IMG_20261213_142233.jpg", true)).toBe(
            "IMG_20261213_142233.jpg",
        );
        expect(pickerName("20241231.jpg", false)).toBe("20241231.jpg");
        expect(pickerName(undefined, true)).toBeUndefined();
    });
});
