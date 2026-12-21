import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { describe, test } from "node:test";
import {
    hashForStoredSize,
    hashTusWrites,
    sha256Of,
    takeTusHash,
} from "./content-hash";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A store that keeps what it's given; `failAfter` stops a write after that
 * many bytes, like a request that drops mid-upload. */
function fakeStore() {
    const stored = new Map<string, Buffer>();
    const store = {
        failAfter: undefined as number | undefined,
        async write(src: Readable, id: string, offset: number) {
            const chunks: Buffer[] = [];
            let read = 0;
            for await (const chunk of src) {
                if (
                    this.failAfter !== undefined &&
                    read + chunk.length > this.failAfter
                ) {
                    const keep = this.failAfter - read;
                    chunks.push(chunk.subarray(0, keep));
                    read += keep;
                    const prior = stored.get(id) ?? Buffer.alloc(0);
                    stored.set(
                        id,
                        Buffer.concat([prior.subarray(0, offset), ...chunks]),
                    );
                    throw new Error("connection dropped");
                }
                chunks.push(chunk);
                read += chunk.length;
            }
            const prior = stored.get(id) ?? Buffer.alloc(0);
            stored.set(
                id,
                Buffer.concat([prior.subarray(0, offset), ...chunks]),
            );
            return offset + read;
        },
    };
    hashTusWrites(store, { idleMs: 60_000 });
    return { store, stored };
}

const body = (text: string) => Readable.from([Buffer.from(text)]);

describe("content hashes", () => {
    test("keeps an upload's hash only when it covers the stored size", () => {
        const hash = { sha256: sha("abc"), bytes: 3 };
        assert.equal(hashForStoredSize(hash, 3), sha("abc"));
        assert.equal(hashForStoredSize(hash, 4), null);
        assert.equal(hashForStoredSize(undefined, 3), null);
        assert.equal(sha256Of(Buffer.from("abc")), sha("abc"));
    });

    test("follows a tus upload across its PATCH requests", async () => {
        const { store } = fakeStore();
        assert.equal(await store.write(body("hello "), "tus-a", 0), 6);
        assert.equal(await store.write(body("world"), "tus-a", 6), 11);
        assert.deepEqual(takeTusHash("tus-a"), {
            sha256: sha("hello world"),
            bytes: 11,
        });
        // Taken once.
        assert.equal(takeTusHash("tus-a"), undefined);
    });

    test("drops the hash of a write that fails, and of the resume after it", async () => {
        const { store, stored } = fakeStore();
        store.failAfter = 3;
        await assert.rejects(store.write(body("hello world"), "tus-b", 0));
        store.failAfter = undefined;
        await store.write(body("lo world"), "tus-b", 3);
        assert.equal(stored.get("tus-b")?.toString(), "hello world");
        // Its bytes are hashed from storage instead.
        assert.equal(takeTusHash("tus-b"), undefined);
    });

    test("doesn't hash an upload resumed in this process mid-way", async () => {
        const { store } = fakeStore();
        await store.write(body("world"), "tus-c", 6);
        assert.equal(takeTusHash("tus-c"), undefined);
    });

    test("drops a hash whose next write starts elsewhere", async () => {
        const { store } = fakeStore();
        await store.write(body("hello "), "tus-d", 0);
        await store.write(body("orld"), "tus-d", 7);
        assert.equal(takeTusHash("tus-d"), undefined);
    });

    test("an upload that starts over begins a new hash", async () => {
        const { store } = fakeStore();
        await store.write(body("stale"), "tus-e", 0);
        await store.write(body("fresh"), "tus-e", 0);
        assert.deepEqual(takeTusHash("tus-e"), {
            sha256: sha("fresh"),
            bytes: 5,
        });
    });
});
