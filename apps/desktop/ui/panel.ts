/**
 * The tray panel: a small window that opens beside the tray icon (Windows)
 * or under the menu bar icon (macOS), with the sync status, the files synced
 * most recently and quick actions. The shell hides it when it loses focus.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
    CircleAlert,
    File,
    FileAudio,
    FileImage,
    FileText,
    FileVideo,
    Folder,
    FolderSync,
    Globe,
    type IconNode,
    Pause,
    Play,
    Settings,
} from "lucide";
import type { DesktopState } from "../sidecar/protocol";
import { followSystemTheme, icon, setBadge, statusBadge } from "./dom";
import { activityRow, type FileKind, timeAgo } from "./panel-format";

followSystemTheme();

const ICONS: Record<FileKind, IconNode> = {
    image: FileImage,
    video: FileVideo,
    audio: FileAudio,
    pdf: FileText,
    text: FileText,
    file: File,
};

const list = document.getElementById("list")!;
const actions = document.getElementById("actions")!;
const statusLine = document.getElementById("status")!;
const account = document.getElementById("account")!;
const settingsButton = document.getElementById("settings")!;
let state: DesktopState | null = null;

/** Runs a shell command, then hides the panel, as clicking away would. */
async function act(command: string, args?: Record<string, unknown>) {
    await invoke(command, args).catch((error) => console.error(error));
    await invoke("hide_panel");
}

/** A path inside the sync folder, in this computer's form. */
function localPath(relative: string): string {
    const root = state!.settings.localFolder!;
    const separator = root.includes("\\") ? "\\" : "/";
    if (!relative) return root;
    return (
        root.replace(/[\\/]+$/, "") +
        separator +
        relative.split("/").join(separator)
    );
}

function button(
    label: string,
    node: IconNode,
    onClick: () => void,
    disabled = false,
): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "panel-action";
    b.disabled = disabled;
    b.append(icon(node, 18), label);
    b.addEventListener("click", onClick);
    return b;
}

function renderList(): void {
    const s = state!;
    if (!s.account || !s.settings.localFolder || !s.settings.firstSyncDone) {
        const setup = document.createElement("div");
        setup.className = "panel-empty";
        const glyph = document.createElement("span");
        glyph.className = "panel-empty__icon";
        glyph.append(icon(FolderSync, 22));
        const text = document.createElement("p");
        text.textContent = s.account
            ? "Choose a folder to keep in sync with MediaLit."
            : "Sign in to keep a folder on this computer in sync with MediaLit.";
        const go = document.createElement("button");
        go.type = "button";
        go.className = "cl-btn cl-btn--md cl-btn--primary";
        go.textContent = s.account ? "Choose a folder" : "Sign in";
        go.addEventListener("click", () => act("show_settings_window"));
        setup.append(glyph, text, go);
        list.replaceChildren(setup);
        return;
    }

    const rows: HTMLElement[] = [];
    if (s.issues.length) {
        const issue = document.createElement("button");
        issue.type = "button";
        issue.className = "panel-issue";
        issue.append(
            icon(CircleAlert, 16),
            `${s.issues.length} ${s.issues.length === 1 ? "file" : "files"} could not be synced`,
        );
        issue.addEventListener("click", () => act("show_settings_window"));
        rows.push(issue);
    }
    for (const item of s.activity.slice(0, 30)) {
        const row = activityRow(item, s.settings.remoteFolder);
        const entry = document.createElement("div");
        entry.className = "panel-item";

        const name = document.createElement(row.present ? "button" : "span");
        name.className = "panel-name row__name";
        name.textContent = row.name;
        name.title = row.present ? "Show in folder" : row.name;
        if (row.present) {
            name.addEventListener("click", () =>
                act("reveal_file", { path: localPath(item.path) }),
            );
        }

        const folder = document.createElement("button");
        folder.className = "panel-folder";
        folder.textContent = row.folder;
        folder.title = "Open folder";
        folder.addEventListener("click", () =>
            act("open_folder", { path: localPath(row.folderPath) }),
        );

        const detail = document.createElement("span");
        detail.className = "row__detail";
        detail.append(`${row.verb} `, folder, ` · ${timeAgo(item.at)}`);

        const text = document.createElement("div");
        text.className = "row__text";
        text.append(name, detail);

        const glyph = document.createElement("span");
        glyph.className = `row__icon kind-${row.kind}`;
        glyph.append(icon(ICONS[row.kind], 18));

        entry.append(glyph, text);
        rows.push(entry);
    }
    if (!s.activity.length) {
        const empty = document.createElement("div");
        empty.className = "panel-empty";
        const glyph = document.createElement("span");
        glyph.className = "panel-empty__icon";
        glyph.append(icon(FolderSync, 22));
        const text = document.createElement("p");
        text.textContent =
            "Files you add, change or delete will show up here as they sync.";
        empty.append(glyph, text);
        rows.push(empty);
    }
    list.replaceChildren(...rows);
}

function render(): void {
    if (!state) return;
    const { text, tone } = statusBadge(state);
    setBadge(statusLine, text, tone);
    account.textContent = state.account
        ? (state.account.email ??
          `Signed in to ${new URL(state.account.endpoint).host}`)
        : "";
    renderList();

    const ready = Boolean(
        state.account &&
            state.settings.localFolder &&
            state.settings.firstSyncDone,
    );
    const paused = state.settings.paused;
    const dashboard = state.account?.dashboardUrl;
    actions.replaceChildren(
        button(
            "Open folder",
            Folder,
            () => act("open_folder", { path: localPath("") }),
            !ready,
        ),
        button(
            "View online",
            Globe,
            () => act("open_url", { url: dashboard }),
            !dashboard,
        ),
        button(
            paused ? "Resume" : "Pause",
            paused ? Play : Pause,
            () =>
                act("sidecar_send", {
                    message: { cmd: paused ? "resume" : "pause" },
                }),
            !ready,
        ),
        button("Settings", Settings, () => act("show_settings_window")),
    );
}

settingsButton.append(icon(Settings, 18));
settingsButton.addEventListener("click", () => act("show_settings_window"));
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") void invoke("hide_panel");
});

await listen<DesktopState>("sidecar-state", (event) => {
    state = event.payload;
    render();
});
// Refresh "5 minutes ago" each time the panel opens, and while it is open.
await listen("panel-shown", render);
setInterval(render, 30_000);
const initial = await invoke<DesktopState | null>("sidecar_state");
if (initial && "account" in initial) {
    state = initial;
    render();
}
