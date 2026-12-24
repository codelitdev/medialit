import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
    copyFile,
    mkdir,
    readdir,
    rename,
    stat,
    unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { nfc } from "./paths";

export interface LocalFile {
    /** Relative path, "/" separated, NFC: the path both sides agree on. */
    path: string;
    /** Relative path as named on disk, which may be NFD on macOS. */
    diskPath: string;
    size: number;
    mtimeMs: number;
}

export interface ScanResult {
    files: LocalFile[];
    /** Folders and files that could not be read. */
    errors: { path: string; message: string }[];
}

/** Every regular file under `root`, skipping ignored paths and links. */
export async function scanFolder(
    root: string,
    ignored: (relPath: string) => boolean,
): Promise<ScanResult> {
    const files: LocalFile[] = [];
    const errors: ScanResult["errors"] = [];

    async function walk(diskDir: string): Promise<void> {
        let entries;
        try {
            entries = await readdir(join(root, diskDir), {
                withFileTypes: true,
            });
        } catch (error) {
            if (diskDir)
                errors.push({ path: nfc(diskDir), message: message(error) });
            else throw error;
            return;
        }
        for (const entry of entries) {
            const diskPath = diskDir ? `${diskDir}/${entry.name}` : entry.name;
            const path = nfc(diskPath);
            if (ignored(path)) continue;
            if (entry.isDirectory()) {
                await walk(diskPath);
            } else if (entry.isFile()) {
                try {
                    const info = await stat(join(root, diskPath));
                    files.push({
                        path,
                        diskPath,
                        size: info.size,
                        mtimeMs: info.mtimeMs,
                    });
                } catch (error) {
                    // Deleted between readdir and stat: the next scan sees it gone.
                    if (code(error) !== "ENOENT") {
                        errors.push({ path, message: message(error) });
                    }
                }
            }
        }
    }

    await walk("");
    return { files, errors };
}

export async function hashFile(file: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
}

/** The absolute path of a relative "/" path, guaranteed to stay under
 * `root`. Throws when the parts would escape it (e.g. a `..` segment, or a
 * backslash that Windows treats as a separator). */
export function absolute(root: string, relPath: string): string {
    const abs = join(root, ...relPath.split("/"));
    const rel = relative(root, abs);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
        throw new Error(`Path escapes the sync root: ${relPath}`);
    }
    return abs;
}

/**
 * Writes `body` next to `target`, checks its hash, then renames it into
 * place, so a reader never sees half a file. Returns the file's hash, size
 * and mtime.
 */
export async function writeAtomically(
    target: string,
    body: AsyncIterable<Uint8Array>,
    expectedSha256: string | null,
    onBytes?: (bytes: number) => void,
    beforeRename?: () => Promise<void>,
): Promise<{ sha256: string; size: number; mtimeMs: number }> {
    await mkdir(dirname(target), { recursive: true });
    const temp = join(
        dirname(target),
        `.medialit-partial-${randomBytes(6).toString("hex")}`,
    );
    const hash = createHash("sha256");
    let size = 0;
    try {
        const out = createWriteStream(temp);
        try {
            for await (const chunk of body) {
                hash.update(chunk);
                size += chunk.byteLength;
                onBytes?.(chunk.byteLength);
                if (!out.write(chunk)) {
                    await new Promise<void>((resolve, reject) => {
                        out.once("drain", resolve);
                        out.once("error", reject);
                    });
                }
            }
        } finally {
            await new Promise<void>((resolve, reject) =>
                out.end((error?: Error | null) =>
                    error ? reject(error) : resolve(),
                ),
            );
        }
        const sha256 = hash.digest("hex");
        if (expectedSha256 && sha256 !== expectedSha256) {
            throw new Error(
                `The download's SHA-256 is ${sha256}, but MediaLit has ${expectedSha256}`,
            );
        }
        await beforeRename?.();
        await rename(temp, target);
        const info = await stat(target);
        return { sha256, size, mtimeMs: info.mtimeMs };
    } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
    }
}

/** Renames a file, making its folder. Falls back to copy and delete across
 * drives. */
export async function moveFile(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true });
    try {
        await rename(from, to);
    } catch (error) {
        if (code(error) !== "EXDEV") throw error;
        await copyFile(from, to);
        await unlink(from);
    }
}

/**
 * Renames to a path that differs only in case. Windows and macOS ignore
 * case, so a direct rename can be a no-op; go through a temporary name.
 */
export async function renameCase(from: string, to: string): Promise<void> {
    const temp = `${from}.medialit-case-${randomBytes(4).toString("hex")}`;
    await rename(from, temp);
    await rename(temp, to);
}

export async function fileExists(file: string): Promise<boolean> {
    try {
        return (await stat(file)).isFile();
    } catch {
        return false;
    }
}

export function toSystemPath(relPath: string): string {
    return relPath.split("/").join(sep);
}

export function code(error: unknown): string | undefined {
    return (error as { code?: string } | null)?.code;
}

export function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
