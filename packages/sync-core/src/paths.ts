/**
 * Paths, in the same shape on every OS: relative to the sync root, "/"
 * between segments, Unicode NFC. Files are matched across sides by
 * `pathKey`, because MediaLit compares paths ignoring case, and so do the
 * default file systems of Windows and macOS.
 */

/** The characters MediaLit rejects in a unique path, as Windows does. */
// eslint-disable-next-line no-control-regex
const INVALID_CHARS = /[<>:"|?*\\\u0000-\u001f\u007f]/;
const MAX_SEGMENT = 255;
const MAX_PATH = 1024;

export function nfc(value: string): string {
    return value.normalize("NFC");
}

export function pathKey(relPath: string): string {
    return nfc(relPath).toLowerCase();
}

/** The remote folder in MediaLit's shape: "/" or "/a/b", NFC. */
export function normalizeFolder(folder: string | null | undefined): string {
    const parts = nfc(folder ?? "")
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean);
    return "/" + parts.join("/");
}

/**
 * Why MediaLit cannot hold this path, or null when it can. Checks every
 * segment against the server's rules for unique paths.
 */
export function pathProblem(relPath: string, remoteRoot = "/"): string | null {
    const segments = relPath.split("/");
    for (const segment of segments) {
        if (!segment || segment === "." || segment === "..") {
            return 'The path has an empty, "." or ".." part';
        }
        if (INVALID_CHARS.test(segment)) {
            return `"${segment}" has a character MediaLit does not allow: < > : " | ? * or a control character`;
        }
        if (/[ .]$/.test(segment)) {
            return `"${segment}" ends with a space or a dot`;
        }
        if (segment.length > MAX_SEGMENT) {
            return `"${segment.slice(0, 40)}…" is longer than ${MAX_SEGMENT} characters`;
        }
    }
    const full = joinRemote(normalizeFolder(remoteRoot), relPath);
    if (full.length > MAX_PATH) {
        return `The path is longer than ${MAX_PATH} characters`;
    }
    return null;
}

function joinRemote(folder: string, relPath: string): string {
    return folder === "/" ? `/${relPath}` : `${folder}/${relPath}`;
}

/** Where a local path lives in MediaLit: its group (folder) and name. */
export function toRemote(
    relPath: string,
    remoteRoot = "/",
): { group: string; name: string } {
    const root = normalizeFolder(remoteRoot);
    const rel = nfc(relPath);
    const slash = rel.lastIndexOf("/");
    const dir = slash === -1 ? "" : rel.slice(0, slash);
    const name = slash === -1 ? rel : rel.slice(slash + 1);
    const group = dir ? normalizeFolder(joinRemote(root, dir)) : root;
    return { group, name };
}

/**
 * The local path of a file in MediaLit, or null when it is outside the
 * synced folder.
 */
export function toLocal(
    group: string | null | undefined,
    name: string,
    remoteRoot = "/",
): string | null {
    const root = normalizeFolder(remoteRoot);
    const folder = normalizeFolder(group);
    let dir: string;
    if (root === "/") {
        dir = folder.slice(1);
    } else if (folder.toLowerCase() === root.toLowerCase()) {
        dir = "";
    } else if (folder.toLowerCase().startsWith(root.toLowerCase() + "/")) {
        dir = folder.slice(root.length + 1);
    } else {
        return null;
    }
    const fileName = nfc(name);
    return dir ? `${dir}/${fileName}` : fileName;
}

/**
 * The name for the local copy when both sides changed a file:
 * "photo (conflict, Laptop, 2026-12-12 1530).jpg".
 */
export function conflictPath(
    relPath: string,
    device: string,
    when: Date,
): string {
    const slash = relPath.lastIndexOf("/");
    const dir = slash === -1 ? "" : relPath.slice(0, slash + 1);
    const name = relPath.slice(slash + 1);
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}${pad(when.getMinutes())}`;
    const safeDevice =
        // eslint-disable-next-line no-control-regex
        device.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "-").trim() ||
        "this device";
    return `${dir}${stem} (conflict, ${safeDevice}, ${stamp})${ext}`;
}

/**
 * Temporary, system and partial files that are never synced, matched
 * against each part of a path. A pattern with "/" is matched against the
 * whole relative path instead.
 */
export const DEFAULT_IGNORES = [
    "~$*",
    ".~lock.*",
    "~*.tmp",
    "*.tmp",
    "*.crdownload",
    "*.part",
    "*.partial",
    "*.swp",
    ".DS_Store",
    "._*",
    "Thumbs.db",
    "desktop.ini",
    "$RECYCLE.BIN",
    "System Volume Information",
    ".Trashes",
    ".Spotlight-V100",
    ".fseventsd",
    ".medialit-*",
];

function globToRegExp(glob: string): RegExp {
    let source = "";
    for (let i = 0; i < glob.length; i++) {
        const char = glob[i];
        if (char === "*") {
            if (glob[i + 1] === "*") {
                source += ".*";
                i++;
            } else {
                source += "[^/]*";
            }
        } else if (char === "?") {
            source += "[^/]";
        } else {
            source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${source}$`, "i");
}

export function createIgnore(
    patterns: string[] = [],
): (relPath: string) => boolean {
    const all = [...DEFAULT_IGNORES, ...patterns];
    const segmentRules = all.filter((p) => !p.includes("/")).map(globToRegExp);
    const pathRules = all
        .filter((p) => p.includes("/"))
        .map((p) => globToRegExp(p.replace(/^\/+/, "")));
    return (relPath) => {
        if (pathRules.some((rule) => rule.test(relPath))) return true;
        return relPath
            .split("/")
            .some((segment) => segmentRules.some((rule) => rule.test(segment)));
    };
}
