"use client";

import { useMemo } from "react";
import type { ViewerProps } from ".";
import { textFileState } from "./text-file-states";
import { useFileText } from "./use-file-text";

/* Rows past this are left out so a large file stays quick to open. */
const MAX_ROWS = 1000;

/* RFC 4180 parsing: quoted fields may hold the delimiter, quotes ("") and
   line breaks. */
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

/* TSV by name or MIME type; otherwise the first line decides between
   commas, semicolons (common in European exports) and tabs. */
function delimiterFor(text: string, fileName: string, mimeType: string) {
    if (/\.tsv$/i.test(fileName) || /tab-separated/i.test(mimeType)) {
        return "\t";
    }
    const firstLine = text.slice(0, text.indexOf("\n") >>> 0);
    const count = (char: string) => firstLine.split(char).length - 1;
    return [",", ";", "\t"].reduce((best, char) =>
        count(char) > count(best) ? char : best,
    );
}

export default function CsvViewer({ media, appId }: ViewerProps) {
    const file = useFileText(appId, media.mediaId);
    const text = file.status === "ready" ? file.text : "";
    const { header, body, total } = useMemo(() => {
        const rows = parseDelimited(
            text.replace(/^\uFEFF/, ""),
            delimiterFor(text, media.originalFileName, media.mimeType),
        );
        return {
            header: rows[0] ?? [],
            body: rows.slice(1, MAX_ROWS + 1),
            total: Math.max(rows.length - 1, 0),
        };
    }, [text, media.originalFileName, media.mimeType]);
    const columns = Math.max(header.length, ...body.map((row) => row.length));

    const state = textFileState(file);
    if (state) return state;

    return (
        <div
            className="absolute inset-0 overflow-auto overscroll-contain bg-card"
            tabIndex={0}
            aria-label={`Contents of ${media.originalFileName}`}
        >
            <table className="min-w-full border-separate border-spacing-0 text-left text-[13px]">
                <thead>
                    <tr>
                        <th className="sticky left-0 top-0 z-20 border-b border-r border-border bg-muted px-3 py-2" />
                        {Array.from({ length: columns }, (_, index) => (
                            <th
                                key={index}
                                scope="col"
                                className="sticky top-0 z-10 whitespace-nowrap border-b border-r border-border bg-muted px-3 py-2 font-semibold"
                            >
                                {header[index] ?? ""}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {body.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                            <th
                                scope="row"
                                className="sticky left-0 border-b border-r border-border bg-muted px-3 py-1.5 text-right font-mono font-normal text-muted-foreground"
                            >
                                {rowIndex + 1}
                            </th>
                            {Array.from({ length: columns }, (_, index) => (
                                <td
                                    key={index}
                                    className="max-w-[40ch] truncate border-b border-r border-border px-3 py-1.5"
                                    title={row[index]}
                                >
                                    {row[index] ?? ""}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
            {total > MAX_ROWS ? (
                <p className="m-0 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] text-sm text-muted-foreground">
                    Showing the first {MAX_ROWS.toLocaleString()} of{" "}
                    {total.toLocaleString()} rows. Copy the link to see them
                    all.
                </p>
            ) : null}
        </div>
    );
}
