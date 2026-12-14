/**
 * What an uploaded file is called in MediaLit.
 *
 * A file keeps its own name. The API refuses a name it can't store on every
 * client (`apps/api/src/media/media-path.ts`), so those characters are
 * replaced first. A name already taken in the folder is refused with 409;
 * the upload then tries `name (2).ext`, `name (3).ext` and so on.
 */

const MIME_EXTENSIONS: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/heic": "heic",
    "image/heif": "heif",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "video/quicktime": "mov",
    "video/mp4": "mp4",
    "video/x-m4v": "m4v",
    "video/3gpp": "3gp",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/wav": "wav",
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/csv": "csv",
    "text/markdown": "md",
};

const EXTENSION_MIMES: Record<string, string> = Object.fromEntries(
    Object.entries(MIME_EXTENSIONS).map(([mime, ext]) => [ext, mime]),
);
EXTENSION_MIMES.jpeg = "image/jpeg";

/** What a name can't hold: `/`, `\\`, what Windows refuses, and control
 * characters. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\\/<>:"|?*\u0000-\u001f\u007f]/g;

/** What the API allows in a name, at most. */
const MAX_NAME_LENGTH = 255;

const pad = (n: number) => String(n).padStart(2, "0");

/** The extension, lowercase and without the dot, or "" when it has none. */
export function extensionOf(fileName: string): string {
    // At least one letter, so `14.22.33` in a name isn't an extension.
    const match = /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1];
    return match && /[A-Za-z]/.test(match) ? match.toLowerCase() : "";
}

/** The file's MIME type: what the picker said, else from its extension. */
export function mimeTypeOf(
    fileName: string,
    reported: string | null | undefined,
): string {
    if (reported && reported !== "application/octet-stream") return reported;
    return EXTENSION_MIMES[extensionOf(fileName)] ?? "application/octet-stream";
}

/**
 * A name the API accepts: `/ \ < > : " | ? *` and control characters become
 * `-`, a trailing space or dot is dropped, and a long name is shortened,
 * keeping its extension. A file without a usable name gets one from `date`,
 * such as `Photo 2026-12-13 14.22.33.jpg`.
 */
export function cleanName(
    fileName: string | null | undefined,
    mimeType: string | null | undefined,
    date: Date,
): string {
    let name = (fileName ?? "")
        .normalize("NFC")
        .replace(FORBIDDEN, "-")
        .trim()
        .replace(/[ .]+$/, "");
    if (!name || name === "-" || /^\.+$/.test(name)) {
        name = fallbackName(mimeType, date);
    }
    if (!extensionOf(name)) {
        const ext = MIME_EXTENSIONS[(mimeType ?? "").toLowerCase()];
        if (ext) name = `${name}.${ext}`;
    }
    if (name.length > MAX_NAME_LENGTH) {
        const ext = extensionOf(name);
        const tail = ext ? `.${ext}` : "";
        name = name.slice(0, MAX_NAME_LENGTH - tail.length).trimEnd() + tail;
    }
    return name;
}

function fallbackName(mimeType: string | null | undefined, date: Date): string {
    const kind = mimeType?.startsWith("image/")
        ? "Photo"
        : mimeType?.startsWith("video/")
          ? "Video"
          : "File";
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;
    return `${kind} ${day} ${time}`;
}

/**
 * Android's photo picker hides a file's real name and gives its number in
 * the phone's media store instead, such as `1000000020.mp4`. That says
 * nothing to a person, so such a name counts as no name and the file is
 * named from the date instead.
 */
export function pickerName(
    fileName: string | null | undefined,
    android: boolean,
): string | null | undefined {
    if (android && fileName && /^\d+\.[A-Za-z0-9]+$/.test(fileName)) {
        return null;
    }
    return fileName;
}

/** `IMG_1234.jpg` as copy `n`: `IMG_1234 (n).jpg`. */
export function numberedName(fileName: string, n: number): string {
    const ext = extensionOf(fileName);
    const base = ext ? fileName.slice(0, -(ext.length + 1)) : fileName;
    const stem = base.replace(/ \(\d+\)$/, "");
    return ext ? `${stem} (${n}).${ext}` : `${stem} (${n})`;
}

/** The parent of `/photos/2026` is `/photos`; of `/photos`, `/`. */
export function parentFolder(folder: string): string {
    const parts = folder.split("/").filter(Boolean);
    return `/${parts.slice(0, -1).join("/")}`;
}

/** The folder's own name, or `All files` at the top. */
export function folderTitle(folder: string): string {
    return folder.split("/").filter(Boolean).at(-1) ?? "All files";
}
