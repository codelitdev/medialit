import type { SyncPreview } from "@medialit/sync-core";
import type { DesktopState } from "../sidecar/protocol";

/** Where deleted files go on this computer, by `navigator.userAgent`. */
export function computerTrash(userAgent: string): string {
    return /Mac/.test(userAgent) ? "the Trash" : "the recycle bin";
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`;

/** The first line sums up; the rest list what else will happen. */
export function previewSummary(preview: SyncPreview): string[] {
    const lines: string[] = [];
    const changes =
        preview.uploads +
        preview.downloads +
        preview.conflicts +
        preview.moves +
        preview.remoteDeletes +
        preview.localDeletes;
    const waiting = preview.waiting
        ? `${plural(preview.waiting, "file is", "files are")} still being written and will sync once finished.`
        : null;
    if (!changes) {
        return waiting
            ? ["Nothing to copy yet.", waiting]
            : ["This folder and MediaLit already match. Nothing to copy."];
    }
    lines.push(
        `${plural(preview.uploads, "file")} to upload (${formatBytes(preview.bytesUp)}), ${plural(preview.downloads, "file")} to download (${formatBytes(preview.bytesDown)}).`,
    );
    if (preview.conflicts) {
        lines.push(
            `${plural(preview.conflicts, "file")} differ on both sides: both copies are kept, yours with "(conflict, …)" in its name.`,
        );
    }
    if (preview.moves) lines.push(`${plural(preview.moves, "file")} to move.`);
    if (preview.remoteDeletes) {
        lines.push(
            `${plural(preview.remoteDeletes, "file")} to move to MediaLit's trash.`,
        );
    }
    if (preview.localDeletes) {
        lines.push(
            `${plural(preview.localDeletes, "file")} to move to this computer's trash.`,
        );
    }
    if (waiting) lines.push(waiting);
    return lines;
}

export function describeStatus(state: DesktopState): {
    text: string;
    tone: "ok" | "warn" | "muted";
} {
    if (state.busy) return { text: state.busy, tone: "muted" };
    const status = state.status;
    switch (status.state) {
        case "idle":
            return {
                text: status.lastSyncedAt
                    ? `Up to date · checked ${new Date(status.lastSyncedAt).toLocaleTimeString()}`
                    : "Up to date",
                tone: "ok",
            };
        case "syncing":
            return {
                text: status.bytesTotal
                    ? `Syncing ${status.done} of ${status.total} · ${formatBytes(status.bytesDone)} of ${formatBytes(status.bytesTotal)}`
                    : `Syncing ${status.done} of ${status.total}`,
                tone: "muted",
            };
        case "paused":
            return { text: "Paused", tone: "warn" };
        case "offline":
            return {
                text: `Offline · retrying at ${new Date(status.retryAt).toLocaleTimeString()}`,
                tone: "warn",
            };
        case "error":
            return { text: status.message, tone: "warn" };
        case "signed-out":
            return { text: "Not signed in", tone: "muted" };
        case "setup":
            return { text: "Choose what to sync", tone: "muted" };
        default:
            return { text: "Not syncing", tone: "muted" };
    }
}
