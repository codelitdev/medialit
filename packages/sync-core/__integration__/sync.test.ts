/**
 * Two devices syncing one MediaLit folder through a live API:
 *
 *   MEDIALIT_SERVER=http://localhost:8010 MEDIALIT_APIKEY=... \
 *     bun --filter @medialit/sync-core test:integration
 *
 * `bun run test:integration:stack` runs it against a fresh stack. Each run
 * uses its own folder and deletes its media at the end.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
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
import { deflateSync } from "node:zlib";
import { SyncEngine } from "../src/engine";
import { HttpRemote } from "../src/http-remote";
import { OfflineError } from "../src/remote";

const server = (process.env.MEDIALIT_SERVER ?? "").replace(/\/+$/, "");
const apiKey = process.env.MEDIALIT_APIKEY ?? "";
const enabled = Boolean(server && apiKey);
const folder = `/__sync_${randomUUID().slice(0, 8)}`;

let work: string;
let writes = 0;

interface Device {
    name: string;
    root: string;
    engine: SyncEngine;
    trashed: string[];
    /** Makes requests fail as if the network were down. */
    offline: boolean;
    /** Answers the next changes request with 410 cursor_expired. */
    expireNextCursor: boolean;
    changesCalls: string[];
}

async function api(path: string, init: RequestInit = {}) {
    const response = await fetch(`${server}${path}`, {
        ...init,
        headers: {
            "x-medialit-apikey": apiKey,
            "content-type": "application/json",
            ...(init.headers ?? {}),
        },
    });
    return response;
}

function device(name: string): Device {
    const d = {
        name,
        root: join(work, name, "folder"),
        trashed: [] as string[],
        offline: false,
        expireNextCursor: false,
        changesCalls: [] as string[],
    } as Device;
    const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (d.offline) throw new TypeError("fetch failed (test: offline)");
        const url = String(input);
        if (url.endsWith("/media/changes")) {
            const body = JSON.parse(String(init?.body ?? "{}"));
            d.changesCalls.push(body.cursor ? "cursor" : "start");
            if (d.expireNextCursor && body.cursor) {
                d.expireNextCursor = false;
                return new Response(
                    JSON.stringify({
                        error: "cursor_expired",
                        message:
                            "The cursor is too old. Sync again from the start, without a cursor.",
                    }),
                    {
                        status: 410,
                        headers: { "content-type": "application/json" },
                    },
                );
            }
        }
        return fetch(input, init);
    }) as typeof fetch;
    d.engine = new SyncEngine({
        root: d.root,
        remote: new HttpRemote({
            endpoint: server,
            auth: { apiKey },
            fetch: wrapped,
        }),
        indexFile: join(work, name, "index.db"),
        scope: `${server} integration`,
        remoteFolder: folder,
        deviceName: name,
        settleMs: 0,
        watch: false,
        moveToTrash: async (abs, rel) => {
            d.trashed.push(rel);
            await unlink(abs);
        },
    });
    return d;
}

let a: Device;
let b: Device;

async function put(d: Device, rel: string, content: string | Uint8Array) {
    const file = join(d.root, ...rel.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    const t = new Date(Date.now() - 10_000 - ++writes * 1000);
    await utimes(file, t, t);
}

async function read(d: Device, rel: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(join(d.root, ...rel.split("/"))));
}

async function text(d: Device, rel: string): Promise<string> {
    return new TextDecoder().decode(await read(d, rel));
}

async function list(d: Device, sub = ""): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(join(d.root, sub), {
        withFileTypes: true,
    })) {
        const rel = sub ? `${sub}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...(await list(d, rel)));
        else out.push(rel);
    }
    return out.sort();
}

const sha = (bytes: string | NodeJS.ArrayBufferView) =>
    createHash("sha256").update(bytes).digest("hex");

/** The server's files in the test folder, by local path, from the feed. */
async function serverFiles(): Promise<
    Map<string, { mediaId: string; sha256: string | null; version: number }>
> {
    const files = new Map();
    let cursor: string | undefined;
    for (;;) {
        const response = await api("/media/changes", {
            method: "POST",
            body: JSON.stringify({
                folder,
                limit: 1000,
                ...(cursor ? { cursor } : {}),
            }),
        });
        expect(response.status).toBe(200);
        const page = await response.json();
        for (const change of page.changes) {
            if (change.type !== "upsert") continue;
            const m = change.media;
            const dir = m.group.slice(folder.length + 1);
            files.set(
                dir ? `${dir}/${m.originalFileName}` : m.originalFileName,
                m,
            );
        }
        if (!page.hasMore) return files;
        cursor = page.cursor;
    }
}

/** Both devices and the server hold the same files with the same bytes. */
async function expectAllInSync() {
    const files = await serverFiles();
    const paths = [...files.keys()].sort();
    expect(await list(a)).toEqual(paths);
    expect(await list(b)).toEqual(paths);
    for (const path of paths) {
        const local = sha(await read(a, path));
        expect(sha(await read(b, path))).toBe(local);
        const remote = files.get(path)!.sha256;
        if (remote) expect(remote).toBe(local);
    }
}

async function syncAll() {
    for (const d of [a, b, a]) {
        const result = await d.engine.syncOnce();
        expect(result.issues).toEqual([]);
    }
}

/** A real PNG, so the server makes a thumbnail. */
function png(width: number, height: number, seed: number): Uint8Array {
    const rows: number[] = [];
    for (let y = 0; y < height; y++) {
        rows.push(0);
        for (let x = 0; x < width; x++) {
            rows.push(
                (x * 4 + seed) & 255,
                (y * 4) & 255,
                ((x + y) * 2 + seed) & 255,
            );
        }
    }
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (bytes: Uint8Array) => {
        let c = 0xffffffff;
        for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array) => {
        const out = new Uint8Array(12 + data.length);
        const view = new DataView(out.buffer);
        view.setUint32(0, data.length);
        out.set(new TextEncoder().encode(type), 4);
        out.set(data, 8);
        view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
        return out;
    };
    const header = new Uint8Array(13);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, width);
    hv.setUint32(4, height);
    header.set([8, 2, 0, 0, 0], 8);
    const parts = [
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", header),
        chunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(rows)))),
        chunk("IEND", new Uint8Array()),
    ];
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

describe.skipIf(!enabled)(
    `sync-core against ${server || "(no server)"}`,
    () => {
        beforeAll(async () => {
            work = await mkdtemp(join(tmpdir(), "sync-integration-"));
            a = device("DeviceA");
            b = device("DeviceB");
            await mkdir(a.root, { recursive: true });
            await mkdir(b.root, { recursive: true });
        });

        afterAll(async () => {
            await a?.engine.stop();
            await b?.engine.stop();
            if (enabled) {
                // Delete what this run made, then empty it from the trash.
                const files = await serverFiles().catch(() => new Map());
                for (const m of files.values()) {
                    await api(`/media/delete/${m.mediaId}`, {
                        method: "DELETE",
                    });
                    await api(`/media/trash/delete/${m.mediaId}`, {
                        method: "DELETE",
                    });
                }
                for (const id of trashedIds) {
                    await api(`/media/trash/delete/${id}`, {
                        method: "DELETE",
                    });
                }
            }
            if (work) await rm(work, { recursive: true, force: true });
        });

        const trashedIds = new Set<string>();
        const image = png(96, 64, 7);

        test("create: files made on each device reach the other, byte for byte", async () => {
            await put(a, "photos/sample.png", image);
            await put(a, "notes.txt", "from A");
            await put(b, "docs/readme.md", "# from B");
            await syncAll();
            await expectAllInSync();

            const files = await serverFiles();
            const photo = files.get("photos/sample.png")!;
            expect(photo.sha256).toBe(sha(image));

            // Kept as uploaded (no WebP), and a thumbnail exists.
            let details;
            for (let i = 0; i < 60; i++) {
                details = await (
                    await api(`/media/get/${photo.mediaId}`, { method: "POST" })
                ).json();
                if (details.processing?.status === "ready" && details.thumbnail)
                    break;
                await new Promise((r) => setTimeout(r, 500));
            }
            expect(details.mimeType).toBe("image/png");
            expect(details.size).toBe(image.byteLength);
            expect(details.thumbnail).toBeTruthy();
            const thumbnail = await fetch(details.thumbnail);
            expect(thumbnail.status).toBe(200);
            expect(thumbnail.headers.get("content-type")).toMatch(/^image\//);
            const original = new Uint8Array(
                await (await fetch(details.file)).arrayBuffer(),
            );
            expect(sha(original)).toBe(sha(image));
        });

        test("edit: an edit replaces the file in place, keeping its ID", async () => {
            const before = (await serverFiles()).get("notes.txt")!;
            await put(b, "notes.txt", "edited on B");
            await syncAll();
            await expectAllInSync();
            const after = (await serverFiles()).get("notes.txt")!;
            expect(after.mediaId).toBe(before.mediaId);
            expect(after.version).toBeGreaterThan(before.version);
            expect(await text(a, "notes.txt")).toBe("edited on B");
        });

        test("move: a rename moves the media, keeping its ID", async () => {
            const before = (await serverFiles()).get("docs/readme.md")!;
            await mkdir(join(a.root, "archive"), { recursive: true });
            await rename(
                join(a.root, "docs", "readme.md"),
                join(a.root, "archive", "README.md"),
            );
            await syncAll();
            await rm(join(a.root, "docs"), { recursive: true, force: true });
            await rm(join(b.root, "docs"), { recursive: true, force: true });
            await expectAllInSync();
            const files = await serverFiles();
            expect(files.has("docs/readme.md")).toBe(false);
            expect(files.get("archive/README.md")!.mediaId).toBe(
                before.mediaId,
            );
        });

        test("delete and restore: a delete goes to MediaLit's trash and the other device's trash, and a restore brings it back", async () => {
            const target = (await serverFiles()).get("notes.txt")!;
            await unlink(join(b.root, "notes.txt"));
            await syncAll();
            await expectAllInSync();
            expect(a.trashed).toContain("notes.txt");

            const trash = await (
                await api("/media/trash", {
                    method: "POST",
                    body: JSON.stringify({ limit: 100 }),
                })
            ).json();
            expect(
                trash.items.some(
                    (item: { mediaId: string }) =>
                        item.mediaId === target.mediaId,
                ),
            ).toBe(true);

            const restored = await api(
                `/media/trash/restore/${target.mediaId}`,
                { method: "POST" },
            );
            expect(restored.status).toBe(200);
            await syncAll();
            await expectAllInSync();
            expect(await text(a, "notes.txt")).toBe("edited on B");
            expect(await text(b, "notes.txt")).toBe("edited on B");
        });

        test("conflict: edits on both sides keep both copies", async () => {
            await put(a, "notes.txt", "A's edit");
            await put(b, "notes.txt", "B's edit");
            await a.engine.syncOnce(); // A wins the race to the server
            const result = await b.engine.syncOnce();
            expect(result.activity.some((x) => x.kind === "conflict")).toBe(
                true,
            );
            await syncAll();
            await expectAllInSync();
            expect(await text(b, "notes.txt")).toBe("A's edit");
            const copy = (await list(b)).find((p) =>
                p.startsWith("notes (conflict, DeviceB, "),
            );
            expect(copy).toBeDefined();
            expect(await text(a, copy!)).toBe("B's edit");
        });

        test("offline: changes made offline sync once the network is back", async () => {
            a.offline = true;
            await put(a, "offline.txt", "made offline");
            await expect(a.engine.syncOnce()).rejects.toBeInstanceOf(
                OfflineError,
            );
            a.offline = false;
            await syncAll();
            await expectAllInSync();
            expect(await text(b, "offline.txt")).toBe("made offline");
        });

        test("expired cursor: the device reads the feed from the start without duplicating anything", async () => {
            const gone = (await serverFiles()).get("offline.txt")!;
            await unlink(join(b.root, "offline.txt"));
            await put(b, "late.txt", "after expiry");
            await b.engine.syncOnce();
            trashedIds.add(gone.mediaId);

            a.changesCalls = [];
            a.expireNextCursor = true;
            const result = await a.engine.syncOnce();
            expect(a.changesCalls.slice(0, 2)).toEqual(["cursor", "start"]);
            expect(result.issues).toEqual([]);
            expect(a.trashed).toContain("offline.txt");
            expect(
                result.activity
                    .filter((x) => x.kind === "download")
                    .map((x) => x.path),
            ).toEqual(["late.txt"]);
            await syncAll();
            await expectAllInSync();
        });
    },
);
