/** Text for the tray panel's list of recent files. */
import type { Activity } from "@medialit/sync-core";

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "file";

const KINDS: [FileKind, RegExp][] = [
    ["image", /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?|svg)$/i],
    ["video", /\.(mp4|mov|m4v|webm|mkv|avi)$/i],
    ["audio", /\.(mp3|m4a|wav|flac|ogg|aac)$/i],
    ["pdf", /\.pdf$/i],
    ["text", /\.(txt|md|csv|json|docx?|rtf|odt)$/i],
];

export function fileKind(name: string): FileKind {
    return KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? "file";
}

export interface ActivityRow {
    /** The file's name. */
    name: string;
    /** What happened, ending where the folder name goes: "Uploaded to". */
    verb: string;
    /** The folder it happened in, as the user knows it. */
    folder: string;
    /** The folder's path inside the sync folder, "" for the top. */
    folderPath: string;
    kind: FileKind;
    /** Whether the file is still in the sync folder to show. */
    present: boolean;
}

const VERBS: Record<Activity["kind"], string> = {
    upload: "Uploaded to",
    replace: "Updated in",
    download: "Downloaded to",
    "move-remote": "Moved to",
    "move-local": "Moved to",
    "trash-remote": "Deleted from",
    "trash-local": "Deleted from",
    conflict: "Kept both copies in",
};

/**
 * One row of the list. `remoteFolder` is the MediaLit folder being synced
 * ("/" for the whole app), which names the top of the sync folder.
 */
export function activityRow(item: Activity, remoteFolder: string): ActivityRow {
    const parts = item.path.split("/");
    const name = parts.pop() ?? item.path;
    const folderPath = parts.join("/");
    const top = remoteFolder.replace(/\/+$/, "").split("/").pop() || "MediaLit";
    return {
        name,
        verb: VERBS[item.kind] ?? "Synced in",
        folder: parts.at(-1) ?? top,
        folderPath,
        kind: fileKind(name),
        present: item.kind !== "trash-remote" && item.kind !== "trash-local",
    };
}

/** "Just now", "5 minutes ago", "Yesterday", or the date. */
export function timeAgo(at: string | Date, now = new Date()): string {
    const seconds = Math.max(
        0,
        Math.round((now.getTime() - new Date(at).getTime()) / 1000),
    );
    const plural = (n: number, unit: string) =>
        `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    if (seconds < 10) return "Just now";
    if (seconds < 60) return plural(seconds, "second");
    if (seconds < 3600) return plural(Math.floor(seconds / 60), "minute");
    if (seconds < 86400) return plural(Math.floor(seconds / 3600), "hour");
    if (seconds < 2 * 86400) return "Yesterday";
    return new Date(at).toLocaleDateString();
}
