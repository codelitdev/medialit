/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { mediaPreview } from "../../api/src/media/preview";
import {
    delimiterFor,
    parseDelimited,
    previewOf,
    previewPage,
    readableText,
} from "../src/previews";
import { light } from "../src/tokens";

describe("previewOf", () => {
    test("agrees with the API's mediaPreview", () => {
        const types = [
            "",
            "text/plain",
            "application/octet-stream",
            "text/markdown",
            "text/csv",
            "application/vnd.ms-excel",
            "text/rtf",
            "application/json",
            "application/vnd.api+json",
            "image/png",
            "application/pdf",
            "TEXT/PLAIN; charset=utf-8",
        ];
        const names = [
            "notes.md",
            "data.csv",
            "data.tsv",
            "a.txt",
            "app.tsx",
            ".env",
            "Dockerfile",
            "photo.png",
            "doc.pdf",
            "README",
            "dir/sub/file.json",
        ];
        for (const type of types) {
            for (const name of names) {
                expect([type, name, previewOf(type, name)]).toEqual([
                    type,
                    name,
                    mediaPreview(type, name),
                ]);
            }
        }
    });
});

describe("text helpers", () => {
    test("parses quoted CSV fields", () => {
        expect(parseDelimited('a,"b,""c"""\r\n1,"x\ny"\n', ",")).toEqual([
            ["a", 'b,"c"'],
            ["1", "x\ny"],
        ]);
    });

    test("picks the delimiter", () => {
        expect(delimiterFor("a;b;c\n1;2;3", "x.csv", "text/csv")).toBe(";");
        expect(delimiterFor("a,b", "x.tsv", "")).toBe("\t");
    });

    test("indents JSON", () => {
        expect(readableText('{"a":1}', "x.json", "")).toBe('{\n  "a": 1\n}');
        expect(readableText("{bad", "x.json", "")).toBe("{bad");
    });
});

describe("previewPage", () => {
    test("shows HTML as text, never as markup", () => {
        const page = previewPage(
            "text",
            "<script>alert(1)</script>",
            "a.html",
            "text/html",
            light,
        );
        expect(page).toContain("&lt;script&gt;");
        expect(page).not.toContain("<script>alert");
    });

    test("renders Markdown without running its raw HTML or unsafe links", () => {
        const page = previewPage(
            "markdown",
            "# Hi\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [ok](https://medialit.cloud)",
            "a.md",
            "text/markdown",
            light,
        );
        expect(page).toContain("<h1");
        expect(page).not.toContain("<img src=x");
        expect(page).not.toContain('href="javascript');
        expect(page).toContain('href="https://medialit.cloud"');
    });

    test("tables CSV with a header row", () => {
        const page = previewPage("csv", "name,size\na,1", "a.csv", "", light);
        expect(page).toContain("<th>name</th>");
        expect(page).toContain("<td>a</td>");
    });
});
