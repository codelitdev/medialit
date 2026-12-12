import { describe, expect, test } from "bun:test";
import {
    appVersions,
    manifest,
    platformOf,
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
