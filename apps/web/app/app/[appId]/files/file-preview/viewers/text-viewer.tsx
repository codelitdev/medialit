"use client";

import { useMemo } from "react";
import type { ViewerProps } from ".";
import { textFileState } from "./text-file-states";
import { useFileText } from "./use-file-text";

/* JSON is shown indented when it parses; anything else as it is. */
function readable(text: string, fileName: string, mimeType: string): string {
    const looksJson =
        /json/i.test(mimeType) || /\.(json|geojson)$/i.test(fileName);
    if (!looksJson) return text;
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

/* Plain text and source code, with line numbers. The text is never run:
   HTML, SVG and scripts show as their source. */
export default function TextViewer({ media, appId }: ViewerProps) {
    const file = useFileText(appId, media.mediaId);
    const text = file.status === "ready" ? file.text : "";
    const lines = useMemo(() => {
        const shown = readable(text, media.originalFileName, media.mimeType)
            .replace(/\r\n?/g, "\n")
            .replace(/\n$/, "");
        return shown.split("\n");
    }, [text, media.originalFileName, media.mimeType]);
    const gutter = useMemo(
        () => lines.map((_, index) => index + 1).join("\n"),
        [lines],
    );

    const state = textFileState(file);
    if (state) return state;

    return (
        <div
            className="absolute inset-0 overflow-auto overscroll-contain bg-card"
            tabIndex={0}
            aria-label={`Contents of ${media.originalFileName}`}
        >
            <div className="flex min-w-max pb-[calc(1rem+env(safe-area-inset-bottom))] font-mono text-[13px] leading-5">
                <pre
                    className="sticky left-0 m-0 select-none border-r border-border bg-muted px-3 py-4 text-right text-muted-foreground"
                    aria-hidden="true"
                >
                    {gutter}
                </pre>
                <pre className="m-0 px-4 py-4 text-foreground">
                    {lines.join("\n")}
                </pre>
            </div>
        </div>
    );
}
