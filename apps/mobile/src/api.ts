/** The MediaLit REST calls the app makes. Uploads follow `@medialit/sync-core`'s
 * `HttpRemote`. */
import { accessToken, signedInServer } from "./auth";

export class ApiError extends Error {
    constructor(
        message: string,
        /** 0 when MediaLit could not be reached. */
        readonly status: number,
    ) {
        super(message);
    }
}

async function request(
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> {
    const token = await accessToken();
    const server = await signedInServer();
    try {
        return await fetch(`${server}${path}`, {
            method,
            headers: {
                authorization: `Bearer ${token}`,
                ...(body === undefined
                    ? {}
                    : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new ApiError(
            "MediaLit can't be reached. Check the connection.",
            0,
        );
    }
}

async function check(response: Response): Promise<void> {
    if (response.ok) return;
    const text = await response.text().catch(() => "");
    let message = text;
    try {
        const parsed = JSON.parse(text);
        message = parsed.error || parsed.message || text;
    } catch {
        // Not JSON: keep the text.
    }
    throw new ApiError(
        message || `MediaLit responded with ${response.status}`,
        response.status,
    );
}

/** A signature for one upload into `folder`, valid for a day. */
export async function createSignature(folder: string): Promise<string> {
    const response = await request("POST", "/media/signature/create", {
        group: folder,
    });
    await check(response);
    const { signature } = (await response.json()) as { signature: string };
    return signature;
}

/** Keeps a finished upload, so it is no longer temporary. MediaLit then
 * makes its thumbnail and browser copy in the background. */
export async function seal(mediaId: string): Promise<void> {
    const path = `/media/seal/${encodeURIComponent(mediaId)}`;
    for (let attempt = 0; ; attempt++) {
        const response = await request("POST", path, {});
        if (response.status === 503 && attempt < 5) {
            const wait = Number(response.headers.get("retry-after")) || 1;
            await new Promise((resolve) => setTimeout(resolve, wait * 1000));
            continue;
        }
        await check(response);
        return;
    }
}

/** A folder inside the one being browsed. */
export interface FolderEntry {
    name: string;
    /** Pass as `folder` to look inside. */
    path: string;
    /** Files in it and the folders below it. */
    files: number;
    size: number;
}

/** A file, as the list returns it. */
export interface FileEntry {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    access: "public" | "private";
    thumbnail?: string;
    group?: string;
    createdAt: string;
}

/** One file with its own URL, which for a private file is temporary. The
 * API leaves out `createdAt` here; the listing has it. */
export interface FileDetails extends Omit<FileEntry, "createdAt"> {
    createdAt?: string;
    file?: string;
    processing?: { status: "pending" | "processing" | "ready" | "failed" };
}

/** The folders directly inside `folder`. */
export async function listFolders(folder: string): Promise<FolderEntry[]> {
    const response = await request("POST", "/media/folders", { folder });
    await check(response);
    const body = (await response.json()) as { folders: FolderEntry[] };
    return body.folders;
}

/** The files directly in `folder`, newest first, a page at a time. */
export async function listFiles(
    folder: string,
    page: number,
    limit: number,
): Promise<FileEntry[]> {
    const response = await request("POST", "/media/get", {
        folder,
        subfolders: false,
        page,
        limit,
    });
    await check(response);
    return (await response.json()) as FileEntry[];
}

export async function getFile(mediaId: string): Promise<FileDetails> {
    const response = await request(
        "POST",
        `/media/get/${encodeURIComponent(mediaId)}`,
        {},
    );
    await check(response);
    return (await response.json()) as FileDetails;
}

/** Moves a file to the app's Trash, from where it can be restored. */
export async function moveToTrash(mediaId: string): Promise<void> {
    const response = await request(
        "DELETE",
        `/media/delete/${encodeURIComponent(mediaId)}`,
    );
    await check(response);
}
