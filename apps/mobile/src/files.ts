/** Files the folder screens have listed, so a preview opens at once with
 * the name and thumbnail it already has. */
import type { FileEntry } from "./api";

const files = new Map<string, FileEntry>();

export function rememberFile(entry: FileEntry): void {
    files.set(entry.mediaId, entry);
}

export function rememberedFile(mediaId: string): FileEntry | undefined {
    return files.get(mediaId);
}
