import type { UploadItem } from "./uploads";

/** For example `1.4 GB` or `820 KB`. */
export function formatBytes(bytes: number): string {
    if (bytes < 1000) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = -1;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit++;
    }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** The line under an upload's name. */
export function statusLine(item: UploadItem): string {
    switch (item.state) {
        case "queued":
            return `Waiting · ${formatBytes(item.size)}`;
        case "uploading": {
            const percent = item.size
                ? Math.floor((item.bytesUploaded / item.size) * 100)
                : 0;
            return `Uploading ${percent}% · ${formatBytes(item.bytesUploaded)} of ${formatBytes(item.size)}`;
        }
        case "sealing":
            return "Finishing";
        case "done":
            return `Uploaded · ${formatBytes(item.size)}`;
        case "failed":
            return item.error || "The upload stopped";
    }
}

/** 0 to 1. */
export function progressOf(item: UploadItem): number {
    if (item.state === "done" || item.state === "sealing") return 1;
    return item.size ? Math.min(1, item.bytesUploaded / item.size) : 0;
}

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "other";

/** How a file is shown and previewed, from its MIME type. */
export function fileKind(mimeType: string): FileKind {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("video/")) return "video";
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType === "application/pdf") return "pdf";
    if (mimeType.startsWith("text/") || mimeType === "application/json") {
        return "text";
    }
    return "other";
}

/** For example `13 Dec 2026`, in the phone's language. */
export function formatDate(iso: string, locale?: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        year: "numeric",
    });
}

/** `1 file` or `12 files`. */
export function fileCount(n: number): string {
    return `${n} ${n === 1 ? "file" : "files"}`;
}
