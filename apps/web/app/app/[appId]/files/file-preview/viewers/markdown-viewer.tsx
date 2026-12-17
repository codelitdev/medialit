"use client";

import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewerProps } from ".";
import { useFileText } from "./use-file-text";
import { textFileState } from "./text-file-states";

/* Raw HTML in the file is shown as text, never run, and react-markdown drops
   unsafe link schemes. Links leave the dashboard in a new tab. */
const components: Components = {
    a: ({ node: _node, ...props }) => (
        <a {...props} target="_blank" rel="noopener noreferrer" />
    ),
    img: ({ node: _node, alt, ...props }) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img {...props} alt={alt ?? ""} loading="lazy" />
    ),
    table: ({ node: _node, ...props }) => (
        <div className="overflow-x-auto">
            <table {...props} />
        </div>
    ),
};

export default function MarkdownViewer({ media, appId }: ViewerProps) {
    const file = useFileText(appId, media.mediaId);

    const state = textFileState(file);
    if (state || file.status !== "ready") return state;

    return (
        <div
            className="absolute inset-0 overflow-y-auto overscroll-contain bg-card"
            tabIndex={0}
            aria-label={`Contents of ${media.originalFileName}`}
        >
            <article className="prose prose-sm mx-auto max-w-[72ch] break-words px-5 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-6 sm:prose-base sm:px-10 sm:pt-10">
                <Markdown remarkPlugins={[remarkGfm]} components={components}>
                    {file.text}
                </Markdown>
            </article>
        </div>
    );
}
