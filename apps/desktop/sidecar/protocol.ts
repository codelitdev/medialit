/**
 * Messages between the desktop shell and the sync sidecar, one JSON object
 * per line. The settings window sends commands through the shell and renders
 * the latest `state`.
 */
import type {
    Activity,
    FileIssue,
    SyncPreview,
    SyncStatus,
} from "@medialit/sync-core";

export const PROTOCOL_VERSION = 1;

/** MediaLit's own service, where signing in goes unless the user enters
 * the address of a server they run. */
export const DEFAULT_ENDPOINT = "https://api.medialit.cloud";

export interface Settings {
    /** The MediaLit API. */
    endpoint: string;
    /** Overrides the dashboard URL derived from the endpoint. */
    dashboardUrl?: string;
    localFolder: string | null;
    /** The folder inside the MediaLit app, "/" for all of it. */
    remoteFolder: string;
    ignore: string[];
    paused: boolean;
    /** The first sync was reviewed and started. */
    firstSyncDone: boolean;
    deviceName: string;
}

export interface Account {
    endpoint: string;
    email: string | null;
    appId: string | null;
    dashboardUrl: string;
}

export interface DesktopState {
    protocol: number;
    account: Account | null;
    settings: Settings;
    status:
        | SyncStatus
        | { state: "signed-out" }
        /** Signed in, but the folder is not chosen or the first sync not
         * reviewed. */
        | { state: "setup" };
    /** Newest first. */
    activity: (Activity & { at: string })[];
    issues: FileIssue[];
    preview: SyncPreview | null;
    /** What the sidecar is doing that the window should wait for. */
    busy: string | null;
    error: string | null;
}

export type Command =
    | { cmd: "state"; id?: number }
    | { cmd: "signIn"; id?: number; endpoint?: string }
    | { cmd: "signOut"; id?: number }
    | { cmd: "configure"; id?: number; settings: Partial<Settings> }
    | { cmd: "preview"; id?: number }
    | { cmd: "start"; id?: number }
    | { cmd: "pause"; id?: number }
    | { cmd: "resume"; id?: number }
    | { cmd: "syncNow"; id?: number }
    | { cmd: "reply"; id: number; ok: boolean; error?: string }
    | { cmd: "quit"; id?: number };

export type SidecarMessage =
    | { type: "state"; state: DesktopState }
    | {
          type: "result";
          id: number;
          ok: boolean;
          data?: unknown;
          error?: string;
      }
    | { type: "request"; id: number; kind: "trash"; path: string }
    | { type: "openUrl"; url: string }
    | { type: "notify"; title: string; body: string };
