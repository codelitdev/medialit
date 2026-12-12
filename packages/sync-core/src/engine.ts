import { watch, type FSWatcher } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
    absolute,
    fileExists,
    hashFile,
    message,
    moveFile,
    renameCase,
    scanFolder,
    writeAtomically,
    type LocalFile,
} from "./local";
import {
    conflictPath,
    createIgnore,
    normalizeFolder,
    pathKey,
    pathProblem,
    toLocal,
    toRemote,
} from "./paths";
import {
    CursorExpiredError,
    OfflineError,
    RemoteError,
    type Remote,
    type RemoteMedia,
} from "./remote";
import { SyncIndex, type BaseEntry } from "./sync-index";

export interface SyncEngineOptions {
    /** The local folder to keep in sync. */
    root: string;
    remote: Remote;
    /** The SQLite index file. Keep it outside `root`. */
    indexFile: string;
    /**
     * Identifies the server and app, such as "https://api.medialit.cloud
     * app_123". The index starts over when it changes.
     */
    scope: string;
    /** The MediaLit folder to sync with. Defaults to "/", the whole app. */
    remoteFolder?: string;
    /** Shown in the names of conflict copies. */
    deviceName: string;
    /** More patterns to skip, on top of `DEFAULT_IGNORES`. */
    ignore?: string[];
    /**
     * Moves a file deleted on the server out of the folder: the recycle bin
     * on Windows, the Trash on macOS. Defaults to a `trash` folder beside the
     * index.
     */
    moveToTrash?: (absolutePath: string, relativePath: string) => Promise<void>;
    /** How often to read the server's changes. Defaults to 30 seconds. */
    pollIntervalMs?: number;
    /** Quiet time after a local change before syncing. Defaults to 1 second. */
    debounceMs?: number;
    /** A file must be unchanged this long before it is uploaded. Defaults to
     * 2 seconds. */
    settleMs?: number;
    /** Watch the folder for changes. Defaults to true. */
    watch?: boolean;
    now?: () => Date;
}

export type SyncStatus =
    | { state: "idle"; lastSyncedAt?: Date }
    | {
          state: "syncing";
          total: number;
          done: number;
          bytesTotal: number;
          bytesDone: number;
      }
    | { state: "paused" }
    | { state: "offline"; message: string; retryAt: Date }
    | { state: "error"; message: string }
    | { state: "stopped" };

export type ActivityKind =
    | "upload"
    | "replace"
    | "download"
    | "move-remote"
    | "move-local"
    | "trash-remote"
    | "trash-local"
    | "conflict";

export interface Activity {
    kind: ActivityKind;
    path: string;
    from?: string;
}

export interface FileIssue {
    path: string;
    message: string;
    /** True when retrying will not help until the file changes. */
    permanent: boolean;
}

/** What the next round would do, without doing it. */
export interface SyncPreview {
    uploads: number;
    downloads: number;
    conflicts: number;
    /** Files that would go to MediaLit's trash. */
    remoteDeletes: number;
    /** Files that would go to this computer's trash. */
    localDeletes: number;
    moves: number;
    bytesUp: number;
    bytesDown: number;
    /** Files still being written, left for a later round. */
    waiting: number;
    files: Activity[];
    issues: FileIssue[];
}

export interface SyncResult {
    activity: Activity[];
    issues: FileIssue[];
    /** Something was left for the next round: a file still being written,
     * or the server changed under us. */
    pending: boolean;
}

interface RemoteView extends RemoteMedia {
    path: string;
    key: string;
}

type Action =
    | { kind: "upload"; local: LocalFile; sha: string }
    | { kind: "replace"; base: BaseEntry; local: LocalFile; sha: string }
    | { kind: "reupload"; base: BaseEntry; local: LocalFile; sha: string }
    | {
          kind: "download";
          remote: RemoteView;
          /** The file now at the target, which the download may replace. */
          replacing?: { size: number; mtimeMs: number };
      }
    | {
          kind: "move-local";
          base: BaseEntry;
          local: LocalFile;
          remote: RemoteView;
      }
    | { kind: "move-remote"; base: BaseEntry; local: LocalFile; sha: string }
    | { kind: "trash-remote"; base: BaseEntry }
    | { kind: "trash-local"; base: BaseEntry; local: LocalFile }
    | { kind: "forget"; base: BaseEntry }
    | { kind: "touch"; base: BaseEntry; local: LocalFile; version: number }
    | { kind: "adopt"; remote: RemoteView; local: LocalFile; sha: string }
    | {
          kind: "conflict";
          local: LocalFile;
          sha: string;
          remote: RemoteView;
      };

/** Run order: free paths before others need them. */
const ORDER: Record<Action["kind"], number> = {
    "move-local": 0,
    "move-remote": 1,
    "trash-remote": 2,
    "trash-local": 3,
    forget: 4,
    touch: 4,
    adopt: 4,
    conflict: 5,
    replace: 6,
    reupload: 7,
    download: 8,
    upload: 9,
};

/** When every synced file is gone at once, the folder is more likely
 * unmounted or emptied by mistake than cleared on purpose. */
const MASS_DELETE_MIN = 5;

export type SyncEvents = {
    status: [SyncStatus];
    activity: [Activity];
    /** A file that could not be synced, the first time it comes up. */
    issue: [FileIssue];
    /** Every file that could not be synced in the round just finished.
     * Replaces the last list: a file missing from it synced or went away. */
    issues: [FileIssue[]];
};

type Listener<K extends keyof SyncEvents> = (...args: SyncEvents[K]) => void;

/**
 * Keeps one local folder in two-way sync with one MediaLit folder. Runs
 * headless: the desktop shells and the CLI drive it and show its events.
 */
export class SyncEngine {
    private readonly listeners: { [K in keyof SyncEvents]: Set<Listener<K>> } =
        {
            status: new Set(),
            activity: new Set(),
            issue: new Set(),
            issues: new Set(),
        };

    on<K extends keyof SyncEvents>(
        event: K,
        listener: Listener<K>,
    ): () => void {
        this.listeners[event].add(listener);
        return () => this.listeners[event].delete(listener);
    }

    private emit<K extends keyof SyncEvents>(
        event: K,
        ...args: SyncEvents[K]
    ): void {
        for (const listener of this.listeners[event]) {
            try {
                listener(...args);
            } catch {
                // A listener's failure must not stop syncing.
            }
        }
    }

    private readonly root: string;
    private readonly remote: Remote;
    private readonly remoteFolder: string;
    private readonly ignored: (relPath: string) => boolean;
    private readonly pollIntervalMs: number;
    private readonly debounceMs: number;
    private readonly settleMs: number;
    private readonly now: () => Date;
    private readonly moveToTrash: (abs: string, rel: string) => Promise<void>;

    private index: SyncIndex | null = null;
    private watcher: FSWatcher | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private kickTimer: ReturnType<typeof setTimeout> | null = null;
    private kickAt = Infinity;
    private running: Promise<void> | null = null;
    private wanted = false;
    private started = false;
    private paused = false;
    private offlineAttempts = 0;
    private current: SyncStatus = { state: "stopped" };
    private lastSyncedAt?: Date;
    /** Hashes of files not in the index yet, so a big new file is hashed
     * once, not every round. */
    private readonly hashCache = new Map<
        string,
        { size: number; mtimeMs: number; sha: string }
    >();
    /** Files the server refused, by path, with the hash it refused. */
    private readonly refused = new Map<string, string>();
    private readonly reported = new Set<string>();
    private cycle: Promise<SyncResult> | null = null;
    private stopping = false;

    constructor(private readonly options: SyncEngineOptions) {
        this.root = options.root;
        this.remote = options.remote;
        this.remoteFolder = normalizeFolder(options.remoteFolder ?? "/");
        this.ignored = createIgnore(options.ignore);
        this.pollIntervalMs = options.pollIntervalMs ?? 30_000;
        this.debounceMs = options.debounceMs ?? 1_000;
        this.settleMs = options.settleMs ?? 2_000;
        this.now = options.now ?? (() => new Date());
        const trashRoot = join(dirname(options.indexFile), "trash");
        this.moveToTrash =
            options.moveToTrash ??
            (async (abs, rel) => {
                const stamp = this.now().toISOString().replace(/[:.]/g, "-");
                await moveFile(abs, absolute(join(trashRoot, stamp), rel));
            });
    }

    get status(): SyncStatus {
        return this.current;
    }

    /** Starts syncing: now, on local changes, and every poll interval. */
    start(): void {
        if (this.started) return;
        this.started = true;
        this.openIndex();
        if (this.options.watch !== false) {
            try {
                this.watcher = watch(
                    this.root,
                    { recursive: true },
                    (_event, name) => {
                        const rel = name?.toString().replace(/\\/g, "/");
                        if (rel && this.ignored(rel)) return;
                        this.kick(this.debounceMs);
                    },
                );
                this.watcher.on("error", () => {
                    // Polling still finds the changes.
                });
            } catch {
                // No watcher on this platform or folder: rely on polling.
            }
        }
        this.pollTimer = setInterval(() => this.kick(0), this.pollIntervalMs);
        this.setStatus({ state: "idle", lastSyncedAt: this.lastSyncedAt });
        this.kick(0);
    }

    pause(): void {
        this.paused = true;
        this.setStatus({ state: "paused" });
    }

    resume(): void {
        if (!this.paused) return;
        this.paused = false;
        this.setStatus({ state: "idle", lastSyncedAt: this.lastSyncedAt });
        this.kick(0);
    }

    /** Asks for a sync soon, such as after the network comes back. */
    syncSoon(): void {
        this.offlineAttempts = 0;
        this.kick(0);
    }

    async stop(): Promise<void> {
        this.started = false;
        this.stopping = true;
        this.watcher?.close();
        this.watcher = null;
        if (this.pollTimer) clearInterval(this.pollTimer);
        if (this.kickTimer) clearTimeout(this.kickTimer);
        this.pollTimer = this.kickTimer = null;
        this.wanted = false;
        await this.running?.catch(() => undefined);
        await this.cycle?.catch(() => undefined);
        this.stopping = false;
        this.index?.close();
        this.index = null;
        this.setStatus({ state: "stopped" });
    }

    /**
     * One full round: read the server's changes, scan the folder, and apply
     * what changed on each side. Safe to call without `start`, such as for a
     * one-off sync from the CLI.
     */
    async syncOnce(): Promise<SyncResult> {
        while (this.cycle) await this.cycle.catch(() => undefined);
        this.cycle = this.runCycle();
        try {
            return await this.cycle;
        } finally {
            this.cycle = null;
        }
    }

    private openIndex(): SyncIndex {
        if (!this.index) {
            this.index = new SyncIndex(this.options.indexFile);
            this.index.useScope(
                `${this.options.scope}\n${this.remoteFolder.toLowerCase()}`,
            );
        }
        return this.index;
    }

    /** Asks for a round after `delayMs`. A round already running finishes
     * first; the request only counts once its time has come. */
    private kick(delayMs: number): void {
        if (!this.started) return;
        const at = Date.now() + delayMs;
        if (this.kickTimer && at >= this.kickAt) return;
        if (this.kickTimer) clearTimeout(this.kickTimer);
        this.kickAt = at;
        this.kickTimer = setTimeout(() => {
            this.kickTimer = null;
            this.kickAt = Infinity;
            this.wanted = true;
            // Cleared in .finally, which runs after this assignment even
            // when the loop has nothing to do: a finally inside loop() would
            // run first and leave a settled promise here for good.
            if (!this.running) {
                this.running = this.loop().finally(() => {
                    this.running = null;
                });
            }
        }, delayMs);
    }

    private async loop(): Promise<void> {
        while (this.wanted && this.started && !this.paused) {
            this.wanted = false;
            try {
                const result = await this.syncOnce();
                this.offlineAttempts = 0;
                if (!this.started || this.paused) break;
                this.setStatus({
                    state: "idle",
                    lastSyncedAt: this.lastSyncedAt,
                });
                if (result.pending) this.kick(this.settleMs);
            } catch (error) {
                if (!this.started) break;
                if (error instanceof OfflineError) {
                    const delay = Math.min(
                        60_000,
                        5_000 * 2 ** this.offlineAttempts++,
                    );
                    this.setStatus({
                        state: "offline",
                        message: error.message,
                        retryAt: new Date(Date.now() + delay),
                    });
                    this.kick(delay);
                } else {
                    this.setStatus({
                        state: "error",
                        message: message(error),
                    });
                    this.kick(this.pollIntervalMs);
                }
            }
        }
    }

    private setStatus(status: SyncStatus): void {
        this.current = status;
        this.emit("status", status);
    }

    /**
     * Reads the server's changes and scans the folder, then reports what a
     * round would do, changing nothing. Shown before the first sync.
     */
    async preview(): Promise<SyncPreview> {
        while (this.cycle) await this.cycle.catch(() => undefined);
        const index = this.openIndex();
        if (!(await stat(this.root).catch(() => null))?.isDirectory()) {
            throw new Error(`The sync folder is missing: ${this.root}`);
        }
        await this.pull(index);
        const plan = await this.plan(index);
        const preview: SyncPreview = {
            uploads: 0,
            downloads: 0,
            conflicts: 0,
            remoteDeletes: 0,
            localDeletes: 0,
            moves: 0,
            bytesUp: 0,
            bytesDown: 0,
            waiting: plan.waiting,
            files: [],
            issues: plan.issues,
        };
        for (const action of plan.actions) {
            const path = pathOf(action);
            switch (action.kind) {
                case "upload":
                case "replace":
                case "reupload":
                    preview.uploads++;
                    preview.bytesUp += action.local.size;
                    preview.files.push({
                        kind: action.kind === "replace" ? "replace" : "upload",
                        path,
                    });
                    break;
                case "download":
                    preview.downloads++;
                    preview.bytesDown += action.remote.size;
                    preview.files.push({ kind: "download", path });
                    break;
                case "conflict":
                    preview.conflicts++;
                    preview.bytesUp += action.local.size;
                    preview.bytesDown += action.remote.size;
                    preview.files.push({ kind: "conflict", path });
                    break;
                case "trash-remote":
                    preview.remoteDeletes++;
                    preview.files.push({ kind: "trash-remote", path });
                    break;
                case "trash-local":
                    preview.localDeletes++;
                    preview.files.push({ kind: "trash-local", path });
                    break;
                case "move-local":
                    preview.moves++;
                    preview.files.push({
                        kind: "move-local",
                        path: action.remote.path,
                        from: path,
                    });
                    break;
                case "move-remote":
                    preview.moves++;
                    preview.files.push({
                        kind: "move-remote",
                        path,
                        from: action.base.path,
                    });
                    break;
            }
        }
        return preview;
    }

    private async runCycle(): Promise<SyncResult> {
        const index = this.openIndex();
        if (!(await stat(this.root).catch(() => null))?.isDirectory()) {
            throw new Error(`The sync folder is missing: ${this.root}`);
        }
        await this.pull(index);
        const plan = await this.plan(index);
        const result: SyncResult = {
            activity: [],
            issues: plan.issues,
            pending: plan.pending,
        };
        await this.execute(index, plan.actions, result);
        for (const issue of result.issues) {
            const id = `${issue.path}\n${issue.message}`;
            if (!this.reported.has(id)) {
                this.reported.add(id);
                this.emit("issue", issue);
            }
        }
        this.emit("issues", result.issues);
        this.lastSyncedAt = this.now();
        return result;
    }

    /** Reads the changes feed to the end into the index. */
    private async pull(index: SyncIndex): Promise<void> {
        let restarted = false;
        for (;;) {
            let page;
            try {
                page = await this.remote.changes(
                    index.cursor,
                    this.remoteFolder,
                );
            } catch (error) {
                if (error instanceof CursorExpiredError && !restarted) {
                    restarted = true;
                    index.resetRemote();
                    continue;
                }
                throw error;
            }
            // A move is a delete at the old path and an upsert with the
            // same ID: apply a delete only when the page has no upsert for it.
            const upserts = new Map<string, RemoteMedia>();
            for (const change of page.changes) {
                if (change.type === "upsert") {
                    upserts.set(change.media.mediaId, change.media);
                }
            }
            const deletes = page.changes
                .filter(
                    (
                        change,
                    ): change is Extract<typeof change, { type: "delete" }> =>
                        change.type === "delete" &&
                        !upserts.has(change.mediaId),
                )
                .map((change) => change.mediaId);
            index.applyChanges([...upserts.values()], deletes, page.cursor);
            if (!page.hasMore) return;
        }
    }

    private async plan(index: SyncIndex): Promise<{
        actions: Action[];
        issues: FileIssue[];
        pending: boolean;
        waiting: number;
    }> {
        const actions: Action[] = [];
        const issues: FileIssue[] = [];
        let pending = false;
        const waiting = new Set<string>();

        const base = index.allBase();
        const baseIds = new Set(base.map((entry) => entry.mediaId));
        const baseKeys = new Set(base.map((entry) => pathKey(entry.path)));

        // The server's side, by ID and by local path.
        const remoteById = new Map<string, RemoteView>();
        const remoteByKey = new Map<string, RemoteView>();
        const unusable = new Set<string>();
        const remotes = index
            .allRemote()
            .sort((a, b) => a.mediaId.localeCompare(b.mediaId));
        for (const media of remotes) {
            const path = toLocal(
                media.group,
                media.originalFileName,
                this.remoteFolder,
            );
            if (path === null) continue;
            const problem = pathProblem(path, this.remoteFolder);
            if (problem || this.ignored(path)) {
                unusable.add(media.mediaId);
                if (problem) {
                    issues.push({ path, message: problem, permanent: true });
                }
                continue;
            }
            const view = { ...media, path, key: pathKey(path) };
            remoteById.set(media.mediaId, view);
            const holder = remoteByKey.get(view.key);
            if (holder && !baseIds.has(media.mediaId)) {
                issues.push({
                    path,
                    message: `Another file in MediaLit has this path (${holder.mediaId}); only that one is synced`,
                    permanent: true,
                });
                continue;
            }
            if (holder) {
                issues.push({
                    path,
                    message: `Another file in MediaLit has this path (${holder.mediaId}); only this one is synced`,
                    permanent: true,
                });
            }
            remoteByKey.set(view.key, view);
        }

        // The local side.
        const scan = await scanFolder(this.root, this.ignored);
        const unreadable = scan.errors.map((error) => pathKey(error.path));
        for (const error of scan.errors) {
            issues.push({ ...error, permanent: false });
        }
        const localByKey = new Map<string, LocalFile>();
        for (const file of scan.files) {
            const key = pathKey(file.path);
            if (localByKey.has(key)) {
                issues.push({
                    path: file.path,
                    message:
                        "Another file here has the same name in a different case; MediaLit ignores case",
                    permanent: true,
                });
                continue;
            }
            localByKey.set(key, file);
        }
        const underUnreadable = (key: string) =>
            unreadable.some((dir) => key.startsWith(dir + "/"));

        const baseByKey = new Map(
            base.map((entry) => [pathKey(entry.path), entry]),
        );
        const shaOf = async (file: LocalFile): Promise<string | null> => {
            const key = pathKey(file.path);
            const known = baseByKey.get(key);
            if (
                known &&
                known.size === file.size &&
                known.mtimeMs === file.mtimeMs
            ) {
                return known.sha256;
            }
            const cached = this.hashCache.get(key);
            if (
                cached &&
                cached.size === file.size &&
                cached.mtimeMs === file.mtimeMs
            ) {
                return cached.sha;
            }
            if (this.now().getTime() - file.mtimeMs < this.settleMs) {
                pending = true;
                waiting.add(key);
                return null;
            }
            try {
                const sha = await hashFile(absolute(this.root, file.diskPath));
                this.hashCache.set(key, {
                    size: file.size,
                    mtimeMs: file.mtimeMs,
                    sha,
                });
                return sha;
            } catch (error) {
                issues.push({
                    path: file.path,
                    message: `Could not read the file: ${message(error)}`,
                    permanent: false,
                });
                pending = true;
                return null;
            }
        };

        const claimedLocal = new Set<string>();
        const claimedRemote = new Set<string>();
        const missingLocally: BaseEntry[] = [];

        // Mass deletion guard.
        const goneLocally = base.filter(
            (entry) => !localByKey.has(pathKey(entry.path)),
        ).length;
        if (base.length >= MASS_DELETE_MIN && goneLocally === base.length) {
            throw new Error(
                "Every synced file is missing from the folder. Syncing is stopped so that nothing is deleted from MediaLit; check that the folder is the right one and is available.",
            );
        }

        for (const entry of base) {
            const key = pathKey(entry.path);
            if (unusable.has(entry.mediaId) || underUnreadable(key)) {
                claimedRemote.add(entry.mediaId);
                claimedLocal.add(key);
                continue;
            }
            const local = localByKey.get(key);
            const remote = remoteById.get(entry.mediaId);
            claimedRemote.add(entry.mediaId);
            if (local) claimedLocal.add(key);

            const sha = local ? await shaOf(local) : undefined;
            if (sha === null) continue; // still being written
            const localChanged = !local || sha !== entry.sha256;
            const remoteChanged = !remote || remote.version !== entry.version;

            if (!localChanged && !remoteChanged) {
                if (
                    local!.mtimeMs !== entry.mtimeMs ||
                    local!.size !== entry.size
                ) {
                    actions.push({
                        kind: "touch",
                        base: entry,
                        local: local!,
                        version: entry.version,
                    });
                }
                continue;
            }

            if (!localChanged && remoteChanged) {
                if (!remote) {
                    actions.push({
                        kind: "trash-local",
                        base: entry,
                        local: local!,
                    });
                } else if (remote.key !== key || remote.path !== entry.path) {
                    actions.push({
                        kind: "move-local",
                        base: entry,
                        local: local!,
                        remote,
                    });
                } else if (contentDiffers(remote, entry.sha256)) {
                    actions.push({
                        kind: "download",
                        remote,
                        replacing: {
                            size: local!.size,
                            mtimeMs: local!.mtimeMs,
                        },
                    });
                } else {
                    actions.push({
                        kind: "touch",
                        base: entry,
                        local: local!,
                        version: remote.version,
                    });
                }
                continue;
            }

            if (localChanged && !remoteChanged) {
                if (!local) {
                    missingLocally.push(entry); // moved or deleted: decided below
                } else {
                    actions.push({
                        kind: "replace",
                        base: entry,
                        local,
                        sha: sha!,
                    });
                }
                continue;
            }

            // Both sides changed.
            if (!remote && !local) {
                actions.push({ kind: "forget", base: entry });
            } else if (!remote && local) {
                actions.push({
                    kind: "reupload",
                    base: entry,
                    local,
                    sha: sha!,
                });
            } else if (remote && !local) {
                // Deleted here, changed there: keep the server's copy.
                actions.push({ kind: "download", remote });
            } else if (remote!.sha256 === sha) {
                if (remote!.key !== key || remote!.path !== entry.path) {
                    actions.push({
                        kind: "move-local",
                        base: entry,
                        local: local!,
                        remote: remote!,
                    });
                } else {
                    actions.push({
                        kind: "touch",
                        base: entry,
                        local: local!,
                        version: remote!.version,
                    });
                }
            } else {
                actions.push({
                    kind: "conflict",
                    local: local!,
                    sha: sha!,
                    remote: remote!,
                });
            }
        }

        // Files new on this side, by hash, to tell a local move from a delete.
        const newLocal: { file: LocalFile; sha: string }[] = [];
        for (const [key, file] of localByKey) {
            if (claimedLocal.has(key) || baseKeys.has(key)) continue;
            // At a path the server also has: paired with its file below, or
            // set aside when the server's file moves in.
            if (remoteByKey.has(key)) continue;
            const sha = await shaOf(file);
            if (sha === null) {
                claimedLocal.add(key);
                continue;
            }
            newLocal.push({ file, sha });
        }

        for (const entry of missingLocally) {
            const index = newLocal.findIndex(
                (candidate) =>
                    candidate.sha === entry.sha256 &&
                    candidate.file.size === entry.size,
            );
            if (index === -1) {
                actions.push({ kind: "trash-remote", base: entry });
                continue;
            }
            const [moved] = newLocal.splice(index, 1);
            claimedLocal.add(pathKey(moved.file.path));
            const problem = pathProblem(moved.file.path, this.remoteFolder);
            if (problem) {
                issues.push({
                    path: moved.file.path,
                    message: problem,
                    permanent: true,
                });
                continue;
            }
            actions.push({
                kind: "move-remote",
                base: entry,
                local: moved.file,
                sha: moved.sha,
            });
        }

        // Files new on the server, or back from its trash.
        for (const remote of remoteByKey.values()) {
            if (claimedRemote.has(remote.mediaId)) continue;
            claimedRemote.add(remote.mediaId);
            const local = claimedLocal.has(remote.key)
                ? undefined
                : localByKey.get(remote.key);
            if (!local) {
                actions.push({ kind: "download", remote });
                continue;
            }
            claimedLocal.add(remote.key);
            const sha = await shaOf(local);
            if (sha === null) continue;
            actions.push(
                sha === remote.sha256
                    ? { kind: "adopt", remote, local, sha }
                    : { kind: "conflict", local, sha, remote },
            );
        }

        // Files new on this side.
        for (const { file, sha } of newLocal) {
            const key = pathKey(file.path);
            if (claimedLocal.has(key)) continue;
            const problem = pathProblem(file.path, this.remoteFolder);
            if (problem) {
                issues.push({
                    path: file.path,
                    message: problem,
                    permanent: true,
                });
                continue;
            }
            if (this.refused.get(key) === sha) continue;
            actions.push({ kind: "upload", local: file, sha });
        }

        actions.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
        return { actions, issues, pending, waiting: waiting.size };
    }

    private async execute(
        index: SyncIndex,
        actions: Action[],
        result: SyncResult,
    ): Promise<void> {
        if (!actions.length) return;
        const progress = {
            state: "syncing" as const,
            total: actions.length,
            done: 0,
            bytesTotal: actions.reduce(
                (sum, action) => sum + bytesOf(action),
                0,
            ),
            bytesDone: 0,
        };
        const report = () => this.setStatus({ ...progress });
        const onBytes = (bytes: number) => {
            progress.bytesDone += bytes;
            report();
        };
        report();

        for (const action of actions) {
            if (this.stopping) return;
            try {
                const activity = await this.apply(index, action, onBytes);
                for (const item of activity) {
                    result.activity.push(item);
                    this.emit("activity", item);
                }
            } catch (error) {
                if (error instanceof OfflineError) throw error;
                const path = pathOf(action);
                if (error instanceof RemoteError && error.isConflict) {
                    result.pending = true; // read the feed again, then decide
                } else if (error instanceof RemoteError && error.isPermanent) {
                    if ("sha" in action)
                        this.refused.set(pathKey(path), action.sha);
                    result.issues.push({
                        path,
                        message: error.message,
                        permanent: true,
                    });
                } else {
                    result.pending = true;
                    result.issues.push({
                        path,
                        message: message(error),
                        permanent: false,
                    });
                }
            }
            progress.done++;
            report();
        }
    }

    private async apply(
        index: SyncIndex,
        action: Action,
        onBytes: (bytes: number) => void,
    ): Promise<Activity[]> {
        switch (action.kind) {
            case "touch": {
                index.putBase({
                    ...action.base,
                    version: action.version,
                    size: action.local.size,
                    mtimeMs: action.local.mtimeMs,
                });
                return [];
            }
            case "forget": {
                index.deleteBase(action.base.mediaId);
                return [];
            }
            case "adopt": {
                index.putBase({
                    mediaId: action.remote.mediaId,
                    path: action.local.path,
                    version: action.remote.version,
                    sha256: action.sha,
                    size: action.local.size,
                    mtimeMs: action.local.mtimeMs,
                });
                return [];
            }
            case "trash-local": {
                const file = absolute(this.root, action.local.diskPath);
                await this.moveToTrash(file, action.local.path);
                index.deleteBase(action.base.mediaId);
                return [{ kind: "trash-local", path: action.local.path }];
            }
            case "trash-remote": {
                await this.remote.trash(
                    action.base.mediaId,
                    action.base.version,
                );
                index.deleteRemote(action.base.mediaId);
                index.deleteBase(action.base.mediaId);
                return [{ kind: "trash-remote", path: action.base.path }];
            }
            case "move-remote": {
                const to = toRemote(action.local.path, this.remoteFolder);
                const media = await this.remote.move(
                    action.base.mediaId,
                    to,
                    action.base.version,
                );
                index.putRemote(media);
                index.putBase({
                    mediaId: media.mediaId,
                    path: action.local.path,
                    version: media.version,
                    sha256: action.sha,
                    size: action.local.size,
                    mtimeMs: action.local.mtimeMs,
                });
                return [
                    {
                        kind: "move-remote",
                        path: action.local.path,
                        from: action.base.path,
                    },
                ];
            }
            case "move-local": {
                const { remote, local, base } = action;
                const from = absolute(this.root, local.diskPath);
                const to = absolute(this.root, remote.path);
                const activity: Activity[] = [];
                if (pathKey(local.path) === remote.key) {
                    await renameCase(from, to);
                } else {
                    activity.push(...(await this.setAside(remote.path)));
                    await moveFile(from, to);
                }
                activity.push({
                    kind: "move-local",
                    path: remote.path,
                    from: local.path,
                });
                const info = await stat(to);
                if (contentDiffers(remote, base.sha256)) {
                    activity.push(
                        ...(await this.download(index, remote, onBytes, {
                            size: info.size,
                            mtimeMs: info.mtimeMs,
                        })),
                    );
                } else {
                    index.putBase({
                        mediaId: remote.mediaId,
                        path: remote.path,
                        version: remote.version,
                        sha256: base.sha256,
                        size: info.size,
                        mtimeMs: info.mtimeMs,
                    });
                }
                return activity;
            }
            case "download":
                return this.download(
                    index,
                    action.remote,
                    onBytes,
                    action.replacing,
                );
            case "replace": {
                const media = await this.upload(action.local, onBytes, {
                    replaces: action.base.mediaId,
                    replacesVersion: action.base.version,
                });
                index.putRemote(media);
                index.putBase({
                    mediaId: media.mediaId,
                    path: action.base.path,
                    version: media.version,
                    sha256: media.sha256 ?? action.sha,
                    size: action.local.size,
                    mtimeMs: action.local.mtimeMs,
                });
                return [{ kind: "replace", path: action.local.path }];
            }
            case "reupload": {
                index.deleteBase(action.base.mediaId);
                return this.uploadNew(index, action.local, action.sha, onBytes);
            }
            case "upload":
                return this.uploadNew(index, action.local, action.sha, onBytes);
            case "conflict": {
                // Keep both: the server's copy takes the path, ours moves aside
                // and is uploaded under its new name.
                const asidePath = await this.freeConflictPath(
                    action.local.path,
                );
                const aside = absolute(this.root, asidePath);
                await moveFile(
                    absolute(this.root, action.local.diskPath),
                    aside,
                );
                index.deleteBase(action.remote.mediaId);
                const info = await stat(aside);
                const activity: Activity[] = [
                    {
                        kind: "conflict",
                        path: asidePath,
                        from: action.local.path,
                    },
                ];
                activity.push(
                    ...(await this.uploadNew(
                        index,
                        {
                            path: asidePath,
                            diskPath: asidePath,
                            size: info.size,
                            mtimeMs: info.mtimeMs,
                        },
                        action.sha,
                        onBytes,
                    )),
                );
                activity.push(
                    ...(await this.download(index, action.remote, onBytes)),
                );
                return activity;
            }
        }
    }

    private async uploadNew(
        index: SyncIndex,
        local: LocalFile,
        sha: string,
        onBytes: (bytes: number) => void,
    ): Promise<Activity[]> {
        const media = await this.upload(local, onBytes, {});
        index.putRemote(media);
        index.putBase({
            mediaId: media.mediaId,
            path: local.path,
            version: media.version,
            sha256: media.sha256 ?? sha,
            size: local.size,
            mtimeMs: local.mtimeMs,
        });
        return [{ kind: "upload", path: local.path }];
    }

    private async upload(
        local: LocalFile,
        onBytes: (bytes: number) => void,
        replace: { replaces?: string; replacesVersion?: number },
    ): Promise<RemoteMedia> {
        const { group, name } = toRemote(local.path, this.remoteFolder);
        let sent = 0;
        return this.remote.upload({
            file: absolute(this.root, local.diskPath),
            group,
            name,
            size: local.size,
            ...replace,
            onProgress: (bytesUploaded) => {
                onBytes(Math.max(0, bytesUploaded - sent));
                sent = Math.max(sent, bytesUploaded);
            },
        });
    }

    private async download(
        index: SyncIndex,
        remote: RemoteView,
        onBytes: (bytes: number) => void,
        replacing?: { size: number; mtimeMs: number },
    ): Promise<Activity[]> {
        const target = absolute(this.root, remote.path);
        const activity: Activity[] = [];
        const stream = await this.remote.download(remote.mediaId);
        const written = await writeAtomically(
            target,
            stream.body,
            stream.sha256,
            onBytes,
            async () => {
                // Never overwrite a file we have not seen: if one is there
                // that is not the one we meant to replace, move it aside.
                const now = await stat(target).catch(() => null);
                if (!now) return;
                if (
                    replacing &&
                    now.size === replacing.size &&
                    now.mtimeMs === replacing.mtimeMs
                ) {
                    return;
                }
                activity.push(...(await this.setAside(remote.path)));
            },
        );
        index.putBase({
            mediaId: remote.mediaId,
            path: remote.path,
            version: remote.version,
            sha256: written.sha256,
            size: written.size,
            mtimeMs: written.mtimeMs,
        });
        activity.push({ kind: "download", path: remote.path });
        return activity;
    }

    /** Moves an unexpected local file out of the way, as a conflict copy
     * that the next round uploads. */
    private async setAside(relPath: string): Promise<Activity[]> {
        const file = absolute(this.root, relPath);
        if (!(await fileExists(file))) return [];
        const asidePath = await this.freeConflictPath(relPath);
        await moveFile(file, absolute(this.root, asidePath));
        return [{ kind: "conflict", path: asidePath, from: relPath }];
    }

    private async freeConflictPath(relPath: string): Promise<string> {
        const first = conflictPath(
            relPath,
            this.options.deviceName,
            this.now(),
        );
        let candidate = first;
        for (let n = 2; await fileExists(absolute(this.root, candidate)); n++) {
            const dot = first.lastIndexOf(".");
            const slash = first.lastIndexOf("/");
            candidate =
                dot > slash + 1
                    ? `${first.slice(0, dot)} ${n}${first.slice(dot)}`
                    : `${first} ${n}`;
        }
        await mkdir(dirname(absolute(this.root, candidate)), {
            recursive: true,
        });
        return candidate;
    }
}

/** Whether the server's file has other bytes than the ones we last synced.
 * Without a hash yet, assume it does. */
function contentDiffers(remote: RemoteMedia, sha: string): boolean {
    return remote.sha256 ? remote.sha256 !== sha : true;
}

function bytesOf(action: Action): number {
    switch (action.kind) {
        case "upload":
        case "replace":
        case "reupload":
            return action.local.size;
        case "download":
            return action.remote.size;
        case "conflict":
            return action.local.size + action.remote.size;
        default:
            return 0;
    }
}

function pathOf(action: Action): string {
    switch (action.kind) {
        case "download":
            return action.remote.path;
        case "trash-remote":
        case "forget":
            return action.base.path;
        default:
            return action.local.path;
    }
}
