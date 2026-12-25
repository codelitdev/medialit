import assert from "node:assert/strict";
import { test } from "node:test";
import { contentDisposition } from "./content-disposition";

test("files a browser would run as a page are downloads", () => {
    for (const type of [
        "text/html",
        "TEXT/HTML; charset=utf-8",
        " text/html ",
        "application/xhtml+xml",
        "image/svg+xml",
        "text/xml",
        "application/xml",
        "application/rss+xml",
        "text/xsl",
        "multipart/x-mixed-replace; boundary=x",
        "unknown/unknown",
        "application/unknown",
        "*/*",
        "text/html,text/plain",
        "html",
        "",
    ]) {
        assert.equal(contentDisposition(type), "attachment", type);
    }
});

test("other files open as before", () => {
    for (const type of [
        "image/png",
        "image/webp",
        "video/mp4",
        "audio/mpeg",
        "application/pdf",
        "text/plain; charset=utf-8",
        "text/vtt",
        "application/json",
        "application/vnd.apple.mpegurl",
        "application/octet-stream",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        undefined,
    ]) {
        assert.equal(contentDisposition(type), undefined, type);
    }
});
