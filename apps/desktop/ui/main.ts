/**
 * The settings window. It renders the sidecar's latest state and sends it
 * commands through the shell; it keeps no state of its own beyond what the
 * user is typing and which tab is open.
 *
 * Until the first sync starts it is a three-step setup (sign in, choose
 * folders, review the first sync). After that it has four tabs: Sync,
 * Folders, Preferences and Account. Built from CodeLit design-system classes.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open } from "@tauri-apps/plugin-dialog";
import {
    ArrowLeftRight,
    Check,
    CircleAlert,
    Cloud,
    ExternalLink,
    File,
    FileAudio,
    FileImage,
    FileText,
    FileVideo,
    FolderOpen,
    type IconNode,
    LogOut,
    Monitor,
    Pause,
    Play,
    RefreshCw,
    TriangleAlert,
} from "lucide";
import {
    type Command,
    DEFAULT_ENDPOINT,
    type DesktopState,
} from "../sidecar/protocol";
import {
    button,
    confirmDialog,
    el,
    followSystemTheme,
    icon,
    setBadge,
    statusBadge,
} from "./dom";
import { computerTrash, formatBytes, previewSummary } from "./format";
import { activityRow, type FileKind, timeAgo } from "./panel-format";

followSystemTheme();

const app = document.getElementById("app")!;
const tabsNav = document.getElementById("tabs")!;
const badge = document.getElementById("status")!;
const accountLine = document.getElementById("account-line")!;

let state: DesktopState | null = null;
/** What the user has typed but not saved, kept across re-renders. */
const drafts: Record<string, string> = {};
let startAtLogin = false;
type UpdateInfo = { version: string; ready: string | null; upToDate?: boolean };
let update: UpdateInfo | null = null;
let updateNote = "";
let checking = false;

type Tab = "sync" | "folders" | "preferences" | "account";
const TABS: [Tab, string][] = [
    ["sync", "Sync"],
    ["folders", "Folders"],
    ["preferences", "Preferences"],
    ["account", "Account"],
];
let tab: Tab = "sync";
/** In the third setup step, whether the folders are being changed. */
let editingFolders = false;
/** A problem with what the user entered, shown under the field. */
let folderError = "";
/** Signing in to a MediaLit server other than MediaLit's own. */
let ownServer = false;
/** A problem with the server address the user entered. */
let serverError = "";

const FILE_ICONS: Record<FileKind, IconNode> = {
    image: FileImage,
    video: FileVideo,
    audio: FileAudio,
    pdf: FileText,
    text: FileText,
    file: File,
};

function send(command: Command): Promise<void> {
    return invoke("sidecar_send", { message: command });
}

function draft(key: string, fallback: string): string {
    return drafts[key] ?? fallback;
}

// ---------- Building blocks ----------

function card(
    title: string,
    description: string | null,
    content: (Node | null | false)[],
    footer?: (Node | null | false)[],
): HTMLElement {
    return el(
        "section",
        { class: "cl-card" },
        el(
            "div",
            { class: "cl-card__header" },
            el("h2", { class: "cl-card__title", text: title }),
            description
                ? el("p", { class: "cl-card__description", text: description })
                : null,
        ),
        content.some(Boolean)
            ? el("div", { class: "cl-card__content stack" }, ...content)
            : null,
        footer?.some(Boolean)
            ? el("div", { class: "cl-card__footer" }, ...footer)
            : null,
    );
}

function field(
    key: string,
    label: string,
    value: string,
    options: {
        hint?: string;
        type?: string;
        placeholder?: string;
        mono?: boolean;
    } = {},
): HTMLElement {
    const id = `field-${key}`;
    return el(
        "div",
        { class: "cl-field" },
        el("label", { class: "cl-field__label", for: id, text: label }),
        el("input", {
            id,
            type: options.type ?? "text",
            class: `cl-input${options.mono ? " mono" : ""}`,
            value: draft(key, value),
            placeholder: options.placeholder,
            spellcheck: false,
            onInput: (event: Event) => {
                drafts[key] = (event.target as HTMLInputElement).value;
            },
        }),
        options.hint
            ? el("p", { class: "cl-field__hint", text: options.hint })
            : null,
    );
}

function callout(
    tone: "warning" | "destructive" | "info",
    text: string,
): HTMLElement {
    return el(
        "p",
        {
            class: `callout callout--${tone}`,
            role: tone === "destructive" ? "alert" : undefined,
        },
        icon(
            tone === "info"
                ? Cloud
                : tone === "warning"
                  ? TriangleAlert
                  : CircleAlert,
        ),
        el("span", { text }),
    );
}

function switchField(
    label: string,
    description: string,
    checked: boolean,
    onChange: (on: boolean) => void,
): HTMLElement {
    return el(
        "label",
        { class: "cl-switch switch-row" },
        el(
            "span",
            { class: "switch-row__text" },
            el("span", { class: "cl-check__label", text: label }),
            el("span", { class: "cl-check__sub", text: description }),
        ),
        el("input", {
            type: "checkbox",
            role: "switch",
            checked,
            onChange: (event: Event) =>
                onChange((event.target as HTMLInputElement).checked),
        }),
        el(
            "span",
            { class: "cl-switch__track" },
            el("span", { class: "cl-switch__thumb" }),
        ),
    );
}

/** The last part of a folder path, for a heading. */
function folderName(path: string): string {
    return (
        path
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .pop() || path
    );
}

function routeEnd(
    node: IconNode,
    label: string,
    name: string,
    path: string,
): HTMLElement {
    return el(
        "div",
        { class: "route__end" },
        el("span", { class: "route__icon" }, icon(node)),
        el(
            "span",
            { class: "route__text" },
            el("span", { class: "eyebrow", text: label }),
            el("span", { class: "route__name", text: name, title: path }),
            el("span", { class: "route__path mono", text: path, title: path }),
        ),
    );
}

/** Where files go: this computer's folder and the MediaLit folder. */
function route(): HTMLElement {
    const settings = state!.settings;
    const local = settings.localFolder ?? "";
    const remote = settings.remoteFolder || "/";
    return el(
        "div",
        { class: "route" },
        routeEnd(Monitor, "This computer", folderName(local), local),
        el("span", { class: "route__link" }, icon(ArrowLeftRight)),
        routeEnd(
            Cloud,
            "MediaLit",
            remote === "/" ? "All files" : folderName(remote),
            remote,
        ),
    );
}

/** The server's host name, for when the account's email isn't known. */
function host(endpoint: string): string {
    return new URL(endpoint).host;
}

// ---------- Rendering ----------

function render(): void {
    if (!state) return;
    const { text, tone } = statusBadge(state);
    setBadge(badge, text, tone);
    accountLine.textContent = state.account
        ? state.account.email
            ? `${state.account.email} · ${host(state.account.endpoint)}`
            : `Signed in to ${host(state.account.endpoint)}`
        : "Folder sync for your MediaLit files";

    const busy = Boolean(state.busy);
    const blocks: (HTMLElement | null)[] = [];
    if (state.error) blocks.push(callout("destructive", state.error));

    const setup =
        !state.account ||
        !state.settings.localFolder ||
        !state.settings.firstSyncDone;
    tabsNav.hidden = setup;
    if (setup) {
        blocks.push(...setupView(busy));
    } else {
        renderTabs();
        if (tab === "sync") blocks.push(...syncView());
        if (tab === "folders") blocks.push(foldersCard(busy, true));
        if (tab === "preferences") blocks.push(...preferencesView());
        if (tab === "account") blocks.push(accountCard());
    }
    app.replaceChildren(...blocks.filter((b): b is HTMLElement => Boolean(b)));
}

function renderTabs(): void {
    const list = el("div", {
        class: "cl-tabs__list cl-tabs__list--underline",
        role: "tablist",
    });
    for (const [id, label] of TABS) {
        list.append(
            el("button", {
                type: "button",
                role: "tab",
                class: "cl-tabs__trigger",
                "aria-selected": String(tab === id),
                "data-active": String(tab === id),
                text: label,
                onClick: () => {
                    tab = id;
                    render();
                },
            }),
        );
    }
    tabsNav.replaceChildren(list);
}

// ---------- Setup ----------

const STEPS = ["Sign in", "Choose folders", "Review first sync"];

function setupView(busy: boolean): HTMLElement[] {
    const s = state!;
    const step = !s.account
        ? 0
        : !s.settings.localFolder || editingFolders
          ? 1
          : 2;
    const view: HTMLElement[] = [stepper(step)];
    if (step === 0) view.push(signInCard(busy));
    if (step === 1) view.push(foldersCard(busy, false));
    if (step === 2) view.push(firstSyncCard(busy));
    if (s.account) {
        view.push(
            el(
                "p",
                { class: "setup-account" },
                s.account.email
                    ? `Signed in as ${s.account.email}. `
                    : `Signed in to ${host(s.account.endpoint)}. `,
                el("button", {
                    type: "button",
                    class: "text-button",
                    text: "Use another account",
                    onClick: signOut,
                }),
            ),
        );
    }
    return view;
}

function stepper(current: number): HTMLElement {
    return el(
        "ol",
        { class: "stepper", "aria-label": "Setup" },
        ...STEPS.map((label, index) =>
            el(
                "li",
                {
                    class: "stepper__step",
                    "data-state":
                        index < current
                            ? "done"
                            : index === current
                              ? "current"
                              : "next",
                    "aria-current": index === current ? "step" : undefined,
                },
                el(
                    "span",
                    { class: "stepper__dot" },
                    index < current ? icon(Check, 14) : String(index + 1),
                ),
                el("span", { class: "stepper__label", text: label }),
            ),
        ),
    );
}

function signInCard(busy: boolean): HTMLElement {
    const signInLabel = busy ? "Waiting for your browser…" : "Sign in";
    const description =
        "MediaLit opens in your browser. Sign in there, choose the app to sync, then come back here.";
    if (!ownServer) {
        return card(
            "Sign in to MediaLit",
            description,
            [],
            [
                button(signInLabel, "primary", () => send({ cmd: "signIn" }), {
                    icon: ExternalLink,
                    disabled: busy,
                }),
                el("span", { class: "spacer" }),
                button(
                    "Use your own server",
                    "ghost",
                    () => {
                        ownServer = true;
                        render();
                        document.getElementById("field-endpoint")?.focus();
                    },
                    { disabled: busy, size: "sm" },
                ),
            ],
        );
    }
    const saved = state!.settings.endpoint;
    const signInToOwn = () => {
        const value = draft(
            "endpoint",
            saved === DEFAULT_ENDPOINT ? "" : saved,
        ).trim();
        const url = /^https?:\/\//i.test(value) ? URL.parse(value) : null;
        if (!url) {
            serverError = value
                ? "Enter the full address, starting with https://"
                : "Enter your MediaLit server's address.";
            render();
            document.getElementById("field-endpoint")?.focus();
            return;
        }
        serverError = "";
        render();
        return send({ cmd: "signIn", endpoint: url.toString() });
    };
    return card(
        "Sign in to your own MediaLit",
        "Enter the address of the MediaLit server you run. MediaLit opens it in your browser to sign in.",
        [
            el(
                "div",
                { class: "cl-field" },
                el("label", {
                    class: "cl-field__label",
                    for: "field-endpoint",
                    text: "Server address",
                }),
                el("input", {
                    id: "field-endpoint",
                    type: "url",
                    class: `cl-input mono${serverError ? " cl-input--invalid" : ""}`,
                    value: draft(
                        "endpoint",
                        saved === DEFAULT_ENDPOINT ? "" : saved,
                    ),
                    placeholder: "https://api.example.com",
                    spellcheck: false,
                    "aria-invalid": serverError ? "true" : undefined,
                    onInput: (event: Event) => {
                        drafts.endpoint = (
                            event.target as HTMLInputElement
                        ).value;
                    },
                    onKeydown: (event: KeyboardEvent) => {
                        if (event.key === "Enter" && !busy) void signInToOwn();
                    },
                }),
                serverError
                    ? el("p", { class: "cl-field__error", text: serverError })
                    : el("p", {
                          class: "cl-field__hint",
                          text: "The address of your MediaLit API, such as https://api.example.com.",
                      }),
            ),
        ],
        [
            button(signInLabel, "primary", signInToOwn, {
                icon: ExternalLink,
                disabled: busy,
            }),
            el("span", { class: "spacer" }),
            button(
                "Use MediaLit instead",
                "ghost",
                () => {
                    ownServer = false;
                    serverError = "";
                    render();
                },
                { disabled: busy, size: "sm" },
            ),
        ],
    );
}

function foldersCard(busy: boolean, syncing: boolean): HTMLElement {
    const settings = state!.settings;
    const local = draft("localFolder", settings.localFolder ?? "");
    const save = async () => {
        const localFolder = draft(
            "localFolder",
            settings.localFolder ?? "",
        ).trim();
        const remoteFolder =
            draft("remoteFolder", settings.remoteFolder).trim() || "/";
        if (!localFolder) {
            folderError = "Choose a folder on this computer first.";
            render();
            return;
        }
        if (
            syncing &&
            (localFolder !== settings.localFolder ||
                remoteFolder !== settings.remoteFolder) &&
            !(await confirmDialog({
                title: "Change the synced folders?",
                description:
                    "MediaLit starts over with a new first sync and shows you what it will do before anything moves. Nothing is deleted on either side.",
                confirm: "Change folders",
            }))
        ) {
            return;
        }
        folderError = "";
        editingFolders = false;
        delete drafts.localFolder;
        delete drafts.remoteFolder;
        await send({
            cmd: "configure",
            settings: { localFolder, remoteFolder },
        });
        if (!syncing) await send({ cmd: "preview" });
    };
    return card(
        syncing ? "Folders" : "Choose what to sync",
        syncing
            ? "The folder on this computer and the folder in MediaLit that stay in sync."
            : "Pick a folder on this computer. Its files and the MediaLit folder you choose will stay the same on both sides.",
        [
            el(
                "div",
                { class: "cl-field" },
                el("label", {
                    class: "cl-field__label",
                    for: "field-localFolder",
                    text: "Folder on this computer",
                }),
                el(
                    "div",
                    { class: "input-row" },
                    el("input", {
                        id: "field-localFolder",
                        type: "text",
                        class: `cl-input mono${folderError ? " cl-input--invalid" : ""}`,
                        readOnly: true,
                        value: local,
                        placeholder: "No folder chosen",
                        "aria-invalid": folderError ? "true" : undefined,
                    }),
                    button(
                        "Choose…",
                        "outline",
                        async () => {
                            const picked = await open({
                                directory: true,
                                multiple: false,
                            });
                            if (typeof picked === "string") {
                                drafts.localFolder = picked;
                                folderError = "";
                                render();
                            }
                        },
                        { icon: FolderOpen, disabled: busy },
                    ),
                ),
                folderError
                    ? el("p", { class: "cl-field__error", text: folderError })
                    : null,
            ),
            field("remoteFolder", "Folder in MediaLit", settings.remoteFolder, {
                mono: true,
                placeholder: "/",
                hint: "/ syncs the whole app. Use a folder such as /Desktop to sync only that part.",
            }),
        ],
        [
            button(syncing ? "Save folders" : "Continue", "primary", save, {
                disabled: busy,
            }),
            !syncing && editingFolders
                ? button("Cancel", "ghost", () => {
                      editingFolders = false;
                      delete drafts.localFolder;
                      delete drafts.remoteFolder;
                      folderError = "";
                      render();
                  })
                : null,
        ],
    );
}

function firstSyncCard(busy: boolean): HTMLElement {
    const preview = state!.preview;
    if (!preview) {
        return card(
            "Review the first sync",
            "Before anything moves, MediaLit compares the two folders and shows you what it will do.",
            [route()],
            [
                button(
                    busy ? "Comparing…" : "Compare folders",
                    "primary",
                    () => send({ cmd: "preview" }),
                    { icon: RefreshCw, disabled: busy },
                ),
                button("Change folders", "ghost", () => {
                    editingFolders = true;
                    render();
                }),
            ],
        );
    }
    const changes =
        preview.uploads +
        preview.downloads +
        preview.conflicts +
        preview.moves +
        preview.remoteDeletes +
        preview.localDeletes;
    const lines = previewSummary(preview);
    const notes = changes ? lines.slice(1) : lines;
    return card(
        "Review the first sync",
        "Here is what MediaLit will do when you start. You can change the folders first.",
        [
            route(),
            changes
                ? el(
                      "div",
                      { class: "stats" },
                      stat("To upload", preview.uploads, preview.bytesUp),
                      stat("To download", preview.downloads, preview.bytesDown),
                  )
                : null,
            notes.length
                ? el(
                      "ul",
                      { class: "notes" },
                      ...notes.map((line) => el("li", { text: line })),
                  )
                : null,
            preview.remoteDeletes || preview.localDeletes
                ? callout(
                      "info",
                      `Deleted files go to MediaLit's trash or ${computerTrash(navigator.userAgent)} on this computer, where you can restore them.`,
                  )
                : null,
            preview.issues.length
                ? callout(
                      "warning",
                      `${preview.issues.length} ${preview.issues.length === 1 ? "file" : "files"} can't be synced and will be skipped, such as ${preview.issues[0].path}: ${preview.issues[0].message}`,
                  )
                : null,
        ],
        [
            button(
                "Start syncing",
                "primary",
                () => {
                    tab = "sync";
                    return send({ cmd: "start" });
                },
                { icon: Play, disabled: busy },
            ),
            button("Compare again", "outline", () => send({ cmd: "preview" }), {
                disabled: busy,
            }),
            button("Change folders", "ghost", () => {
                editingFolders = true;
                render();
            }),
        ],
    );
}

function stat(label: string, files: number, bytes: number): HTMLElement {
    return el(
        "div",
        { class: "stat" },
        el("span", { class: "eyebrow", text: label }),
        el("span", {
            class: "stat__value",
            text: `${files} ${files === 1 ? "file" : "files"}`,
        }),
        el("span", { class: "stat__detail", text: formatBytes(bytes) }),
    );
}

// ---------- Sync tab ----------

function syncView(): HTMLElement[] {
    const s = state!;
    const status = s.status;
    const paused = s.settings.paused;
    const syncing = status.state === "syncing";
    const { title, description } = syncHeadline(s);
    const progress =
        syncing && "done" in status
            ? el("progress", {
                  class: "progress",
                  max: status.bytesTotal || status.total || 1,
                  value: status.bytesTotal ? status.bytesDone : status.done,
                  "aria-label": "Sync progress",
              })
            : null;
    const view: HTMLElement[] = [
        card(
            title,
            description,
            [progress, route()],
            [
                button("Sync now", "primary", () => send({ cmd: "syncNow" }), {
                    icon: RefreshCw,
                    disabled: paused || syncing,
                }),
                button(
                    paused ? "Resume" : "Pause",
                    "outline",
                    () => send({ cmd: paused ? "resume" : "pause" }),
                    { icon: paused ? Play : Pause },
                ),
                el("span", { class: "spacer" }),
                button(
                    "Open folder",
                    "ghost",
                    () =>
                        invoke("open_folder", { path: s.settings.localFolder }),
                    { icon: FolderOpen },
                ),
            ],
        ),
    ];
    if (s.issues.length) {
        view.push(
            card(
                `${s.issues.length} ${s.issues.length === 1 ? "file isn't" : "files aren't"} syncing`,
                "Fix or rename these files and MediaLit picks them up again.",
                [
                    el(
                        "ul",
                        { class: "rows" },
                        ...s.issues
                            .slice(-10)
                            .reverse()
                            .map((issue) =>
                                el(
                                    "li",
                                    { class: "row" },
                                    el(
                                        "span",
                                        {
                                            class: "row__icon row__icon--warning",
                                        },
                                        icon(TriangleAlert),
                                    ),
                                    el(
                                        "span",
                                        { class: "row__text" },
                                        el("span", {
                                            class: "row__name",
                                            text: issue.path,
                                            title: issue.path,
                                        }),
                                        el("span", {
                                            class: "row__detail",
                                            text: issue.message,
                                        }),
                                    ),
                                ),
                            ),
                    ),
                ],
            ),
        );
    }
    view.push(
        card("Recent activity", null, [
            s.activity.length
                ? el(
                      "ul",
                      { class: "rows" },
                      ...s.activity.slice(0, 12).map((item) => {
                          const row = activityRow(
                              item,
                              s.settings.remoteFolder,
                          );
                          return el(
                              "li",
                              { class: "row" },
                              el(
                                  "span",
                                  { class: `row__icon kind-${row.kind}` },
                                  icon(FILE_ICONS[row.kind], 18),
                              ),
                              el(
                                  "span",
                                  { class: "row__text" },
                                  el("span", {
                                      class: "row__name",
                                      text: row.name,
                                      title: item.path,
                                  }),
                                  el("span", {
                                      class: "row__detail",
                                      text: `${row.verb} ${row.folder}${item.from ? ` · from ${item.from}` : ""}`,
                                  }),
                              ),
                              el("span", {
                                  class: "row__when",
                                  text: timeAgo(item.at),
                              }),
                          );
                      }),
                  )
                : el("p", {
                      class: "empty",
                      text: "Files you add, change or delete will show up here as they sync.",
                  }),
        ]),
    );
    return view;
}

/** The Sync tab's headline: plainer than the status badge. */
function syncHeadline(s: DesktopState): { title: string; description: string } {
    const status = s.status;
    switch (status.state) {
        case "syncing":
            return {
                title: `Syncing ${status.done} of ${status.total} ${status.total === 1 ? "file" : "files"}`,
                description: status.bytesTotal
                    ? `${formatBytes(status.bytesDone)} of ${formatBytes(status.bytesTotal)} copied.`
                    : "Copying changes between this computer and MediaLit.",
            };
        case "paused":
            return {
                title: "Sync is paused",
                description: "Changes wait until you resume. Nothing is lost.",
            };
        case "offline":
            return {
                title: "Waiting for a connection",
                description: `MediaLit tries again at ${new Date(status.retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Changes made meanwhile sync then.`,
            };
        case "error":
            return { title: "Sync stopped", description: status.message };
        case "idle":
            return {
                title: "Everything is in sync",
                description: status.lastSyncedAt
                    ? `Last checked ${timeAgo(status.lastSyncedAt).toLowerCase()}. Changes on either side are copied to the other.`
                    : "Changes on either side are copied to the other.",
            };
        default:
            return {
                title: "Not syncing",
                description: "Choose your folders to start syncing.",
            };
    }
}

// ---------- Preferences tab ----------

function preferencesView(): HTMLElement[] {
    const settings = state!.settings;
    const ignoreText = settings.ignore.join("\n");
    return [
        card("General", null, [
            switchField(
                "Start MediaLit when you sign in",
                "Keeps your folder in sync without opening MediaLit yourself.",
                startAtLogin,
                async (on) => {
                    await (on ? enable() : disable());
                    startAtLogin = await isEnabled();
                    render();
                },
            ),
        ]),
        card(
            "Files to skip",
            "One pattern per line. Temporary and system files are always skipped.",
            [
                el("textarea", {
                    class: "cl-input mono",
                    "aria-label": "Files to skip",
                    value: draft("ignore", ignoreText),
                    placeholder: "*.psd\ndrafts/**",
                    spellcheck: false,
                    onInput: (event: Event) => {
                        drafts.ignore = (
                            event.target as HTMLTextAreaElement
                        ).value;
                    },
                }),
            ],
            [
                button("Save", "outline", async () => {
                    const ignore = draft("ignore", ignoreText)
                        .split(/\r?\n/)
                        .map((line) => line.trim())
                        .filter(Boolean);
                    delete drafts.ignore;
                    await send({ cmd: "configure", settings: { ignore } });
                }),
            ],
        ),
        updatesCard(),
    ].filter((b): b is HTMLElement => Boolean(b));
}

function updatesCard(): HTMLElement | null {
    if (!update) return null;
    const info = update;
    const action = info.ready
        ? button(
              `Restart to update to ${info.ready}`,
              "primary",
              () => invoke("install_update_now"),
              { icon: RefreshCw },
          )
        : button(
              checking ? "Checking…" : "Check for updates",
              "outline",
              async () => {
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
                          "Couldn't check for updates. Try again later.";
                  }
                  checking = false;
                  render();
              },
              { disabled: checking },
          );
    return card(
        "Updates",
        info.ready
            ? `MediaLit ${info.ready} is downloaded and ready to install.`
            : "MediaLit checks for updates on its own and installs them when you restart it.",
        [
            el(
                "p",
                { class: "version" },
                el("span", { class: "eyebrow", text: "Version" }),
                el("span", { class: "mono", text: info.version }),
            ),
            updateNote
                ? el("p", {
                      class: "cl-field__hint",
                      role: "status",
                      text: updateNote,
                  })
                : null,
        ],
        [action],
    );
}

// ---------- Account tab ----------

function accountCard(): HTMLElement {
    const account = state!.account!;
    const name = account.email ?? host(account.endpoint);
    return card(
        "Account",
        null,
        [
            el(
                "div",
                { class: "identity" },
                el("span", {
                    class: "identity__avatar",
                    "aria-hidden": "true",
                    text: name.slice(0, 1).toUpperCase(),
                }),
                el(
                    "span",
                    { class: "identity__text" },
                    el("span", { class: "identity__name", text: name }),
                    el("span", {
                        class: "identity__server mono",
                        text: account.endpoint,
                    }),
                ),
            ),
        ],
        [
            button(
                "Open MediaLit",
                "outline",
                () => invoke("open_url", { url: account.dashboardUrl }),
                { icon: ExternalLink },
            ),
            el("span", { class: "spacer" }),
            quietDanger(button("Sign out", "ghost", signOut, { icon: LogOut })),
        ],
    );
}

function quietDanger(b: HTMLButtonElement): HTMLButtonElement {
    b.classList.add("quiet-danger");
    return b;
}

async function signOut(): Promise<void> {
    if (
        await confirmDialog({
            title: "Sign out of MediaLit?",
            description:
                "Syncing stops. Your files stay where they are, on this computer and in MediaLit.",
            confirm: "Sign out",
            destructive: true,
        })
    ) {
        await send({ cmd: "signOut" });
    }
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
