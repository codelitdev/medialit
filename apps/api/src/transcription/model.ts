/**
 * The faster-whisper model, downloaded when the transcription worker starts
 * instead of baked into the image, so the image stays small and builds don't
 * download 1.5 GB. The model is pinned to a repository and a commit and goes
 * into a cache directory, which should be a persistent volume: the download
 * happens once per model, and later starts find it there and run offline.
 *
 * Setting TRANSCRIBE_MODEL_DIR to a model you provide turns the download off.
 */
import { randomUUID } from "node:crypto";
import {
    access,
    mkdir,
    readdir,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import path from "node:path";
import { runLimited } from "@medialit/images";

export const DEFAULT_MODEL_REPO = "dropbox-dash/faster-whisper-large-v3-turbo";
export const DEFAULT_MODEL_REVISION =
    "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf";
export const DEFAULT_MODEL_CACHE_DIR = "/var/lib/medialit/models";
const DEFAULT_DOWNLOAD_SCRIPT = "/opt/transcribe/download_model.py";
const DEFAULT_PYTHON = "/opt/transcribe/venv/bin/python";
/** Written last, so a directory without it is an unfinished download. */
const COMPLETE_MARKER = ".complete";
const DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000;

const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;

export type ModelSource = {
    /** A Hugging Face repository, e.g. `Systran/faster-whisper-tiny`. */
    repo: string;
    /** The commit to download. Pinned, so every worker gets the same files. */
    revision: string;
    cacheDir: string;
    python: string;
    downloadScript: string;
};

/** Where a model is kept in the cache: one directory per repository and
 * commit, so changing the pin downloads the new one next to the old. */
export function modelDirFor(
    source: Pick<ModelSource, "cacheDir" | "repo" | "revision">,
): string {
    return path.join(
        source.cacheDir,
        `${source.repo.replace("/", "--")}@${source.revision}`,
    );
}

/** Null when TRANSCRIBE_MODEL_DIR points at a model provided some other way. */
export function modelSourceFromEnv(
    env: NodeJS.ProcessEnv = process.env,
): ModelSource | null {
    if (env.TRANSCRIBE_MODEL_DIR) return null;
    const repo = env.TRANSCRIBE_MODEL_REPO || DEFAULT_MODEL_REPO;
    const revision = env.TRANSCRIBE_MODEL_REVISION || DEFAULT_MODEL_REVISION;
    if (!REPO_PATTERN.test(repo)) {
        throw new Error(
            `TRANSCRIBE_MODEL_REPO must be a Hugging Face repository like owner/name, not ${JSON.stringify(repo)}`,
        );
    }
    if (!REVISION_PATTERN.test(revision)) {
        throw new Error(
            "TRANSCRIBE_MODEL_REVISION must be a full 40-character commit hash, so every worker gets the same model",
        );
    }
    return {
        repo,
        revision,
        cacheDir: env.TRANSCRIBE_MODEL_CACHE_DIR || DEFAULT_MODEL_CACHE_DIR,
        python: env.TRANSCRIBE_PYTHON || DEFAULT_PYTHON,
        downloadScript:
            env.TRANSCRIBE_DOWNLOAD_SCRIPT || DEFAULT_DOWNLOAD_SCRIPT,
    };
}

async function exists(file: string): Promise<boolean> {
    try {
        await access(file);
        return true;
    } catch {
        return false;
    }
}

/** Removes downloads a killed worker left behind. Only old ones: a younger
 * one may belong to another worker on the same volume that is still
 * downloading. */
async function removeAbandonedDownloads(cacheDir: string, name: string) {
    const now = Date.now();
    for (const entry of await readdir(cacheDir)) {
        if (!entry.startsWith(`${name}.partial-`)) continue;
        const file = path.join(cacheDir, entry);
        try {
            if (now - (await stat(file)).mtimeMs > DOWNLOAD_TIMEOUT_MS) {
                await rm(file, { recursive: true, force: true });
            }
        } catch {
            // Removed by another worker meanwhile.
        }
    }
}

export type EnsureModelResult = { dir: string; downloaded: boolean };

/**
 * Makes sure the model is in the cache and returns its directory. Downloads
 * into a temporary directory next to it and renames that into place, so a
 * download that dies halfway is never mistaken for the model.
 */
export async function ensureModel(
    source: ModelSource,
    run: typeof runLimited = runLimited,
): Promise<EnsureModelResult> {
    const dir = modelDirFor(source);
    if (await exists(path.join(dir, COMPLETE_MARKER))) {
        return { dir, downloaded: false };
    }
    await mkdir(source.cacheDir, { recursive: true });
    await removeAbandonedDownloads(source.cacheDir, path.basename(dir));
    const partial = `${dir}.partial-${randomUUID()}`;
    try {
        await run(
            source.python,
            [
                "-I",
                source.downloadScript,
                source.repo,
                source.revision,
                partial,
            ],
            { timeoutMs: DOWNLOAD_TIMEOUT_MS },
        );
        await writeFile(
            path.join(partial, COMPLETE_MARKER),
            `${source.repo}@${source.revision}\n`,
        );
        // Another worker on the same volume finished meanwhile.
        if (await exists(path.join(dir, COMPLETE_MARKER))) {
            return { dir, downloaded: true };
        }
        // Left by an older download that stopped before it was marked
        // complete.
        await rm(dir, { recursive: true, force: true });
        try {
            await rename(partial, dir);
        } catch (err) {
            // Another worker on the same volume finished first.
            if (!(await exists(path.join(dir, COMPLETE_MARKER)))) throw err;
        }
        return { dir, downloaded: true };
    } finally {
        await rm(partial, { recursive: true, force: true });
    }
}
