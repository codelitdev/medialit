/**
 * The settings window. It renders the sidecar's latest state and sends it
 * commands through the shell; it keeps no state of its own beyond what the
 * user is typing.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open } from "@tauri-apps/plugin-dialog";
import type { Command, DesktopState } from "../sidecar/protocol";
import { describeStatus, previewSummary } from "./format";

const app = document.getElementById("app")!;
const statusLine = document.getElementById("status")!;
let state: DesktopState | null = null;
/** What the user has typed but not saved, kept across re-renders. */
const drafts: Record<string, string> = {};
let startAtLogin = false;
type UpdateInfo = { version: string; ready: string | null; upToDate?: boolean };
let update: UpdateInfo | null = null;
let updateNote = "";
let checking = false;

function send(command: Command): Promise<void> {
    return invoke("sidecar_send", { message: command });
}

/** A small element builder; text is always set as text, never as HTML. */
function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<Record<string, unknown>> = {},
    ...children: (Node | string | null | false | undefined)[]
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith("on") && typeof value === "function") {
            node.addEventListener(
                key.slice(2).toLowerCase(),
                value as EventListener,
            );
        } else if (key === "text") {
            node.textContent = String(value);
        } else if (key in node && key !== "list") {
            (node as unknown as Record<string, unknown>)[key] = value;
        } else {
            node.setAttribute(key, value === true ? "" : String(value));
        }
    }
    for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child);
    }
    return node;
}

function draft(key: string, fallback: string): string {
    return drafts[key] ?? fallback;
}

function field(
    key: string,
    label: string,
    value: string,
    hint?: string,
    type = "text",
): HTMLLabelElement {
    return el(
        "label",
        {},
        label,
        el("input", {
            type,
            value: draft(key, value),
            onInput: (event: Event) => {
                drafts[key] = (event.target as HTMLInputElement).value;
            },
        }),
        hint ? el("p", { class: "hint", text: hint }) : null,
    );
}

function render(): void {
    if (!state) return;
    const { text, tone } = describeStatus(state);
    statusLine.textContent = text;
    statusLine.dataset.tone = tone;

    const busy = Boolean(state.busy);
    const sections: HTMLElement[] = [];

    if (state.error) {
        sections.push(
            el("p", { class: "error", role: "alert", text: state.error }),
        );
    }

    if (!state.account) {
        sections.push(signInSection(busy));
    } else if (!state.settings.localFolder || !state.settings.firstSyncDone) {
        sections.push(accountSection());
        sections.push(folderSection(busy));
        if (state.settings.localFolder) sections.push(firstSyncSection(busy));
    } else {
        sections.push(syncSection());
        sections.push(accountSection());
        sections.push(folderSection(busy));
        sections.push(preferencesSection());
        if (state.activity.length) sections.push(activitySection());
        if (state.issues.length) sections.push(issuesSection());
    }
    if (update) sections.push(aboutSection(update));
    app.replaceChildren(...sections);
}

function signInSection(busy: boolean): HTMLElement {
    return el(
        "section",
        {},
        el("h2", { text: "Sign in" }),
        el("p", {
            class: "hint",
            text: "MediaLit opens in your browser. Sign in there, choose the app to sync, and come back here.",
        }),
        field(
            "endpoint",
            "MediaLit server",
            state!.settings.endpoint,
            "Leave as is unless you run your own MediaLit.",
            "url",
        ),
        el(
            "div",
            { class: "row" },
            el("button", {
                class: "primary",
                disabled: busy,
                text: busy
                    ? "Waiting for the browser…"
                    : "Sign in with your browser",
                onClick: () =>
                    send({
                        cmd: "signIn",
                        endpoint: draft(
                            "endpoint",
                            state!.settings.endpoint,
                        ).trim(),
                    }),
            }),
        ),
    );
}

function accountSection(): HTMLElement {
    const account = state!.account!;
    return el(
        "section",
        {},
        el("h2", { text: "Account" }),
        el(
            "dl",
            {},
            el("dt", { text: "Signed in as" }),
            el("dd", { text: account.email ?? "Unknown" }),
            el("dt", { text: "Server" }),
            el("dd", { text: account.endpoint }),
        ),
        el(
            "div",
            { class: "row" },
            el("button", {
                text: "Open MediaLit",
                onClick: () =>
                    invoke("open_url", { url: account.dashboardUrl }),
            }),
            el("button", {
                text: "Sign out",
                onClick: () => {
                    if (
                        confirm(
                            "Sign out and stop syncing? Your files stay where they are, here and in MediaLit.",
                        )
                    ) {
                        void send({ cmd: "signOut" });
                    }
                },
            }),
        ),
    );
}

function folderSection(busy: boolean): HTMLElement {
    const settings = state!.settings;
    const syncing = settings.firstSyncDone;
    return el(
        "section",
        {},
        el("h2", { text: "Folders" }),
        el(
            "label",
            {},
            "Folder on this computer",
            el(
                "div",
                { class: "row" },
                el("input", {
                    type: "text",
                    readOnly: true,
                    value: draft("localFolder", settings.localFolder ?? ""),
                    placeholder: "Choose a folder",
                }),
                el("button", {
                    text: "Choose…",
                    disabled: busy,
                    onClick: async () => {
                        const picked = await open({
                            directory: true,
                            multiple: false,
                        });
                        if (typeof picked === "string") {
                            drafts.localFolder = picked;
                            render();
                        }
                    },
                }),
            ),
        ),
        field(
            "remoteFolder",
            "Folder in MediaLit",
            settings.remoteFolder,
            "/ syncs the whole app. Use a folder such as /Desktop to sync only that part.",
        ),
        syncing
            ? el("p", {
                  class: "hint warn-box",
                  text: "Changing a folder starts over with a new first sync. Nothing is deleted on either side.",
              })
            : null,
        el(
            "div",
            { class: "row" },
            el("button", {
                class: syncing ? "" : "primary",
                disabled: busy,
                text: syncing ? "Save folders" : "Next",
                onClick: async () => {
                    const localFolder = draft(
                        "localFolder",
                        settings.localFolder ?? "",
                    ).trim();
                    const remoteFolder =
                        draft("remoteFolder", settings.remoteFolder).trim() ||
                        "/";
                    if (!localFolder) {
                        alert("Choose a folder on this computer first.");
                        return;
                    }
                    delete drafts.localFolder;
                    delete drafts.remoteFolder;
                    await send({
                        cmd: "configure",
                        settings: { localFolder, remoteFolder },
                    });
                    if (!syncing) await send({ cmd: "preview" });
                },
            }),
        ),
    );
}

function firstSyncSection(busy: boolean): HTMLElement {
    const preview = state!.preview;
    const children: (HTMLElement | null)[] = [el("h2", { text: "First sync" })];
    if (!preview) {
        children.push(
            el("p", {
                class: "hint",
                text: "Before anything moves, MediaLit compares the folder with your app and shows what it will do.",
            }),
            el(
                "div",
                { class: "row" },
                el("button", {
                    class: "primary",
                    disabled: busy,
                    text: busy ? "Comparing…" : "Compare",
                    onClick: () => send({ cmd: "preview" }),
                }),
            ),
        );
    } else {
        const lines = previewSummary(preview);
        children.push(
            el("p", { class: "summary", text: lines[0] }),
            lines.length > 1
                ? el(
                      "ul",
                      {},
                      ...lines.slice(1).map((line) => el("li", { text: line })),
                  )
                : null,
            preview.remoteDeletes || preview.localDeletes
                ? el("p", {
                      class: "warn-box",
                      text: "Deleted files go to MediaLit's trash or this computer's recycle bin, where you can restore them.",
                  })
                : null,
            preview.issues.length
                ? el("p", {
                      class: "hint",
                      text: `${preview.issues.length} file(s) cannot be synced and will be skipped, such as ${preview.issues[0].path}: ${preview.issues[0].message}`,
                  })
                : null,
            el(
                "div",
                { class: "row" },
                el("button", {
                    class: "primary",
                    disabled: busy,
                    text: "Start syncing",
                    onClick: () => send({ cmd: "start" }),
                }),
                el("button", {
                    disabled: busy,
                    text: "Compare again",
                    onClick: () => send({ cmd: "preview" }),
                }),
            ),
        );
    }
    return el("section", {}, ...children);
}

function syncSection(): HTMLElement {
    const status = state!.status;
    const paused = state!.settings.paused;
    return el(
        "section",
        {},
        el("h2", { text: "Sync" }),
        status.state === "syncing"
            ? el("progress", {
                  max: status.bytesTotal || status.total || 1,
                  value: status.bytesTotal ? status.bytesDone : status.done,
              })
            : null,
        el(
            "div",
            { class: "row" },
            el("button", {
                text: paused ? "Resume syncing" : "Pause syncing",
                onClick: () => send({ cmd: paused ? "resume" : "pause" }),
            }),
            el("button", {
                text: "Sync now",
                disabled: paused,
                onClick: () => send({ cmd: "syncNow" }),
            }),
            el("button", {
                text: "Open folder",
                onClick: () =>
                    invoke("open_folder", {
                        path: state!.settings.localFolder,
                    }),
            }),
        ),
    );
}

function preferencesSection(): HTMLElement {
    const settings = state!.settings;
    return el(
        "section",
        {},
        el("h2", { text: "Preferences" }),
        el(
            "label",
            { class: "check" },
            el("input", {
                type: "checkbox",
                checked: startAtLogin,
                onChange: async (event: Event) => {
                    const on = (event.target as HTMLInputElement).checked;
                    await (on ? enable() : disable());
                    startAtLogin = await isEnabled();
                    render();
                },
            }),
            "Start MediaLit when I sign in to this computer",
        ),
        el(
            "label",
            {},
            "Files to skip",
            el("textarea", {
                value: draft("ignore", settings.ignore.join("\n")),
                placeholder: "*.psd\ndrafts/**",
                onInput: (event: Event) => {
                    drafts.ignore = (event.target as HTMLTextAreaElement).value;
                },
            }),
            el("p", {
                class: "hint",
                text: "One pattern per line. Temporary and system files are always skipped.",
            }),
        ),
        el(
            "div",
            { class: "row" },
            el("button", {
                text: "Save",
                onClick: async () => {
                    const ignore = draft("ignore", settings.ignore.join("\n"))
                        .split(/\r?\n/)
                        .map((line) => line.trim())
                        .filter(Boolean);
                    delete drafts.ignore;
                    await send({ cmd: "configure", settings: { ignore } });
                },
            }),
        ),
    );
}

function aboutSection(info: UpdateInfo): HTMLElement {
    const action = info.ready
        ? el("button", {
              class: "primary",
              text: `Restart to update to ${info.ready}`,
              onClick: () => invoke("install_update_now"),
          })
        : el("button", {
              text: checking ? "Checking…" : "Check for updates",
              disabled: checking,
              onClick: async () => {
                  checking = true;
                  updateNote = "";
                  render();
                  try {
                      update = await invoke<UpdateInfo>("check_updates");
                      updateNote = update.upToDate
                          ? "MediaLit is up to date."
                          : "";
                  } catch {
                      updateNote =
                          "Could not check for updates. Try again later.";
                  }
                  checking = false;
                  render();
              },
          });
    return el(
        "section",
        {},
        el("h2", { text: "About" }),
        el("p", { text: `MediaLit ${info.version}` }),
        el("div", { class: "row" }, action),
        updateNote &&
            el("p", { class: "hint", role: "status", text: updateNote }),
    );
}

function activitySection(): HTMLElement {
    return el(
        "section",
        {},
        el("h2", { text: "Recent activity" }),
        el(
            "ul",
            {},
            ...state!.activity.slice(0, 10).map((item) =>
                el("li", {
                    text: `${new Date(item.at).toLocaleTimeString()} · ${activityText(item.kind)} ${item.path}${item.from ? ` (from ${item.from})` : ""}`,
                }),
            ),
        ),
    );
}

function issuesSection(): HTMLElement {
    return el(
        "section",
        {},
        el("h2", { text: "Not synced" }),
        el(
            "ul",
            {},
            ...state!.issues
                .slice(-10)
                .reverse()
                .map((issue) =>
                    el("li", { text: `${issue.path}: ${issue.message}` }),
                ),
        ),
    );
}

function activityText(kind: string): string {
    return (
        (
            {
                upload: "Uploaded",
                replace: "Updated in MediaLit",
                download: "Downloaded",
                "move-remote": "Moved in MediaLit",
                "move-local": "Moved here",
                "trash-remote": "Moved to MediaLit's trash",
                "trash-local": "Moved to the recycle bin",
                conflict: "Kept both copies:",
            } as Record<string, string>
        )[kind] ?? "Synced"
    );
}

await listen<DesktopState>("sidecar-state", (event) => {
    state = event.payload;
    render();
});
const initial = await invoke<DesktopState | null>("sidecar_state");
if (initial && "account" in initial) {
    state = initial;
    render();
}
startAtLogin = await isEnabled().catch(() => false);
update = await invoke<UpdateInfo>("update_info").catch(() => null);
await listen<string>("update-ready", async () => {
    update = await invoke<UpdateInfo>("update_info");
    render();
});
render();
