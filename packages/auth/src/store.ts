import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** What a client remembers about one MediaLit server. */
export interface ServerCredentials {
    /** From registering the client with the server. Kept after logout. */
    clientId: string;
    tokenEndpoint: string;
    revocationEndpoint?: string;
    resource: string;
    accessToken?: string;
    refreshToken?: string;
    /** Milliseconds since the epoch. */
    expiresAt?: number;
    email?: string;
    appId?: string;
}

export interface Credentials {
    /** The server to use when no endpoint is given. */
    current?: string;
    servers: Record<string, ServerCredentials>;
}

/** Where a client keeps its credentials between runs. */
export interface CredentialStore {
    load(): Promise<Credentials>;
    save(credentials: Credentials): Promise<void>;
}

/**
 * Keeps everything in one JSON file that only the user can read. Used by the
 * CLI, which also runs on servers and in CI where there is no keychain.
 */
export function fileStore(path: string): CredentialStore {
    return {
        load: () => readCredentialsFile(path),
        save: (credentials) => writeCredentialsFile(path, credentials),
    };
}

/** The subset of `Bun.secrets` the keychain store uses. */
export interface SecretsApi {
    get(options: { service: string; name: string }): Promise<string | null>;
    set(options: {
        service: string;
        name: string;
        value: string;
    }): Promise<void>;
    delete(options: { service: string; name: string }): Promise<boolean>;
}

/**
 * Keeps tokens in the OS keychain (Windows Credential Manager, macOS
 * Keychain, libsecret on Linux) and the rest, which is not secret, in a JSON
 * file. No token is written to disk in plain text.
 */
export function keychainStore(options: {
    /** The keychain service name, e.g. "MediaLit Desktop". */
    service: string;
    /** The JSON file for everything except tokens. */
    metadataPath: string;
    /** Defaults to `Bun.secrets`, so this store needs Bun unless given one. */
    secrets?: SecretsApi;
}): CredentialStore {
    const { service, metadataPath } = options;
    const secrets = () => {
        const api = options.secrets ?? (globalThis as any).Bun?.secrets;
        if (!api) {
            throw new Error("The OS keychain is only available under Bun");
        }
        return api as SecretsApi;
    };

    return {
        async load() {
            const credentials = await readCredentialsFile(metadataPath);
            for (const [endpoint, server] of Object.entries(
                credentials.servers,
            )) {
                server.accessToken = await readSecret(
                    secrets(),
                    service,
                    `${endpoint} access`,
                );
                server.refreshToken = await readSecret(
                    secrets(),
                    service,
                    `${endpoint} refresh`,
                );
            }
            return credentials;
        },
        async save(credentials) {
            const previous = await readCredentialsFile(metadataPath);
            const metadata: Credentials = { ...credentials, servers: {} };
            for (const [endpoint, server] of Object.entries(
                credentials.servers,
            )) {
                // Secrets first, so a crash never leaves a file that points
                // at tokens that were not stored.
                await writeSecret(
                    secrets(),
                    service,
                    `${endpoint} access`,
                    server.accessToken,
                );
                await writeSecret(
                    secrets(),
                    service,
                    `${endpoint} refresh`,
                    server.refreshToken,
                );
                const {
                    accessToken: _access,
                    refreshToken: _refresh,
                    ...rest
                } = server;
                metadata.servers[endpoint] = rest;
            }
            for (const endpoint of Object.keys(previous.servers)) {
                if (!(endpoint in credentials.servers)) {
                    await writeSecret(secrets(), service, `${endpoint} access`);
                    await writeSecret(
                        secrets(),
                        service,
                        `${endpoint} refresh`,
                    );
                }
            }
            await writeCredentialsFile(metadataPath, metadata);
        },
    };
}

// Windows Credential Manager holds at most 2560 bytes per entry, which a
// long JWT can pass, so longer values are split across numbered entries.
const CHUNK = 1000;
const CHUNKED = "medialit-chunks:";

async function readSecret(
    secrets: SecretsApi,
    service: string,
    name: string,
): Promise<string | undefined> {
    const head = await secrets.get({ service, name });
    if (head === null || head === undefined) return undefined;
    if (!head.startsWith(CHUNKED)) return head;
    const count = Number(head.slice(CHUNKED.length));
    let value = "";
    for (let i = 1; i <= count; i++) {
        const part = await secrets.get({ service, name: `${name} ${i}` });
        if (part === null || part === undefined) return undefined;
        value += part;
    }
    return value;
}

async function writeSecret(
    secrets: SecretsApi,
    service: string,
    name: string,
    value?: string,
): Promise<void> {
    const head = await secrets.get({ service, name });
    const oldCount = head?.startsWith(CHUNKED)
        ? Number(head.slice(CHUNKED.length))
        : 0;

    let newCount = 0;
    if (value === undefined) {
        await secrets.delete({ service, name });
    } else if (value.length <= CHUNK) {
        await secrets.set({ service, name, value });
    } else {
        newCount = Math.ceil(value.length / CHUNK);
        for (let i = 1; i <= newCount; i++) {
            await secrets.set({
                service,
                name: `${name} ${i}`,
                value: value.slice((i - 1) * CHUNK, i * CHUNK),
            });
        }
        await secrets.set({ service, name, value: `${CHUNKED}${newCount}` });
    }
    for (let i = newCount + 1; i <= oldCount; i++) {
        await secrets.delete({ service, name: `${name} ${i}` });
    }
}

async function readCredentialsFile(path: string): Promise<Credentials> {
    try {
        const parsed = JSON.parse(await readFile(path, "utf8"));
        return { ...parsed, servers: parsed.servers ?? {} };
    } catch {
        return { servers: {} };
    }
}

async function writeCredentialsFile(
    path: string,
    credentials: Credentials,
): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // The file may hold tokens, so only the user may read it.
    await writeFile(path, JSON.stringify(credentials, null, 2), {
        mode: 0o600,
    });
    await chmod(path, 0o600);
}
