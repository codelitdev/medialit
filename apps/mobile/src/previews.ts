/**
 * Text previews, as the web app shows them: Markdown rendered, CSV and TSV
 * as a table, and plain text, data and source code with line numbers.
 *
 * `previewOf` follows the API's `mediaPreview()` (apps/api/src/media/preview.ts)
 * rule for rule; a test checks the two agree. The public REST API doesn't send
 * a file's preview yet, so the app works it out here.
 */
import { marked, Renderer } from "marked";
import type { Colors } from "./theme";

export type TextPreview = "markdown" | "csv" | "text";

/** Text previews load the whole file, so they stop at this size. */
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

const MARKDOWN_TYPES = new Set(["text/markdown", "text/x-markdown"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd"]);
const CSV_TYPES = new Set([
    "text/csv",
    "application/csv",
    "text/tab-separated-values",
]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);
const NON_TEXT_TYPES = new Set(["text/rtf"]);
const TEXT_APPLICATION_TYPES = new Set([
    "application/json",
    "application/ld+json",
    "application/manifest+json",
    "application/geo+json",
    "application/xml",
    "application/javascript",
    "application/ecmascript",
    "application/typescript",
    "application/x-javascript",
    "application/x-typescript",
    "application/yaml",
    "application/x-yaml",
    "application/toml",
    "application/x-toml",
    "application/sql",
    "application/graphql",
    "application/x-sh",
    "application/x-httpd-php",
    "application/x-ndjson",
    "application/x-subrip",
]);
const TEXT_EXTENSIONS = new Set(
    (
        ".txt .text .log .json .jsonl .ndjson .geojson .xml .yaml .yml .toml " +
        ".ini .cfg .conf .env .properties .srt .vtt .svg .html .htm .css " +
        ".scss .less .js .mjs .cjs .jsx .ts .mts .cts .tsx .vue .svelte .py " +
        ".rb .php .java .kt .kts .scala .go .rs .c .h .cc .cpp .hpp .cs " +
        ".swift .m .dart .lua .pl .r .sh .bash .zsh .fish .ps1 .bat .sql " +
        ".graphql .gql .proto .tf .dockerfile .gitignore .diff .patch .tex " +
        ".rst .adoc .org"
    ).split(" "),
);
const VAGUE_TYPES = new Set(["", "text/plain", "application/octet-stream"]);

export function previewOf(
    mimeType: string,
    fileName: string,
): TextPreview | null {
    const type = mimeType.toLowerCase().split(";")[0].trim();
    const name = (fileName.split(/[\\/]/).pop() ?? "").toLowerCase();
    const dot = name.lastIndexOf(".");
    // Like path.extname: ".env" has no extension, but is matched by name.
    const extension =
        dot > 0 ? name.slice(dot) : name.startsWith(".") ? name : "";
    const vague = VAGUE_TYPES.has(type);

    if (MARKDOWN_TYPES.has(type)) return "markdown";
    if (vague && MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
    if (CSV_TYPES.has(type)) return "csv";
    if (
        (vague || type === "application/vnd.ms-excel") &&
        CSV_EXTENSIONS.has(extension)
    ) {
        return "csv";
    }
    if (type.startsWith("text/") && !NON_TEXT_TYPES.has(type)) return "text";
    if (
        TEXT_APPLICATION_TYPES.has(type) ||
        /^application\/[\w.+-]+\+(json|xml)$/.test(type)
    ) {
        return "text";
    }
    if (vague && (TEXT_EXTENSIONS.has(extension) || name === "dockerfile")) {
        return "text";
    }
    return null;
}

/** RFC 4180: quoted fields may hold the delimiter, `""` and line breaks. */
export function parseDelimited(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            } else if (char === '"') {
                quoted = false;
            } else {
                field += char;
            }
        } else if (char === '"' && field === "") {
            quoted = true;
        } else if (char === delimiter) {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else {
            field += char;
        }
    }
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}

/** TSV by name or type; otherwise the first line picks `,`, `;` or tab. */
export function delimiterFor(
    text: string,
    fileName: string,
    mimeType: string,
): string {
    if (/\.tsv$/i.test(fileName) || /tab-separated/i.test(mimeType)) {
        return "\t";
    }
    const end = text.indexOf("\n");
    const firstLine = end === -1 ? text : text.slice(0, end);
    const count = (char: string) => firstLine.split(char).length - 1;
    return [",", ";", "\t"].reduce((best, char) =>
        count(char) > count(best) ? char : best,
    );
}

/** JSON indented when it parses; any other text as it is. */
export function readableText(
    text: string,
    fileName: string,
    mimeType: string,
): string {
    if (!/json/i.test(mimeType) && !/\.(json|geojson)$/i.test(fileName)) {
        return text;
    }
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Rows past this are left out, so a large file still opens quickly. */
export const MAX_ROWS = 1000;

/* Raw HTML in Markdown shows as text and is never run, as on the web app;
   links only keep safe schemes. */
const renderer = new Renderer();
renderer.html = ({ text }) => escapeHtml(text);
const SAFE_LINK = /^(https?:|mailto:|#)/i;
const link = renderer.link.bind(renderer);
renderer.link = (token) =>
    SAFE_LINK.test(token.href)
        ? link(token)
        : escapeHtml(token.text || token.href);
const image = renderer.image.bind(renderer);
renderer.image = (token) =>
    /^https?:/i.test(token.href) ? image(token) : escapeHtml(token.text);

function body(
    preview: TextPreview,
    text: string,
    fileName: string,
    mimeType: string,
): string {
    if (preview === "markdown") {
        return `<article class="md">${marked.parse(text, {
            async: false,
            gfm: true,
            renderer,
        })}</article>`;
    }
    if (preview === "csv") {
        const rows = parseDelimited(
            text,
            delimiterFor(text, fileName, mimeType),
        );
        const [head = [], ...rest] = rows;
        const shown = rest.slice(0, MAX_ROWS);
        const cells = (row: string[], tag: "th" | "td") =>
            row.map((cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`).join("");
        const note =
            rest.length > MAX_ROWS
                ? `<p class="note">Showing the first ${MAX_ROWS.toLocaleString("en")} of ${rest.length.toLocaleString("en")} rows.</p>`
                : "";
        return `${note}<table><thead><tr>${cells(head, "th")}</tr></thead><tbody>${shown
            .map((row) => `<tr>${cells(row, "td")}</tr>`)
            .join("")}</tbody></table>`;
    }
    const lines = readableText(text, fileName, mimeType)
        .replace(/\r\n?/g, "\n")
        .replace(/\n$/, "")
        .split("\n");
    const gutter = lines.map((_, index) => index + 1).join("\n");
    return `<div class="code"><pre class="gutter" aria-hidden="true">${gutter}</pre><pre class="lines">${escapeHtml(lines.join("\n"))}</pre></div>`;
}

/** A page for the preview's web view, in the app's colours. It runs no
 * script: the web view has JavaScript off. */
export function previewPage(
    preview: TextPreview,
    text: string,
    fileName: string,
    mimeType: string,
    colors: Colors,
): string {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'">
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; background: ${colors.card}; color: ${colors.foreground};
  font: 15px/1.6 system-ui, -apple-system, Roboto, sans-serif;
  overflow-wrap: anywhere; -webkit-text-size-adjust: 100%; }
a { color: ${colors.primary}; }
.md { max-width: 72ch; margin: 0 auto; padding: 20px 20px 40px; }
.md img { max-width: 100%; height: auto; }
.md pre, .md code { font-family: ui-monospace, Menlo, monospace; font-size: 13px;
  background: ${colors.muted}; border-radius: 6px; }
.md code { padding: 1px 4px; }
.md pre { padding: 12px; overflow-x: auto; }
.md pre code { padding: 0; background: none; }
.md blockquote { margin: 0; padding-left: 14px; border-left: 3px solid ${colors.border};
  color: ${colors.mutedForeground}; }
.md table { display: block; overflow-x: auto; }
table { border-collapse: collapse; font-size: 13px; }
th, td { border: 1px solid ${colors.border}; padding: 6px 10px; text-align: left;
  vertical-align: top; white-space: pre-wrap; overflow-wrap: normal; }
thead th { position: sticky; top: 0; background: ${colors.muted}; font-weight: 600; }
.note { margin: 0; padding: 10px 12px; font-size: 13px; color: ${colors.mutedForeground}; }
.code { display: flex; min-width: max-content; font: 13px/20px ui-monospace, Menlo, monospace; }
.code pre { margin: 0; padding: 16px 0; }
.gutter { position: sticky; left: 0; padding: 16px 12px !important; text-align: right;
  user-select: none; color: ${colors.mutedForeground}; background: ${colors.muted};
  border-right: 1px solid ${colors.border}; }
.lines { padding: 16px !important; overflow-wrap: normal; }
</style></head><body>${body(preview, text, fileName, mimeType)}</body></html>`;
}
