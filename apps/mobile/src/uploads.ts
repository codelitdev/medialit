/**
 * The files this phone is uploading, and what each is doing. Pure, so
 * it can be tested without React Native; `queue.ts` runs it.
 */

export type UploadState =
    /** Waiting to start, or to start again. */
    | "queued"
    | "uploading"
    /** Uploaded; MediaLit is being asked to keep it. */
    | "sealing"
    | "done"
    | "failed";

export interface UploadItem {
    /** Local ID, also the upload's tus fingerprint. */
    id: string;
    /** The name it gets in MediaLit. */
    name: string;
    /** The name it was chosen with, before any ` (2)` for a taken name. */
    originalName?: string;
    /** Which copy of the name `name` is: 2 for `name (2).ext`. */
    copy?: number;
    /** The account it goes to (see `ownerOf`), set when it is added. It
     * runs only while that account is signed in, so a file chosen on one
     * server never goes to another. */
    owner?: string;
    /** Its folder in MediaLit, such as `/photos`. */
    folder: string;
    /** The file on the phone. */
    uri: string;
    size: number;
    mimeType: string;
    addedAt: number;
    state: UploadState;
    bytesUploaded: number;
    /** Reused when the upload resumes, so it continues the same tus upload. */
    signature?: string;
    /** Set once the bytes are all in MediaLit. */
    mediaId?: string;
    error?: string;
}

export type UploadAction =
    | { type: "add"; item: UploadItem }
    | { type: "start"; id: string }
    /** Stopped before it finished, as at sign-out: it waits to continue. */
    | { type: "stopped"; id: string }
    | { type: "signed"; id: string; signature: string }
    /** `bytesTotal` is what tus read from the file, which can differ from
     * the size the picker reported. */
    | {
          type: "progress";
          id: string;
          bytesUploaded: number;
          bytesTotal?: number;
      }
    | { type: "uploaded"; id: string; mediaId: string }
    | { type: "done"; id: string }
    | { type: "failed"; id: string; error: string; keepSignature: boolean }
    | { type: "retry"; id: string }
    /** The name was taken: start again, under `name`. */
    | { type: "renamed"; id: string; name: string; copy: number }
    | { type: "remove"; id: string };

/** The most items kept; the oldest finished ones go first. */
export const MAX_ITEMS = 50;

export function reduceUploads(
    items: UploadItem[],
    action: UploadAction,
): UploadItem[] {
    const update = (patch: (item: UploadItem) => Partial<UploadItem>) =>
        items.map((item) =>
            "id" in action && item.id === action.id
                ? { ...item, ...patch(item) }
                : item,
        );
    switch (action.type) {
        case "add":
            return trim([action.item, ...items]);
        case "start":
            return update((item) => ({
                state: item.mediaId ? "sealing" : "uploading",
                error: undefined,
            }));
        case "stopped":
            return update((item) =>
                item.state === "uploading" || item.state === "sealing"
                    ? { state: "queued" }
                    : {},
            );
        case "signed":
            return update(() => ({ signature: action.signature }));
        case "progress":
            return update((item) => {
                const size = action.bytesTotal || item.size;
                return {
                    size,
                    bytesUploaded: Math.min(action.bytesUploaded, size),
                };
            });
        case "uploaded":
            return update((item) => ({
                state: "sealing",
                mediaId: action.mediaId,
                bytesUploaded: item.size,
            }));
        case "done":
            return update(() => ({ state: "done", signature: undefined }));
        case "failed":
            return update((item) => ({
                state: "failed",
                error: action.error,
                signature: action.keepSignature ? item.signature : undefined,
            }));
        case "renamed":
            return update((item) => ({
                state: "queued",
                originalName: item.originalName ?? item.name,
                name: action.name,
                copy: action.copy,
                mediaId: undefined,
                bytesUploaded: 0,
                error: undefined,
            }));
        case "retry":
            return update(() => ({ state: "queued", error: undefined }));
        case "remove":
            return items.filter((item) => item.id !== action.id);
    }
}

/** After a restart, anything that was running starts again: tus resumes it
 * from where it stopped. */
export function afterRestart(items: UploadItem[]): UploadItem[] {
    return items.map((item) =>
        item.state === "uploading" || item.state === "sealing"
            ? { ...item, state: "queued" }
            : item,
    );
}

/** Who an upload belongs to: the account's server and email. */
export function ownerOf(account: { endpoint: string; email?: string }): string {
    return `${account.endpoint} ${account.email ?? ""}`;
}

/** Whether an item belongs to `owner`. Items saved before uploads had an
 * owner belong to whoever is signed in. */
export function belongsTo(item: UploadItem, owner: string): boolean {
    return (item.owner ?? owner) === owner;
}

/** The next item to run for `owner`, oldest first. One at a time, so a
 * phone on a slow connection finishes one file before starting the next. */
export function nextQueued(
    items: UploadItem[],
    owner: string,
): UploadItem | undefined {
    return items
        .filter((item) => item.state === "queued" && belongsTo(item, owner))
        .at(-1);
}

function trim(items: UploadItem[]): UploadItem[] {
    if (items.length <= MAX_ITEMS) return items;
    const removable = items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.state === "done")
        .map(({ index }) => index)
        .reverse()
        .slice(0, items.length - MAX_ITEMS);
    const drop = new Set(removable);
    return items.filter((_, index) => !drop.has(index));
}
