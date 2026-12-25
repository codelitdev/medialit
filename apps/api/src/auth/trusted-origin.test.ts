import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Server } from "node:http";
import express from "express";
import { requireTrustedOrigin } from "./trusted-origin";

let server: Server;
let url: string;

before(async () => {
    const app = express();
    app.use(
        requireTrustedOrigin([
            "https://app.example.com/",
            undefined,
            "not a url",
        ]),
    );
    app.use((_req, res) => res.json({ ok: true }));
    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", resolve);
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(() => server.close());

async function status(method: string, headers: Record<string, string>) {
    return (await fetch(url, { method, headers })).status;
}

test("refuses a change from another origin, sibling subdomains included", async () => {
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
        for (const origin of [
            "https://cdn.example.com",
            "https://evil.test",
            "http://app.example.com",
            "https://app.example.com.evil.test",
            "null",
        ]) {
            assert.equal(await status(method, { origin }), 403, origin);
        }
    }
});

test("allows the dashboard, its server calls, and reads", async () => {
    assert.equal(
        await status("POST", { origin: "https://app.example.com" }),
        200,
    );
    assert.equal(await status("POST", {}), 200);
    assert.equal(
        await status("GET", { origin: "https://cdn.example.com" }),
        200,
    );
});
