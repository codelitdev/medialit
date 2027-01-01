import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

/** Answers each PUT with the next step: drop the connection, or a status. */
let steps: ("drop" | 200 | 403 | 503)[] = [];
let bodies: string[] = [];
let server: Server;
let s3: typeof import("./s3");

before(async () => {
    server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            bodies.push(Buffer.concat(chunks).toString());
            const step = steps.shift() ?? 200;
            if (step === "drop") {
                req.socket.destroy();
                return;
            }
            res.statusCode = step;
            res.end(
                step === 403
                    ? "<Error><Code>AccessDenied</Code></Error>"
                    : undefined,
            );
        });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    // Read on import.
    const { port } = server.address() as AddressInfo;
    process.env.CLOUD_ENDPOINT = `http://127.0.0.1:${port}`;
    process.env.CLOUD_REGION = "us-east-1";
    process.env.CLOUD_KEY = "key";
    process.env.CLOUD_SECRET = "secret";
    process.env.CLOUD_BUCKET_NAME = "private-bucket";
    s3 = await import("./s3");
});

after(() => {
    server.closeAllConnections();
    server.close();
});

beforeEach(() => {
    steps = [];
    bodies = [];
});

const put = () =>
    s3.putObject({
        Key: "thumb.webp",
        Body: Buffer.from("thumbnail bytes"),
        ContentType: "image/webp",
    });

for (const failure of ["drop", 503] as const) {
    test(`putObject sends the whole file again after ${failure}`, async () => {
        steps = [failure, 200];
        await put();
        assert.equal(bodies.length, 2);
        assert.ok(bodies[1].includes("thumbnail bytes"));
        assert.equal(bodies[1], bodies[0]);
    });
}

test("putObject does not retry a refusal", async () => {
    steps = [403, 200];
    await assert.rejects(put(), { name: "AccessDenied" });
    assert.equal(bodies.length, 1);
});
