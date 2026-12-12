import { describe, test, beforeEach } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
    fileStore,
    freshCredentials,
    keychainStore,
    signOut,
    SignInRequiredError,
    type Credentials,
    type SecretsApi,
} from "../src";

function fakeSecrets() {
    const entries = new Map<string, string>();
    const key = (o: { service: string; name: string }) =>
        `${o.service}\u0000${o.name}`;
    const api: SecretsApi = {
        async get(o) {
            return entries.get(key(o)) ?? null;
        },
        async set(o) {
            // Like Windows Credential Manager, which refuses big entries.
            if (o.value.length > 2560) throw new Error("too big");
            entries.set(key(o), o.value);
        },
        async delete(o) {
            return entries.delete(key(o));
        },
    };
    return { api, entries };
}

const sample = (accessToken: string): Credentials => ({
    current: "https://a.test",
    servers: {
        "https://a.test": {
            clientId: "c1",
            tokenEndpoint: "https://a.test/token",
            resource: "https://a.test/mcp",
            accessToken,
            refreshToken: "refresh-1",
            expiresAt: 123,
            email: "ada@example.com",
        },
    },
});

describe("keychainStore", () => {
    let dir: string;
    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "medialit-auth-"));
    });

    test("keeps tokens out of the file", async () => {
        const { api } = fakeSecrets();
        const metadataPath = join(dir, "account.json");
        const store = keychainStore({
            service: "T",
            metadataPath,
            secrets: api,
        });
        await store.save(sample("access-1"));

        const onDisk = await readFile(metadataPath, "utf8");
        assert.doesNotMatch(onDisk, /access-1|refresh-1/);
        assert.match(onDisk, /ada@example.com/);
        assert.deepStrictEqual(await store.load(), sample("access-1"));
    });

    test("splits a long token across entries and cleans up", async () => {
        const { api, entries } = fakeSecrets();
        const store = keychainStore({
            service: "T",
            metadataPath: join(dir, "account.json"),
            secrets: api,
        });
        const long = "x".repeat(4500);
        await store.save(sample(long));
        assert.strictEqual(
            (await store.load()).servers["https://a.test"].accessToken,
            long,
        );
        const chunked = entries.size;

        await store.save(sample("short"));
        assert.strictEqual(entries.size, chunked - 5);
        assert.strictEqual(
            (await store.load()).servers["https://a.test"].accessToken,
            "short",
        );

        await store.save({ servers: {} });
        assert.strictEqual(entries.size, 0);
    });

    test("signing out forgets tokens but keeps the client", async () => {
        const { api, entries } = fakeSecrets();
        const store = keychainStore({
            service: "T",
            metadataPath: join(dir, "account.json"),
            secrets: api,
        });
        const credentials = sample("access-1");
        delete credentials.servers["https://a.test"].refreshToken;
        await store.save(credentials);

        await signOut(store, "https://a.test");
        const server = (await store.load()).servers["https://a.test"];
        assert.strictEqual(server.clientId, "c1");
        assert.strictEqual(server.accessToken, undefined);
        assert.strictEqual(entries.size, 0);
    });
});

describe("freshCredentials", () => {
    test("shares one refresh between concurrent callers", async () => {
        let refreshes = 0;
        const server = http.createServer(async (req, res) => {
            for await (const _ of req);
            refreshes++;
            await new Promise((r) => setTimeout(r, 50));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    access_token: `access-${refreshes + 1}`,
                    refresh_token: `refresh-${refreshes + 1}`,
                    expires_in: 3600,
                }),
            );
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        const dir = await mkdtemp(join(tmpdir(), "medialit-auth-"));
        const store = fileStore(join(dir, "credentials.json"));
        await store.save({
            servers: {
                [base]: {
                    clientId: "c1",
                    tokenEndpoint: `${base}/token`,
                    resource: `${base}/mcp`,
                    accessToken: "old",
                    refreshToken: "refresh-1",
                    expiresAt: Date.now() + 1000,
                },
            },
        });

        const results = await Promise.all(
            [1, 2, 3].map(() => freshCredentials(store, base)),
        );
        server.close();
        assert.strictEqual(refreshes, 1);
        assert.deepStrictEqual(
            results.map((r) => r.accessToken),
            ["access-2", "access-2", "access-2"],
        );
        assert.strictEqual(
            (await store.load()).servers[base].refreshToken,
            "refresh-2",
        );
    });

    test("asks to sign in when there is no login", async () => {
        const dir = await mkdtemp(join(tmpdir(), "medialit-auth-"));
        const store = fileStore(join(dir, "credentials.json"));
        await assert.rejects(
            freshCredentials(store, "https://a.test"),
            (err) =>
                err instanceof SignInRequiredError &&
                err.reason === "signed_out",
        );
    });
});
