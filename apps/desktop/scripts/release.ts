/**
 * Helpers for the desktop release workflow (.github/workflows/desktop-release.yml).
 *
 *   bun scripts/release.ts check-version desktop-v0.2.0
 *       Fails unless the tag matches the version in tauri.conf.json,
 *       Cargo.toml and package.json.
 *   bun scripts/release.ts sync-version
 *       Copies the version in package.json, which Changesets bumps, into
 *       tauri.conf.json, Cargo.toml and Cargo.lock. The root ci:version
 *       script runs it after `changeset version`.
 *   bun scripts/release.ts manifest <dir> <tag> <repo>
 *       Prints latest.json, the manifest the app's updater reads, for the
 *       installers and signatures in <dir>.
 *
 * Each release is a GitHub release named after its tag. latest.json is kept
 * on a release named `desktop-latest`, at a URL that never changes, because
 * the repository's "latest release" is whichever package shipped last.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

export async function appVersions(): Promise<Record<string, string>> {
    const conf = JSON.parse(
        await readFile(join(root, "src-tauri/tauri.conf.json"), "utf8"),
    );
    const cargo = await readFile(join(root, "src-tauri/Cargo.toml"), "utf8");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    return {
        "tauri.conf.json": conf.version,
        "Cargo.toml": /^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? "",
        "package.json": pkg.version,
    };
}

/** Sets the app's version in tauri.conf.json, Cargo.toml and Cargo.lock to package.json's. */
export async function syncVersions(dir = root): Promise<string> {
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    const version: string = pkg.version;
    const confPath = join(dir, "src-tauri/tauri.conf.json");
    const conf = await readFile(confPath, "utf8");
    await writeFile(
        confPath,
        conf.replace(/("version"\s*:\s*")[^"]*"/, `$1${version}"`),
    );
    const cargoPath = join(dir, "src-tauri/Cargo.toml");
    const cargo = await readFile(cargoPath, "utf8");
    await writeFile(
        cargoPath,
        cargo.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`),
    );
    const lockPath = join(dir, "src-tauri/Cargo.lock");
    const lock = await readFile(lockPath, "utf8");
    await writeFile(
        lockPath,
        lock.replace(
            /(name = "medialit-desktop"\r?\nversion = ")[^"]*"/,
            `$1${version}"`,
        ),
    );
    return version;
}

export function versionFromTag(tag: string): string {
    const match = /^desktop-v(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(tag);
    if (!match) {
        throw new Error(`${tag} is not a desktop release tag (desktop-v1.2.3)`);
    }
    return match[1];
}

/** Which updater platforms an installer or update package serves, by its file name. */
export function platformsOf(file: string): string[] {
    if (/_x64-setup\.exe$/.test(file)) return ["windows-x86_64"];
    if (/_arm64-setup\.exe$/.test(file)) return ["windows-aarch64"];
    if (/_aarch64\.app\.tar\.gz$/.test(file)) return ["darwin-aarch64"];
    if (/_x64\.app\.tar\.gz$/.test(file)) return ["darwin-x86_64"];
    // One app for Apple silicon and Intel.
    if (/_universal\.app\.tar\.gz$/.test(file)) {
        return ["darwin-aarch64", "darwin-x86_64"];
    }
    return [];
}

export interface Manifest {
    version: string;
    notes: string;
    pub_date: string;
    platforms: Record<string, { signature: string; url: string }>;
}

export function manifest(
    files: { name: string; signature: string }[],
    tag: string,
    repo: string,
    now = new Date(),
): Manifest {
    const platforms: Manifest["platforms"] = {};
    for (const { name, signature } of files) {
        for (const platform of platformsOf(name)) {
            if (platforms[platform]) {
                throw new Error(`Two installers for ${platform}`);
            }
            platforms[platform] = {
                signature: signature.trim(),
                url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`,
            };
        }
    }
    if (!Object.keys(platforms).length) {
        throw new Error("No installers with signatures found");
    }
    return {
        version: versionFromTag(tag),
        notes: `https://github.com/${repo}/releases/tag/${tag}`,
        pub_date: now.toISOString(),
        platforms,
    };
}

async function main(args: string[]): Promise<void> {
    const [command, ...rest] = args;
    if (command === "check-version") {
        const version = versionFromTag(rest[0] ?? "");
        const versions = await appVersions();
        const wrong = Object.entries(versions).filter(([, v]) => v !== version);
        if (wrong.length) {
            throw new Error(
                `The tag says ${version}, but ` +
                    wrong.map(([file, v]) => `${file} says ${v}`).join(", "),
            );
        }
        console.log(`Releasing MediaLit desktop ${version}`);
    } else if (command === "sync-version") {
        console.log(`Desktop app version: ${await syncVersions()}`);
    } else if (command === "manifest") {
        const [dir, tag, repo] = rest;
        const names = await readdir(dir);
        const files = await Promise.all(
            names
                .filter((name) => names.includes(`${name}.sig`))
                .map(async (name) => ({
                    name,
                    signature: await readFile(join(dir, `${name}.sig`), "utf8"),
                })),
        );
        console.log(JSON.stringify(manifest(files, tag, repo), null, 2));
    } else {
        throw new Error(
            "Usage: release.ts check-version <tag> | sync-version | manifest <dir> <tag> <repo>",
        );
    }
}

if (import.meta.main) {
    await main(process.argv.slice(2)).catch((error: Error) => {
        console.error(error.message);
        process.exit(1);
    });
}
