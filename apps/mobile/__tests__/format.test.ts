/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
    fileCount,
    fileKind,
    formatBytes,
    progressOf,
    statusLine,
} from "../src/format";
import type { UploadItem } from "../src/uploads";

const item = (patch: Partial<UploadItem>): UploadItem => ({
    id: "a",
    name: "VID.mov",
    folder: "/photos",
    uri: "file:///a.mov",
    size: 2_000_000_000,
    mimeType: "video/quicktime",
    addedAt: 0,
    state: "queued",
    bytesUploaded: 0,
    ...patch,
});

describe("formatBytes", () => {
    test("uses decimal units, as phones show file sizes", () => {
        expect(formatBytes(512)).toBe("512 B");
        expect(formatBytes(820_000)).toBe("820 KB");
        expect(formatBytes(1_400_000_000)).toBe("1.4 GB");
        expect(formatBytes(12_300_000)).toBe("12.3 MB");
    });
});

describe("statusLine", () => {
    test("describes each state", () => {
        expect(statusLine(item({}))).toBe("Waiting · 2.0 GB");
        expect(
            statusLine(
                item({ state: "uploading", bytesUploaded: 500_000_000 }),
            ),
        ).toBe("Uploading 25% · 500 MB of 2.0 GB");
        expect(statusLine(item({ state: "sealing" }))).toBe("Finishing");
        expect(statusLine(item({ state: "done" }))).toBe("Uploaded · 2.0 GB");
        expect(statusLine(item({ state: "failed", error: "Offline" }))).toBe(
            "Offline",
        );
    });
});

describe("progressOf", () => {
    test("is the share uploaded, and full once the bytes are in", () => {
        expect(
            progressOf(
                item({ state: "uploading", bytesUploaded: 1_000_000_000 }),
            ),
        ).toBe(0.5);
        expect(progressOf(item({ state: "sealing" }))).toBe(1);
        expect(progressOf(item({ size: 0 }))).toBe(0);
    });
});

describe("fileKind", () => {
    test("tells how to show a file from its type", () => {
        expect(fileKind("image/heic")).toBe("image");
        expect(fileKind("video/quicktime")).toBe("video");
        expect(fileKind("audio/mpeg")).toBe("audio");
        expect(fileKind("application/pdf")).toBe("pdf");
        expect(fileKind("text/csv")).toBe("text");
        expect(fileKind("application/zip")).toBe("other");
    });
});

describe("fileCount", () => {
    test("counts in words", () => {
        expect(fileCount(1)).toBe("1 file");
        expect(fileCount(12)).toBe("12 files");
    });
});
