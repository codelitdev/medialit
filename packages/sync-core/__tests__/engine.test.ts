import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rename,
    rm,
    unlink,
    utimes,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SyncEngine, type SyncStatus } from "../src/engine";
import { FakeRemote } from "./fake-remote";

let dir: string;
let root: string;
let remote: FakeRemote;
let trashed: string[];
let engine: SyncEngine;
let writes = 0;

function makeEngine(
    options: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {},
) {
    return new SyncEngine({
        root,
        remote,
        indexFile: join(dir, "index.db"),
        scope: "test",
        deviceName: "Laptop",
        settleMs: 0,
        watch: false,
        moveToTrash: async (abs, rel) => {
            trashed.push(rel);
            await unlink(abs);
        },
        ...options,
    });
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sync-core-"));
    root = join(dir, "folder");
    await mkdir(root);
    remote = new FakeRemote();
    trashed = [];
    engine = makeEngine();
});

afterEach(async () => {
    await engine.stop();
    await rm(dir, { recursive: true, force: true });
});

async function write(rel: string, content: string) {
    const file = join(root, ...rel.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    // Make the edit visible even within the same millisecond as the last sync.
    const t = new Date(Date.now() - 10_000 - ++writes * 1000);
    await utimes(file, t, t);
}

async function read(rel: string) {
    return readFile(join(root, ...rel.split("/")), "utf8");
}

async function listLocal(sub = ""): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(join(root, sub), {
        withFileTypes: true,
    })) {
        const rel = sub ? `${sub}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...(await listLocal(rel)));
        else out.push(rel);
    }
    return out.sort();
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Every synced file has the same bytes on both sides. */
async function expectInSync() {
    const local = await listLocal();
    const server = remote
        .live()
        .map((m) =>
            m.group === "/" ? m.name : `${m.group.slice(1)}/${m.name}`,
        )
        .sort();
    expect(local).toEqual(server);
    for (const rel of local) {
        expect(remote.byPath(rel)!.sha256).toBe(hash(await read(rel)));
    }
}

describe("first sync", () => {
    test("uploads local files and downloads the server's", async () => {
        await write("a.txt", "local a");
        await write("photos/2026/b.txt", "local b");
        remote.put("docs/c.txt", "remote c");

        const result = await engine.syncOnce();

        expect(result.issues).toEqual([]);
        expect(await read("docs/c.txt")).toBe("remote c");
        expect(remote.byPath("photos/2026/b.txt")!.group).toBe("/photos/2026");
        await expectInSync();
    });

    test("adopts a file both sides already have, without transfers", async () => {
        await write("same.txt", "same");
        remote.put("same.txt", "same");
        remote.calls = [];
        await engine.syncOnce();
        expect(remote.calls.filter((c) => !c.startsWith("changes"))).toEqual(
            [],
        );
        await expectInSync();
    });

    test("a second round with no changes does nothing", async () => {
        await write("a.txt", "a");
        remote.put("b.txt", "b");
        await engine.syncOnce();
        remote.calls = [];
        const result = await engine.syncOnce();
        expect(result.activity).toEqual([]);
        expect(remote.calls.every((c) => c.startsWith("changes"))).toBe(true);
    });
});

describe("preview", () => {
    test("reports the first round without changing anything", async () => {
        await write("up.txt", "local");
        await write("both.txt", "mine");
        remote.put("down.txt", "remote!");
        remote.put("both.txt", "theirs");
        remote.calls = [];
        const preview = await engine.preview();
        expect(preview.uploads).toBe(1);
        expect(preview.downloads).toBe(1);
        expect(preview.conflicts).toBe(1);
        expect(preview.remoteDeletes + preview.localDeletes).toBe(0);
        expect(preview.bytesUp).toBe(5 + 4);
        expect(preview.bytesDown).toBe(7 + 6);
        expect(remote.calls.every((c) => c.startsWith("changes"))).toBe(true);
        expect(await listLocal()).toEqual(["both.txt", "up.txt"]);
        await engine.syncOnce();
        await expectInSync();
    });

    test("counts files still being written", async () => {
        engine = makeEngine({ settleMs: 60_000 });
        await writeFile(join(root, "growing.mp4"), "partial");
        const preview = await engine.preview();
        expect(preview.uploads).toBe(0);
        expect(preview.waiting).toBe(1);
    });
});

describe("edits", () => {
    test("a local edit replaces the file, keeping its ID", async () => {
        await write("a.txt", "v1");
        await engine.syncOnce();
        const id = remote.byPath("a.txt")!.mediaId;

        await write("a.txt", "v2");
        const result = await engine.syncOnce();

        expect(result.activity).toEqual([{ kind: "replace", path: "a.txt" }]);
        expect(remote.byPath("a.txt")!.mediaId).toBe(id);
        expect(remote.byPath("a.txt")!.version).toBe(2);
        await expectInSync();
    });

    test("a remote edit is downloaded", async () => {
        remote.put("a.txt", "v1");
        await engine.syncOnce();
        remote.put("a.txt", "v2");
        await engine.syncOnce();
        expect(await read("a.txt")).toBe("v2");
        await expectInSync();
    });
});

describe("moves", () => {
    test("a local move becomes a remote move, not a new upload", async () => {
        await write("a.txt", "content");
        await engine.syncOnce();
        const id = remote.byPath("a.txt")!.mediaId;

        await mkdir(join(root, "sub"));
        await rename(join(root, "a.txt"), join(root, "sub", "renamed.txt"));
        remote.calls = [];
        const result = await engine.syncOnce();

        expect(result.activity).toEqual([
            { kind: "move-remote", path: "sub/renamed.txt", from: "a.txt" },
        ]);
        expect(remote.byPath("sub/renamed.txt")!.mediaId).toBe(id);
        expect(remote.calls.some((c) => c.startsWith("upload"))).toBe(false);
        await expectInSync();
    });

    test("a remote move moves the local file", async () => {
        const m = remote.put("a.txt", "content");
        await engine.syncOnce();
        remote.rename(m.mediaId, "archive/a-old.txt");
        remote.calls = [];
        await engine.syncOnce();
        expect(existsSync(join(root, "a.txt"))).toBe(false);
        expect(await read("archive/a-old.txt")).toBe("content");
        expect(remote.calls.some((c) => c.startsWith("download"))).toBe(false);
        await expectInSync();
    });

    test("a case-only rename on the server renames the local file", async () => {
        const m = remote.put("photo.jpg", "x");
        await engine.syncOnce();
        remote.rename(m.mediaId, "Photo.jpg");
        await engine.syncOnce();
        expect(await listLocal()).toEqual(["Photo.jpg"]);
    });
});

describe("deletes", () => {
    test("a local delete moves the file to MediaLit's trash", async () => {
        await write("a.txt", "a");
        await engine.syncOnce();
        const id = remote.byPath("a.txt")!.mediaId;
        await unlink(join(root, "a.txt"));
        await engine.syncOnce();
        expect(remote.media.get(id)!.trashed).toBe(true);
        await expectInSync();
    });

    test("a remote delete moves the local file to the OS trash", async () => {
        const m = remote.put("a.txt", "a");
        await engine.syncOnce();
        remote.remove(m.mediaId);
        await engine.syncOnce();
        expect(trashed).toEqual(["a.txt"]);
        await expectInSync();
    });

    test("a file restored from MediaLit's trash comes back", async () => {
        const m = remote.put("a.txt", "a");
        await engine.syncOnce();
        remote.remove(m.mediaId);
        await engine.syncOnce();
        remote.restore(m.mediaId);
        await engine.syncOnce();
        expect(await read("a.txt")).toBe("a");
        await expectInSync();
    });

    test("refuses to delete everything when the whole folder is gone", async () => {
        for (let i = 0; i < 6; i++) await write(`f${i}.txt`, `${i}`);
        await engine.syncOnce();
        for (let i = 0; i < 6; i++) await unlink(join(root, `f${i}.txt`));
        await expect(engine.syncOnce()).rejects.toThrow(
            /Every synced file is missing/,
        );
        expect(remote.live().length).toBe(6);
    });

    test("stops when the folder itself is missing", async () => {
        await write("a.txt", "a");
        await engine.syncOnce();
        await rm(root, { recursive: true });
        await expect(engine.syncOnce()).rejects.toThrow(
            /sync folder is missing/,
        );
        expect(remote.live().length).toBe(1);
    });
});

describe("conflicts", () => {
    test("both sides edited: keeps both copies", async () => {
        const m = remote.put("doc.txt", "base");
        await engine.syncOnce();
        await write("doc.txt", "mine");
        remote.put("doc.txt", "theirs");

        const result = await engine.syncOnce();

        expect(await read("doc.txt")).toBe("theirs");
        const copy = (await listLocal()).find((p) =>
            p.includes("(conflict, Laptop, "),
        );
        expect(copy).toMatch(
            /^doc \(conflict, Laptop, \d{4}-\d{2}-\d{2} \d{4}\)\.txt$/,
        );
        expect(await read(copy!)).toBe("mine");
        expect(remote.byPath("doc.txt")!.mediaId).toBe(m.mediaId);
        expect(result.activity.some((a) => a.kind === "conflict")).toBe(true);
        await expectInSync();
    });

    test("new on both sides with different content: keeps both", async () => {
        await write("x.txt", "local");
        remote.put("x.txt", "remote");
        await engine.syncOnce();
        expect(await read("x.txt")).toBe("remote");
        expect((await listLocal()).length).toBe(2);
        await expectInSync();
    });

    test("edited here, deleted there: uploads it again", async () => {
        const m = remote.put("a.txt", "v1");
        await engine.syncOnce();
        await write("a.txt", "v2");
        remote.remove(m.mediaId);
        await engine.syncOnce();
        expect(remote.byPath("a.txt")!.mediaId).not.toBe(m.mediaId);
        expect(remote.byPath("a.txt")!.sha256).toBe(hash("v2"));
        await expectInSync();
    });

    test("deleted here, edited there: downloads it again", async () => {
        const m = remote.put("a.txt", "v1");
        await engine.syncOnce();
        await unlink(join(root, "a.txt"));
        remote.put("a.txt", "v2");
        await engine.syncOnce();
        expect(await read("a.txt")).toBe("v2");
        expect(remote.media.get(m.mediaId)!.trashed).toBe(false);
        await expectInSync();
    });

    test("the server changes between read and write: retried next round", async () => {
        await write("a.txt", "v1");
        await engine.syncOnce();
        const id = remote.byPath("a.txt")!.mediaId;
        await write("a.txt", "v2");
        // Changed on the server after this round reads the feed.
        const original = remote.changes.bind(remote);
        remote.changes = async (cursor) => {
            const page = await original(cursor);
            remote.changes = original;
            remote.put("a.txt", "theirs");
            return page;
        };
        const first = await engine.syncOnce();
        expect(first.pending).toBe(true);
        expect(remote.media.get(id)!.bytes).toEqual(
            new TextEncoder().encode("theirs"),
        );
        await engine.syncOnce();
        expect(await read("a.txt")).toBe("theirs");
        await expectInSync();
    });
});

describe("the changes feed", () => {
    test("an expired cursor reads the feed from the start", async () => {
        remote.put("a.txt", "a");
        await engine.syncOnce();
        const gone = remote.put("b.txt", "b");
        await engine.syncOnce();
        remote.remove(gone.mediaId);
        remote.put("c.txt", "c");
        remote.expireCursorsBefore = Number.MAX_SAFE_INTEGER;
        remote.calls = [];
        await engine.syncOnce();
        remote.expireCursorsBefore = 0;
        expect(remote.calls[0]).toMatch(/^changes \d+$/);
        expect(remote.calls[1]).toBe("changes -");
        expect(trashed).toEqual(["b.txt"]);
        expect(
            remote.calls.filter((c) => c.startsWith("download")),
        ).toHaveLength(1);
        await expectInSync();
    });

    test("reads every page", async () => {
        remote.pageSize = 2;
        for (let i = 0; i < 5; i++) remote.put(`f${i}.txt`, `${i}`);
        await engine.syncOnce();
        expect((await listLocal()).length).toBe(5);
    });
});

describe("offline", () => {
    test("reports offline and syncs what changed meanwhile when back", async () => {
        await write("a.txt", "a");
        await engine.syncOnce();
        remote.offline = true;
        await write("b.txt", "made offline");
        await engine.stop();
        engine = makeEngine({ pollIntervalMs: 60_000 });
        const statuses: SyncStatus[] = [];
        engine.on("status", (s) => statuses.push(s));
        engine.start();
        await waitFor(() => statuses.some((s) => s.state === "offline"));
        remote.offline = false;
        engine.syncSoon();
        await waitFor(() => remote.byPath("b.txt") !== undefined);
        await waitFor(() => engine.status.state === "idle");
        await expectInSync();
    });
});

describe("paths", () => {
    test("skips temporary and system files", async () => {
        await write("~$report.docx", "lock");
        await write(".DS_Store", "x");
        await write("Thumbs.db", "x");
        await write("photo.jpg", "keep");
        await engine.syncOnce();
        expect(remote.live().map((m) => m.name)).toEqual(["photo.jpg"]);
    });

    test("honours the user's ignore list", async () => {
        engine = makeEngine({ ignore: ["*.psd", "drafts/**"] });
        await write("art.psd", "x");
        await write("drafts/a.txt", "x");
        await write("final.txt", "x");
        await engine.syncOnce();
        expect(remote.live().map((m) => m.name)).toEqual(["final.txt"]);
    });

    test("reports a server file whose name cannot exist here, once", async () => {
        remote.put("notes/a:b.txt", "x");
        remote.put("ok.txt", "ok");
        const issues: string[] = [];
        engine.on("issue", (i) => issues.push(i.path));
        await engine.syncOnce();
        await engine.syncOnce();
        expect(await listLocal()).toEqual(["ok.txt"]);
        expect(issues).toEqual(["notes/a:b.txt"]);
    });

    test("reports each round's issues in full, so fixed ones drop off", async () => {
        const bad = remote.put("notes/a:b.txt", "x");
        const lists: string[][] = [];
        engine.on("issues", (list) => lists.push(list.map((i) => i.path)));
        await engine.syncOnce();
        remote.rename(bad.mediaId, "notes/a-b.txt");
        await engine.syncOnce();
        expect(lists).toEqual([["notes/a:b.txt"], []]);
        expect(await listLocal()).toEqual(["notes/a-b.txt"]);
    });

    test("syncs into a MediaLit folder", async () => {
        engine = makeEngine({ remoteFolder: "/Desktop Sync" });
        await write("a/b.txt", "b");
        await engine.syncOnce();
        expect(remote.byPath("Desktop Sync/a/b.txt")).toBeDefined();
    });

    test("waits for a file that is still being written", async () => {
        engine = makeEngine({ settleMs: 60_000 });
        await writeFile(join(root, "growing.mp4"), "partial");
        const result = await engine.syncOnce();
        expect(result.pending).toBe(true);
        expect(remote.live()).toEqual([]);
    });
});

describe("names on case-insensitive, normalizing file systems", () => {
    // Older Mac volumes (HFS+) store names decomposed: "e" + U+0301.
    const composed = "Café.txt";
    const decomposed = composed.normalize("NFD");

    test("a decomposed local name matches the server's composed name", async () => {
        expect(decomposed).not.toBe(composed);
        await write(decomposed, "menu");
        const m = remote.put(composed, "menu");
        remote.calls = [];
        await engine.syncOnce();
        expect(remote.calls.filter((c) => !c.startsWith("changes"))).toEqual(
            [],
        );

        await write(decomposed, "new menu");
        await engine.syncOnce();
        expect(remote.live()).toHaveLength(1);
        expect(remote.media.get(m.mediaId)!.sha256).toBe(hash("new menu"));
        expect(await listLocal()).toEqual([decomposed]);
    });

    test("a new decomposed local name is uploaded composed", async () => {
        await write(`Résumés/${decomposed}`, "x");
        await engine.syncOnce();
        const [m] = remote.live();
        expect(m.group).toBe("/Résumés");
        expect(m.name).toBe(composed);
    });

    test("a decomposed server name does not duplicate a local file", async () => {
        await write(composed, "same");
        remote.put(decomposed, "same");
        await engine.syncOnce();
        expect(await listLocal()).toEqual([composed]);
        expect(remote.live()).toHaveLength(1);
    });

    test("two server files that differ only in case are reported, not merged", async () => {
        const first = remote.putWithoutUniquePath("Report.pdf", "first");
        const second = remote.putWithoutUniquePath("report.pdf", "second");
        const lists: string[][] = [];
        engine.on("issues", (list) =>
            lists.push(list.map((i) => `${i.path}: ${i.message}`)),
        );

        await engine.syncOnce();
        remote.calls = [];
        await engine.syncOnce();

        // One copy here, the one MediaLit had first; the other is named.
        expect(await listLocal()).toEqual(["Report.pdf"]);
        expect(await read("Report.pdf")).toBe("first");
        for (const list of lists) {
            expect(list).toEqual([
                `report.pdf: Another file in MediaLit has this path (${first.mediaId}); only that one is synced`,
            ]);
        }
        // Neither file in MediaLit was touched.
        expect(remote.calls.filter((c) => !c.startsWith("changes"))).toEqual(
            [],
        );
        expect(remote.media.get(first.mediaId)!.sha256).toBe(hash("first"));
        expect(remote.media.get(second.mediaId)!.sha256).toBe(hash("second"));
        expect(remote.live()).toHaveLength(2);
    });

    test("a later server file that differs only in case does not replace a synced one", async () => {
        await write("notes.txt", "mine");
        await engine.syncOnce();
        const synced = remote.byPath("notes.txt")!.mediaId;
        const other = remote.putWithoutUniquePath("NOTES.txt", "theirs");
        const issues: string[] = [];
        engine.on("issue", (i) => issues.push(i.path));

        await engine.syncOnce();

        expect(await listLocal()).toEqual(["notes.txt"]);
        expect(await read("notes.txt")).toBe("mine");
        expect(issues).toEqual(["NOTES.txt"]);
        expect(remote.media.get(synced)!.sha256).toBe(hash("mine"));
        expect(remote.media.get(other.mediaId)!.sha256).toBe(hash("theirs"));
    });
});

describe("scheduling", () => {
    test("waits between rounds while a file is still being written", async () => {
        await engine.stop();
        engine = makeEngine({ settleMs: 300, pollIntervalMs: 60_000 });
        await writeFile(join(root, "growing.bin"), "partial");
        let rounds = 0;
        const original = remote.changes.bind(remote);
        remote.changes = async (cursor) => {
            rounds++;
            return original(cursor);
        };
        engine.start();
        await new Promise((r) => setTimeout(r, 1000));
        // One round at start, then one per settle period: not a busy loop.
        expect(rounds).toBeGreaterThanOrEqual(2);
        expect(rounds).toBeLessThanOrEqual(6);
        await waitFor(() => remote.byPath("growing.bin") !== undefined);
    });

    test("resuming syncs what changed while paused", async () => {
        await engine.stop();
        engine = makeEngine({ settleMs: 100, pollIntervalMs: 60_000 });
        await write("kept.txt", "one");
        engine.start();
        await waitFor(() => remote.byPath("kept.txt") !== undefined);
        await waitFor(() => engine.status.state === "idle");
        engine.pause();
        await write("kept.txt", "second");
        await write("added.txt", "new");
        // What the folder watcher does when files change while paused.
        engine.syncSoon();
        await new Promise((r) => setTimeout(r, 300));
        expect(remote.byPath("added.txt")).toBeUndefined();
        engine.resume();
        await waitFor(() => remote.byPath("added.txt") !== undefined);
        await waitFor(
            () =>
                remote.byPath("kept.txt")?.bytes.length === 6 &&
                engine.status.state === "idle",
        );
    });
});

async function waitFor(check: () => boolean, timeoutMs = 10_000) {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeoutMs) throw new Error("Timed out");
        await new Promise((r) => setTimeout(r, 20));
    }
}
