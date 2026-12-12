"use client";

import type { ReactNode } from "react";
import type { useFileText } from "./use-file-text";
import { ViewerLoading, ViewerMessage } from "./viewer-states";

/* The loading, too-large, error and empty states every text viewer shows
   before it has text to render. Null once the text is ready to show. */
export function textFileState(
    file: ReturnType<typeof useFileText>,
): ReactNode | null {
    if (file.status === "loading") return <ViewerLoading />;
    if (file.status === "tooLarge") {
        return (
            <ViewerMessage
                title="Too large to preview"
                description="Files over 2 MB can’t be shown here. Copy the link to open it instead."
            />
        );
    }
    if (file.status === "error") {
        return (
            <ViewerMessage
                title="Couldn’t load this file"
                onRetry={file.retry}
            />
        );
    }
    if (!file.text.trim()) {
        return <ViewerMessage title="This file is empty" />;
    }
    return null;
}
