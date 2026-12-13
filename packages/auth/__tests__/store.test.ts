import { describe, test, beforeEach } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
    accountEmail,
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

describe("accountEmail", () => {
    test("asks userinfo when the sign-in saved no email, and keeps it", async () => {
        let userinfoCalls = 0;
        const server = http.createServer(async (req, res) => {
            for await (const _ of req);
            res.writeHead(200, { "content-type": "application/json" });
            if (req.url === "/.well-known/oauth-protected-resource") {
                res.end(
                    JSON.stringify({
                        resource: `${base}/mcp`,
                        authorization_servers: [`${base}/auth`],
                    }),
                );
            } else if (
                req.url === "/.well-known/oauth-authorization-server/auth"
            ) {
                res.end(
                    JSON.stringify({
                        token_endpoint: `${base}/token`,
                        userinfo_endpoint: `${base}/userinfo`,
                    }),
                );
            } else if (req.url === "/userinfo") {
                userinfoCalls++;
                const ok = req.headers.authorization === "Bearer good";
                res.end(
                    JSON.stringify(
                        ok ? { sub: "u1", email: "me@example.com" } : {},
                    ),
                );
            } else {
                res.writeHead(404).end();
            }
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        const dir = await mkdtemp(join(tmpdir(), "medialit-auth-"));
        const store = fileStore(join(dir, "credentials.json"));
        await store.save({
            current: base,
            servers: {
                [base]: {
                    clientId: "c1",
                    tokenEndpoint: `${base}/token`,
                    resource: `${base}/mcp`,
                    accessToken: "good",
                    refreshToken: "refresh-1",
                    expiresAt: Date.now() + 3600_000,
                },
            },
        });
        try {
            assert.strictEqual(
                await accountEmail(store, base),
                "me@example.com",
            );
            assert.strictEqual(
                (await store.load()).servers[base].email,
                "me@example.com",
            );
            // Saved, so the server isn't asked again.
            assert.strictEqual(
                await accountEmail(store, base),
                "me@example.com",
            );
            assert.strictEqual(userinfoCalls, 1);
        } finally {
            server.close();
        }
    });

    test("is undefined when the server can't say", async () => {
        const dir = await mkdtemp(join(tmpdir(), "medialit-auth-"));
        const store = fileStore(join(dir, "credentials.json"));
        assert.strictEqual(
            await accountEmail(store, "http://127.0.0.1:9"),
            undefined,
        );
    });
});
