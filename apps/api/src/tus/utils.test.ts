import assert from "node:assert/strict";
import test from "node:test";
import { toHeaderJson } from "./utils";

test("a media record with any file name fits in a response header", () => {
    for (const originalFileName of [
        "plain.pdf",
        "é.pdf",
        "Priya’s photo.png",
        "Screenshot 2026-12-24 at 5.30.12\u202FPM.png",
        "योग.png",
        "party 🎉.png",
        'quoted "name".txt',
    ]) {
        const media = { mediaId: "m1", originalFileName };
        const headers = new Headers({ media: toHeaderJson(media) });
        assert.deepEqual(JSON.parse(headers.get("media")!), media);
    }
});
