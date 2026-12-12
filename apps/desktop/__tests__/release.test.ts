import { describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    appVersions,
    manifest,
    platformOf,
    syncVersions,
    versionFromTag,
} from "../scripts/release";

describe("desktop release helpers", () => {
    test("reads the version from a desktop tag only", () => {
        expect(versionFromTag("desktop-v0.2.0")).toBe("0.2.0");
        expect(versionFromTag("desktop-v1.0.0-beta.1")).toBe("1.0.0-beta.1");
        expect(() => versionFromTag("@medialit/cli@0.5.0")).toThrow();
        expect(() => versionFromTag("desktop-0.2.0")).toThrow();
    });

    test("the app's three version fields agree", async () => {
        const versions = Object.values(await appVersions());
        expect(new Set(versions).size).toBe(1);
    });

    test("sync-version copies package.json's version into the Tauri and Cargo files", async () => {
        const dir = await mkdtemp(join(tmpdir(), "desktop-version-"));
        try {
            const app = join(import.meta.dir, "..");
            await cp(join(app, "package.json"), join(dir, "package.json"));
            for (const file of [
                "tauri.conf.json",
                "Cargo.toml",
                "Cargo.lock",
            ]) {
                await cp(
                    join(app, "src-tauri", file),
                    join(dir, "src-tauri", file),
                );
            }
            const pkg = JSON.parse(
                await readFile(join(dir, "package.json"), "utf8"),
            );
            pkg.version = "9.8.7";
            await writeFile(join(dir, "package.json"), JSON.stringify(pkg));

            expect(await syncVersions(dir)).toBe("9.8.7");
            const conf = JSON.parse(
                await readFile(join(dir, "src-tauri/tauri.conf.json"), "utf8"),
            );
            expect(conf.version).toBe("9.8.7");
            const cargo = await readFile(
                join(dir, "src-tauri/Cargo.toml"),
                "utf8",
            );
            expect(cargo).toMatch(/^version = "9\.8\.7"$/m);
            const lock = await readFile(
                join(dir, "src-tauri/Cargo.lock"),
                "utf8",
            );
            expect(lock).toMatch(
                /name = "medialit-desktop"\r?\nversion = "9\.8\.7"/,
            );
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("maps installers to updater platforms", () => {
        expect(platformOf("MediaLit_0.2.0_x64-setup.exe")).toBe(
            "windows-x86_64",
        );
        expect(platformOf("MediaLit_aarch64.app.tar.gz")).toBe(
            "darwin-aarch64",
        );
        expect(platformOf("MediaLit_0.2.0_x64-setup.exe.sig")).toBeNull();
        expect(platformOf("MediaLit_0.2.0_aarch64.dmg")).toBeNull();
    });

    test("builds latest.json pointing at the tag's release", () => {
        const result = manifest(
            [
                { name: "MediaLit_0.2.0_x64-setup.exe", signature: "c2ln\n" },
                { name: "MediaLit_0.2.0_aarch64.dmg", signature: "x" },
            ],
            "desktop-v0.2.0",
            "codelitdev/medialit",
            new Date("2027-01-02T03:04:05Z"),
        );
        expect(result).toEqual({
            version: "0.2.0",
            notes: "https://github.com/codelitdev/medialit/releases/tag/desktop-v0.2.0",
            pub_date: "2027-01-02T03:04:05.000Z",
            platforms: {
                "windows-x86_64": {
                    signature: "c2ln",
                    url: "https://github.com/codelitdev/medialit/releases/download/desktop-v0.2.0/MediaLit_0.2.0_x64-setup.exe",
                },
            },
        });
        expect(() => manifest([], "desktop-v0.2.0", "a/b")).toThrow();
    });
});
