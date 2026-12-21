import { describe, expect, test } from "bun:test";
import { activityRow, fileKind, timeAgo } from "../ui/panel-format";

describe("tray panel text", () => {
    test("picks an icon by file type", () => {
        expect(fileKind("IMG_001.HEIC")).toBe("image");
        expect(fileKind("clip.mov")).toBe("video");
        expect(fileKind("talk.m4a")).toBe("audio");
        expect(fileKind("invoice.pdf")).toBe("pdf");
        expect(fileKind("notes.md")).toBe("text");
        expect(fileKind("archive.zip")).toBe("file");
    });

    test("names the folder a file went to", () => {
        expect(
            activityRow({ kind: "upload", path: "Trips/sea.png" }, "/"),
        ).toEqual({
            name: "sea.png",
            verb: "Uploaded to",
            folder: "Trips",
            folderPath: "Trips",
            kind: "image",
            present: true,
        });
        // At the top: the synced MediaLit folder, or MediaLit for all of it.
        expect(
            activityRow({ kind: "download", path: "a.txt" }, "/Desktop/")
                .folder,
        ).toBe("Desktop");
        expect(
            activityRow({ kind: "download", path: "a.txt" }, "/").folder,
        ).toBe("MediaLit");
    });

    test("deleted files are not offered to open", () => {
        const row = activityRow(
            { kind: "trash-local", path: "x/old.pdf" },
            "/",
        );
        expect(row.present).toBe(false);
        expect(row.verb).toBe("Deleted from");
    });

    test("says how long ago, briefly", () => {
        const now = new Date("2027-01-10T12:00:00Z");
        const ago = (s: number) => new Date(now.getTime() - s * 1000);
        expect(timeAgo(ago(3), now)).toBe("Just now");
        expect(timeAgo(ago(1), now)).toBe("Just now");
        expect(timeAgo(ago(30), now)).toBe("30 seconds ago");
        expect(timeAgo(ago(60), now)).toBe("1 minute ago");
        expect(timeAgo(ago(7200), now)).toBe("2 hours ago");
        expect(timeAgo(ago(30 * 3600), now)).toBe("Yesterday");
        // A clock a little ahead never shows a time in the future.
        expect(timeAgo(ago(-5), now)).toBe("Just now");
    });
});
