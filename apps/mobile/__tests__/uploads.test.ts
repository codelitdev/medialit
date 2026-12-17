/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
    belongsTo,
    ownerOf,
    MAX_ITEMS,
    afterRestart,
    nextQueued,
    reduceUploads,
    type UploadItem,
} from "../src/uploads";

const OWNER = ownerOf({
    endpoint: "https://api.medialit.cloud",
    email: "a@example.com",
});

const item = (id: string, patch: Partial<UploadItem> = {}): UploadItem => ({
    id,
    name: `IMG_${id}.mov`,
    folder: "/photos",
    uri: `file:///files/${id}.mov`,
    size: 100,
    mimeType: "video/quicktime",
    addedAt: 0,
    state: "queued",
    bytesUploaded: 0,
    ...patch,
});

describe("reduceUploads", () => {
    test("adds the newest file first", () => {
        const items = reduceUploads([item("a")], {
            type: "add",
            item: item("b"),
        });
        expect(items.map((i) => i.id)).toEqual(["b", "a"]);
    });

    test("runs a file through upload, seal and done", () => {
        let items = [item("a")];
        items = reduceUploads(items, { type: "start", id: "a" });
        expect(items[0].state).toBe("uploading");
        items = reduceUploads(items, {
            type: "signed",
            id: "a",
            signature: "sig",
        });
        items = reduceUploads(items, {
            type: "progress",
            id: "a",
            bytesUploaded: 40,
        });
        expect(items[0].bytesUploaded).toBe(40);
        items = reduceUploads(items, {
            type: "uploaded",
            id: "a",
            mediaId: "m1",
        });
        expect(items[0]).toMatchObject({
            state: "sealing",
            mediaId: "m1",
            bytesUploaded: 100,
        });
        items = reduceUploads(items, { type: "done", id: "a" });
        expect(items[0].state).toBe("done");
        expect(items[0].signature).toBeUndefined();
    });

    test("seals again, without uploading again, when the bytes are already in", () => {
        const items = reduceUploads([item("a", { mediaId: "m1" })], {
            type: "start",
            id: "a",
        });
        expect(items[0].state).toBe("sealing");
    });

    test("keeps the signature for a failure a retry can resume", () => {
        const signed = [item("a", { signature: "sig", state: "uploading" })];
        const lost = reduceUploads(signed, {
            type: "failed",
            id: "a",
            error: "offline",
            keepSignature: true,
        });
        expect(lost[0]).toMatchObject({
            state: "failed",
            error: "offline",
            signature: "sig",
        });
        const refused = reduceUploads(signed, {
            type: "failed",
            id: "a",
            error: "expired",
            keepSignature: false,
        });
        expect(refused[0].signature).toBeUndefined();
    });

    test("queues a failed file again on retry", () => {
        const items = reduceUploads(
            [item("a", { state: "failed", error: "x" })],
            { type: "retry", id: "a" },
        );
        expect(items[0]).toMatchObject({ state: "queued", error: undefined });
    });

    test("removes a file from the list", () => {
        const items = reduceUploads([item("a"), item("b")], {
            type: "remove",
            id: "a",
        });
        expect(items.map((i) => i.id)).toEqual(["b"]);
    });

    test("drops the oldest finished files beyond the limit, never unfinished ones", () => {
        let items: UploadItem[] = [item("unfinished")];
        for (let i = 0; i < MAX_ITEMS; i++) {
            items = reduceUploads(items, {
                type: "add",
                item: item(`done-${i}`, { state: "done" }),
            });
        }
        expect(items).toHaveLength(MAX_ITEMS);
        expect(items.some((i) => i.id === "unfinished")).toBe(true);
        expect(items.some((i) => i.id === "done-0")).toBe(false);
        expect(items[0].id).toBe(`done-${MAX_ITEMS - 1}`);
    });
});

describe("afterRestart", () => {
    test("queues anything that was running, and leaves the rest", () => {
        const items = afterRestart([
            item("a", { state: "uploading" }),
            item("b", { state: "sealing" }),
            item("c", { state: "done" }),
            item("d", { state: "failed" }),
        ]);
        expect(items.map((i) => i.state)).toEqual([
            "queued",
            "queued",
            "done",
            "failed",
        ]);
    });
});

describe("nextQueued", () => {
    test("picks the oldest queued file", () => {
        const items = [
            item("newest"),
            item("running", { state: "uploading" }),
            item("oldest"),
            item("finished", { state: "done" }),
        ];
        expect(nextQueued(items, OWNER)?.id).toBe("oldest");
        expect(
            nextQueued([item("x", { state: "done" })], OWNER),
        ).toBeUndefined();
    });

    test("runs only the signed-in account's uploads", () => {
        const other = ownerOf({ endpoint: "https://media.example.com" });
        const items = [
            item("mine", { owner: OWNER }),
            item("theirs", { owner: other }),
        ];
        expect(nextQueued(items, OWNER)?.id).toBe("mine");
        expect(nextQueued(items, other)?.id).toBe("theirs");
        expect(belongsTo(item("old"), OWNER)).toBe(true);
    });
});

describe("stopped", () => {
    test("a running upload waits again, keeping its signature", () => {
        const [stopped, untouched] = reduceUploads(
            [
                item("a", { state: "uploading", signature: "sig" }),
                item("b", { state: "failed" }),
            ],
            { type: "stopped", id: "a" },
        );
        expect(stopped.state).toBe("queued");
        expect(stopped.signature).toBe("sig");
        expect(
            reduceUploads([item("b", { state: "failed" })], {
                type: "stopped",
                id: "b",
            })[0].state,
        ).toBe("failed");
        expect(untouched.state).toBe("failed");
    });
});

describe("renamed", () => {
    test("starts again under the next name, remembering the first", () => {
        const [renamed] = reduceUploads(
            [
                item("a", {
                    name: "IMG_1.jpg",
                    state: "uploading",
                    mediaId: "m1",
                    bytesUploaded: 10,
                    signature: "sig",
                }),
            ],
            { type: "renamed", id: "a", name: "IMG_1 (2).jpg", copy: 2 },
        );
        expect(renamed).toMatchObject({
            state: "queued",
            name: "IMG_1 (2).jpg",
            originalName: "IMG_1.jpg",
            copy: 2,
            bytesUploaded: 0,
            signature: "sig",
        });
        expect(renamed.mediaId).toBeUndefined();
    });
});

describe("progress", () => {
    test("never passes the file size, and takes tus's size for the file", () => {
        const [over] = reduceUploads(
            [item("a", { state: "uploading", size: 100 })],
            { type: "progress", id: "a", bytesUploaded: 173 },
        );
        expect(over.bytesUploaded).toBe(100);
        const [resized] = reduceUploads(
            [item("a", { state: "uploading", size: 100 })],
            { type: "progress", id: "a", bytesUploaded: 150, bytesTotal: 180 },
        );
        expect(resized).toMatchObject({ size: 180, bytesUploaded: 150 });
    });
});
