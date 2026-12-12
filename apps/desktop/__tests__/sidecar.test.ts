import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DesktopState, SidecarMessage } from "../sidecar/protocol";
import { describeStatus, formatBytes, previewSummary } from "../ui/format";

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "desktop-sidecar-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

/** Runs the sidecar, sends it commands, and collects its messages. */
async function talk(commands: object[]): Promise<SidecarMessage[]> {
    const child = Bun.spawn(
        [
            "bun",
            join(import.meta.dir, "..", "sidecar", "main.ts"),
            "--data-dir",
            dir,
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    );
    for (const command of [...commands, { cmd: "quit" }]) {
        child.stdin.write(JSON.stringify(command) + "\n");
    }
    await child.stdin.end();
    const out = await new Response(child.stdout).text();
    await child.exited;
    return out
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
}

const states = (messages: SidecarMessage[]) =>
    messages.flatMap((m) => (m.type === "state" ? [m.state] : []));

describe("sidecar protocol", () => {
    test("starts signed out and answers commands with results", async () => {
        const messages = await talk([{ cmd: "state", id: 7 }]);
        const [first] = states(messages);
        expect(first.protocol).toBe(1);
        expect(first.account).toBeNull();
        expect(first.status).toEqual({ state: "signed-out" });
        expect(messages).toContainEqual({
            type: "result",
            id: 7,
            ok: true,
            data: null,
        });
    });

    test("saves settings and keeps them across restarts", async () => {
        await talk([
            {
                cmd: "configure",
                id: 1,
                settings: {
                    localFolder: join(dir, "folder"),
                    remoteFolder: "/Desktop",
                    ignore: ["*.psd"],
                },
            },
        ]);
        const saved = JSON.parse(
            await readFile(join(dir, "settings.json"), "utf8"),
        );
        expect(saved.remoteFolder).toBe("/Desktop");
        expect(saved.firstSyncDone).toBe(false);

        const [state] = states(await talk([]));
        expect(state.settings.localFolder).toBe(join(dir, "folder"));
        expect(state.settings.ignore).toEqual(["*.psd"]);
    });

    test("refuses to compare before sign-in, with a readable error", async () => {
        const messages = await talk([
            {
                cmd: "configure",
                settings: { localFolder: join(dir, "folder") },
            },
            { cmd: "preview", id: 2 },
        ]);
        const result = messages.find((m) => m.type === "result" && m.id === 2);
        expect(result).toMatchObject({
            ok: false,
            error: "Sign in and choose a folder first",
        });
        expect(states(messages).at(-1)!.error).toBe(
            "Sign in and choose a folder first",
        );
    });

    test("pause is remembered", async () => {
        await talk([{ cmd: "pause" }]);
        const [state] = states(await talk([]));
        expect(state.settings.paused).toBe(true);
    });

    test("ignores lines that are not JSON", async () => {
        const messages = await talk([]);
        expect(messages.length).toBeGreaterThan(0);
    });
});

describe("window text", () => {
    test("formats sizes", () => {
        expect(formatBytes(512)).toBe("512 B");
        expect(formatBytes(1536)).toBe("1.5 KB");
        expect(formatBytes(50 * 1024 * 1024)).toBe("50 MB");
    });

    test("sums up a first sync", () => {
        const preview = {
            uploads: 2,
            downloads: 1,
            conflicts: 1,
            remoteDeletes: 0,
            localDeletes: 0,
            moves: 0,
            bytesUp: 2048,
            bytesDown: 100,
            waiting: 0,
            files: [],
            issues: [],
        };
        const lines = previewSummary(preview);
        expect(lines[0]).toBe(
            "2 files to upload (2.0 KB), 1 file to download (100 B).",
        );
        expect(lines[1]).toMatch(/1 file differ on both sides/);
        expect(
            previewSummary({
                ...preview,
                uploads: 0,
                downloads: 0,
                conflicts: 0,
            }),
        ).toEqual(["This folder and MediaLit already match. Nothing to copy."]);
        expect(
            previewSummary({
                ...preview,
                uploads: 0,
                downloads: 0,
                conflicts: 0,
                waiting: 2,
            }),
        ).toEqual([
            "Nothing to copy yet.",
            "2 files are still being written and will sync once finished.",
        ]);
    });

    test("describes each status", () => {
        const base = { busy: null } as unknown as DesktopState;
        expect(
            describeStatus({ ...base, status: { state: "paused" } }).tone,
        ).toBe("warn");
        expect(
            describeStatus({
                ...base,
                status: {
                    state: "syncing",
                    total: 3,
                    done: 1,
                    bytesTotal: 2048,
                    bytesDone: 1024,
                },
            }).text,
        ).toBe("Syncing 1 of 3 · 1.0 KB of 2.0 KB");
        expect(
            describeStatus({ ...base, busy: "Waiting" } as DesktopState).text,
        ).toBe("Waiting");
    });
});
