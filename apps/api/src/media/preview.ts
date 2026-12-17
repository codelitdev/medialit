import path from "path";

/* Files the dashboard can show in a native viewer instead of the generic
   preview. The web app picks a viewer by this name, so adding a viewer means
   adding a name here and a matching viewer there. Images, video, audio and
   PDF need none: the browser shows them from the file's URL. */
export const MEDIA_PREVIEWS = ["markdown", "csv", "text"] as const;
export type MediaPreview = (typeof MEDIA_PREVIEWS)[number];

/* Text viewers load the whole file, so they stop at this size. */
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

const MARKDOWN_MIME_TYPES = new Set(["text/markdown", "text/x-markdown"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd"]);

const CSV_MIME_TYPES = new Set([
    "text/csv",
    "application/csv",
    "text/tab-separated-values",
]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);

/* text/* files that are not meant to be read as plain text. */
const NON_TEXT_MIME_TYPES = new Set(["text/rtf"]);

/* Text formats sent under an application/ MIME type. */
const TEXT_APPLICATION_MIME_TYPES = new Set([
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

/* Plain text, data and source files, recognised by name when the MIME type
   is vague. */
const TEXT_EXTENSIONS = new Set([
    ".txt",
    ".text",
    ".log",
    ".json",
    ".jsonl",
    ".ndjson",
    ".geojson",
    ".xml",
    ".yaml",
    ".yml",
    ".toml",
    ".ini",
    ".cfg",
    ".conf",
    ".env",
    ".properties",
    ".srt",
    ".vtt",
    ".svg",
    ".html",
    ".htm",
    ".css",
    ".scss",
    ".less",
    ".js",
    ".mjs",
    ".cjs",
    ".jsx",
    ".ts",
    ".mts",
    ".cts",
    ".tsx",
    ".vue",
    ".svelte",
    ".py",
    ".rb",
    ".php",
    ".java",
    ".kt",
    ".kts",
    ".scala",
    ".go",
    ".rs",
    ".c",
    ".h",
    ".cc",
    ".cpp",
    ".hpp",
    ".cs",
    ".swift",
    ".m",
    ".dart",
    ".lua",
    ".pl",
    ".r",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".bat",
    ".sql",
    ".graphql",
    ".gql",
    ".proto",
    ".tf",
    ".dockerfile",
    ".gitignore",
    ".diff",
    ".patch",
    ".tex",
    ".rst",
    ".adoc",
    ".org",
]);

/* Browsers often upload text files as text/plain or octet-stream, and
   Windows sends CSV as application/vnd.ms-excel, so the file name decides
   when the MIME type is that vague. */
const VAGUE_MIME_TYPES = new Set([
    "",
    "text/plain",
    "application/octet-stream",
]);

export function mediaPreview(
    mimeType: string,
    fileName: string,
): MediaPreview | null {
    const type = mimeType.toLowerCase().split(";")[0].trim();
    const name = path.basename(fileName).toLowerCase();
    // A dot file such as ".env" has no extension to path.extname().
    const extension = path.extname(name) || (name.startsWith(".") ? name : "");
    const vague = VAGUE_MIME_TYPES.has(type);

    if (MARKDOWN_MIME_TYPES.has(type)) return "markdown";
    if (vague && MARKDOWN_EXTENSIONS.has(extension)) return "markdown";

    if (CSV_MIME_TYPES.has(type)) return "csv";
    if (
        (vague || type === "application/vnd.ms-excel") &&
        CSV_EXTENSIONS.has(extension)
    ) {
        return "csv";
    }

    if (type.startsWith("text/") && !NON_TEXT_MIME_TYPES.has(type)) {
        return "text";
    }
    if (
        TEXT_APPLICATION_MIME_TYPES.has(type) ||
        /^application\/[\w.+-]+\+(json|xml)$/.test(type)
    ) {
        return "text";
    }
    if (vague && (TEXT_EXTENSIONS.has(extension) || name === "dockerfile")) {
        return "text";
    }
    return null;
}

/* Every current preview reads the file as text. */
export function isTextPreview(preview: MediaPreview | null): boolean {
    return preview !== null;
}
