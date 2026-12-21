import assert from "node:assert/strict";
import { test } from "node:test";
import { isTextPreview, mediaPreview } from "./preview";

test("markdown is recognised by MIME type or, when vague, by extension", () => {
    assert.equal(mediaPreview("text/markdown", "notes.txt"), "markdown");
    assert.equal(
        mediaPreview("text/x-markdown; charset=utf-8", "a"),
        "markdown",
    );
    assert.equal(mediaPreview("text/plain", "README.md"), "markdown");
    assert.equal(
        mediaPreview("application/octet-stream", "Guide.MARKDOWN"),
        "markdown",
    );
    assert.equal(mediaPreview("", "notes.md"), "markdown");
});

test("CSV and TSV open as tables", () => {
    assert.equal(mediaPreview("text/csv", "data"), "csv");
    assert.equal(mediaPreview("text/tab-separated-values", "a.tsv"), "csv");
    assert.equal(mediaPreview("text/plain", "export.CSV"), "csv");
    assert.equal(mediaPreview("application/vnd.ms-excel", "sales.csv"), "csv");
    assert.equal(mediaPreview("application/vnd.ms-excel", "sales.xls"), null);
});

test("plain text, data and source files open as text", () => {
    assert.equal(mediaPreview("text/plain", "notes.txt"), "text");
    assert.equal(mediaPreview("text/html", "page.html"), "text");
    assert.equal(mediaPreview("application/json", "a"), "text");
    assert.equal(mediaPreview("application/vnd.api+json", "a"), "text");
    assert.equal(mediaPreview("application/x-yaml", "a"), "text");
    assert.equal(mediaPreview("application/octet-stream", "main.go"), "text");
    assert.equal(mediaPreview("", "server.LOG"), "text");
    assert.equal(mediaPreview("", ".env"), "text");
    assert.equal(mediaPreview("", "Dockerfile"), "text");
});

test("other files get no native preview", () => {
    assert.equal(mediaPreview("image/png", "diagram.md"), null);
    assert.equal(mediaPreview("image/svg+xml", "logo.svg"), null);
    assert.equal(mediaPreview("application/pdf", "doc.pdf"), null);
    assert.equal(mediaPreview("text/rtf", "letter.rtf"), null);
    assert.equal(mediaPreview("application/zip", "src.zip"), null);
    assert.equal(mediaPreview("application/octet-stream", "blob.bin"), null);
    assert.equal(isTextPreview(null), false);
    assert.equal(isTextPreview("markdown"), true);
    assert.equal(isTextPreview("csv"), true);
    assert.equal(isTextPreview("text"), true);
});
