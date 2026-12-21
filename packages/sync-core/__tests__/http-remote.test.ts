import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpRemote } from "../src/http-remote";
import { OfflineError } from "../src/remote";

/** A MediaLit that accepts connections and never answers them. */
function hangingServer() {
    return Bun.serve({
        port: 0,
        fetch: () => new Promise<Response>(() => undefined),
    });
}

let server: ReturnType<typeof hangingServer> | undefined;
afterEach(() => {
    server?.stop(true);
    server = undefined;
});

describe("HttpRemote on a connection that hangs", () => {
    test("an API request gives up as offline, so the engine retries", async () => {
        server = hangingServer();
        const remote = new HttpRemote({
            endpoint: `http://127.0.0.1:${server.port}`,
            auth: { apiKey: "test" },
            timeoutMs: 200,
        });
        const started = Date.now();
        const error = await remote.changes(undefined, "/").catch((e) => e);
        expect(error).toBeInstanceOf(OfflineError);
        expect(Date.now() - started).toBeLessThan(2000);
    });

    test("an upload that stops moving gives up as offline", async () => {
        let signatures = 0;
        server = Bun.serve({
            port: 0,
            fetch: (request) => {
                if (
                    new URL(request.url).pathname === "/media/signature/create"
                ) {
                    signatures++;
                    return Response.json({ signature: "sig" });
                }
                // The tus upload itself hangs.
                return new Promise<Response>(() => undefined);
            },
        });
        const dir = await mkdtemp(join(tmpdir(), "http-remote-"));
        try {
            const file = join(dir, "a.txt");
            await writeFile(file, "hello");
            const remote = new HttpRemote({
                endpoint: `http://127.0.0.1:${server.port}`,
                auth: { apiKey: "test" },
                timeoutMs: 300,
            });
            const error = await remote
                .upload({ file, group: "/", name: "a.txt", size: 5 })
                .catch((e) => e);
            expect(signatures).toBe(1);
            expect(error).toBeInstanceOf(OfflineError);
            expect(String(error.message)).toMatch(/stalled/);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("the caller's own abort is still an abort", async () => {
        server = hangingServer();
        const remote = new HttpRemote({
            endpoint: `http://127.0.0.1:${server.port}`,
            auth: { apiKey: "test" },
            timeoutMs: 5000,
        });
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 50);
        const error = await remote
            .download("abc", controller.signal)
            .catch((e) => e);
        expect(error).not.toBeInstanceOf(OfflineError);
        expect(error.name).toBe("AbortError");
    });
});
