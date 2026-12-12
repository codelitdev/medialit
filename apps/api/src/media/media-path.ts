/**
 * Unique file paths (issue #306). A media's folder is its `group`, written
 * like `/photos/2026`, and its name is its `originalFileName`, so its path is
 * `/photos/2026/beach.jpg`.
 *
 * An upload into a folder group, one starting with `/` such as `/photos`,
 * always gets a unique path, and so does an upload sent with `uniquePath`:
 * its folder and name are checked and normalized, and it is refused when a
 * sealed file in the app already sits at that path. Uploads into a
 * free-text group such as `avatars`, or with no group, keep their group and
 * may share names, as before.
 *
 * Paths keep the case they were sent with but compare without it, as on
 * Windows and macOS: `/Photos/Beach.jpg` and `/photos/beach.jpg` are the
 * same path. Only sealed media holds a path; temporary uploads may share
 * one, and the seal that comes second is refused.
 */

export const MAX_PATH_LENGTH = 1024;
const MAX_SEGMENT_LENGTH = 255;

/** Characters Windows can't hold in a file or folder name. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"|?*\u0000-\u001f\u007f]/;

/** Another sealed media in the app already has this path (any case). */
export class PathTakenError extends Error {
    readonly status = 409;
    constructor(readonly path: string) {
        super(
            `A file already exists at path "${path}" in this app. Delete it first or upload to another path.`,
        );
        this.name = "PathTakenError";
    }
}

/** A folder or file name that can't be part of a unique path. */
export class InvalidPathError extends Error {
    readonly status = 400;
    constructor(message: string) {
        super(message);
        this.name = "InvalidPathError";
    }
}

function checkSegment(segment: string, what: string): void {
    if (segment === "." || segment === "..") {
        throw new InvalidPathError(`${what} must not be . or ..`);
    }
    if (FORBIDDEN.test(segment)) {
        throw new InvalidPathError(
            `${what} must not contain control characters or any of < > : " | ? *`,
        );
    }
    if (/[ .]$/.test(segment)) {
        throw new InvalidPathError(
            `${what} must not end with a space or a dot`,
        );
    }
    if (segment.length > MAX_SEGMENT_LENGTH) {
        throw new InvalidPathError(
            `${what} must be at most ${MAX_SEGMENT_LENGTH} characters`,
        );
    }
}

/** Backslashes become slashes, repeated slashes collapse, a leading slash
 * is added and a trailing one dropped. NFC, so the same name typed on macOS
 * and Windows matches. No group is the root, `/`. */
function tidyFolder(input: string | undefined | null): string {
    const parts = (input ?? "")
        .normalize("NFC")
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean);
    return `/${parts.join("/")}`;
}

/** The folder a unique-path upload goes in, from its group. Throws
 * InvalidPathError for a folder that can't be written on every client. */
export function normalizeFolder(group: string | undefined | null): string {
    const folder = tidyFolder(group);
    for (const segment of folder.split("/").filter(Boolean)) {
        checkSegment(segment, "Each folder in group");
    }
    return folder;
}

/** The file name of a unique-path upload. Throws InvalidPathError for a
 * name that can't be written on every client. */
export function normalizeFileName(fileName: string): string {
    const name = fileName.normalize("NFC");
    if (!name) throw new InvalidPathError("The file name must not be empty");
    if (/[\\/]/.test(name)) {
        throw new InvalidPathError("The file name must not contain / or \\");
    }
    checkSegment(name, "The file name");
    return name;
}

/** `/photos` + `beach.jpg` is `/photos/beach.jpg`. */
export function joinPath(folder: string, fileName: string): string {
    return folder === "/" ? `/${fileName}` : `${folder}/${fileName}`;
}

export interface UniqueLocation {
    /** Stored as the media's group. */
    folder: string;
    /** Stored as the media's originalFileName. */
    fileName: string;
    path: string;
}

/** Normalizes and checks a unique-path upload's folder and name. Throws
 * InvalidPathError when either can't be used. */
export function uniqueLocation(
    group: string | undefined | null,
    fileName: string,
): UniqueLocation {
    const folder = normalizeFolder(group);
    const name = normalizeFileName(fileName);
    const path = joinPath(folder, name);
    if (path.length > MAX_PATH_LENGTH) {
        throw new InvalidPathError(
            `The path must be at most ${MAX_PATH_LENGTH} characters`,
        );
    }
    return { folder, fileName: name, path };
}

/** A list's `folder` filter, tidied like a unique-path group but not
 * checked, since it only reads. */
export function normalizeFolderFilter(input: string): string {
    return tidyFolder(input);
}

/** True for a form field or tus metadata value that turns uniquePath on. */
export function isUniquePathFlag(value: unknown): boolean {
    return value === true || value === "true" || value === "1";
}

/** A group written as a folder, such as `/photos/2026` (or `\photos`).
 * Files in a folder group always hold a unique path; free-text groups such
 * as `avatars` or `acme.example.com` don't. */
export function isFolderGroup(group: unknown): boolean {
    return typeof group === "string" && /^[\\/]/.test(group);
}

/** Whether an upload keeps a unique path: it asked for one, or it goes into
 * a folder group. */
export function wantsUniquePath(flag: unknown, group: unknown): boolean {
    return isUniquePathFlag(flag) || isFolderGroup(group);
}
