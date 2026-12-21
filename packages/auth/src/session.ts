import {
    authorize,
    CLI_CLIENT,
    discover,
    fetchEmail,
    refresh,
    register,
    revoke,
    type ClientInfo,
} from "./oauth";
import type { CredentialStore, ServerCredentials } from "./store";

// Refresh a little early so a token doesn't expire mid-request.
const REFRESH_MARGIN_MS = 60 * 1000;

/** Thrown when the user has to sign in (again) in the browser. */
export class SignInRequiredError extends Error {
    constructor(
        public readonly endpoint: string,
        public readonly reason: "signed_out" | "expired",
    ) {
        super(
            reason === "expired"
                ? `The sign-in to ${endpoint} has expired`
                : `Not signed in to ${endpoint}`,
        );
        this.name = "SignInRequiredError";
    }
}

export function normalizeEndpoint(endpoint: string): string {
    return new URL(endpoint).toString().replace(/\/+$/, "");
}

/**
 * Signs in through the browser and saves the tokens. A client registers once
 * per store, so every install shows up as its own app in the account and can
 * be signed out on its own.
 */
export async function signIn(
    store: CredentialStore,
    endpoint: string,
    options: {
        openUrl: (url: string) => void;
        client?: ClientInfo;
    },
): Promise<ServerCredentials> {
    const client = options.client ?? CLI_CLIENT;
    const metadata = await discover(endpoint);
    const previous = (await store.load()).servers[endpoint];
    const clientId = previous?.clientId || (await register(metadata, client));
    const tokens = await authorize(metadata, clientId, options.openUrl, client);

    const server: ServerCredentials = {
        clientId,
        tokenEndpoint: metadata.tokenEndpoint,
        revocationEndpoint: metadata.revocationEndpoint,
        resource: metadata.resource,
        ...tokens,
    };
    // Load again: the browser step can take minutes.
    const credentials = await store.load();
    credentials.servers[endpoint] = server;
    credentials.current = endpoint;
    await store.save(credentials);
    return server;
}

/**
 * The signed-in account's email, asking the server when the saved
 * credentials have none (a sign-in whose token response carried no email)
 * and saving the answer. Only for display: undefined when it can't be found.
 */
export async function accountEmail(
    store: CredentialStore,
    endpoint: string,
): Promise<string | undefined> {
    try {
        const server = await freshCredentials(store, endpoint);
        if (server.email) return server.email;
        if (!server.accessToken) return undefined;
        const { userinfoEndpoint } = await discover(endpoint);
        if (!userinfoEndpoint) return undefined;
        const email = await fetchEmail(userinfoEndpoint, server.accessToken);
        if (!email) return undefined;
        const credentials = await store.load();
        const saved = credentials.servers[endpoint];
        if (saved?.refreshToken) {
            saved.email = email;
            await store.save(credentials);
        }
        return email;
    } catch {
        return undefined;
    }
}

/** Revokes the refresh token and forgets the tokens, keeping the client. */
export async function signOut(
    store: CredentialStore,
    endpoint: string,
): Promise<void> {
    const credentials = await store.load();
    const server = credentials.servers[endpoint];
    if (!server) return;
    if (server.refreshToken && server.revocationEndpoint) {
        await revoke(server.revocationEndpoint, {
            clientId: server.clientId,
            token: server.refreshToken,
        }).catch(() => undefined);
    }
    // Keep the registration so the next sign-in doesn't register again.
    credentials.servers[endpoint] = {
        clientId: server.clientId,
        tokenEndpoint: server.tokenEndpoint,
        revocationEndpoint: server.revocationEndpoint,
        resource: server.resource,
    };
    await store.save(credentials);
}

const inFlight = new WeakMap<
    CredentialStore,
    Map<string, Promise<ServerCredentials>>
>();

/**
 * The saved credentials for a server, refreshed first when the access token
 * is about to expire. Concurrent callers share one refresh, which matters to
 * a long-running client: the server rotates refresh tokens, so two refreshes
 * with the same token would sign the user out.
 */
export function freshCredentials(
    store: CredentialStore,
    endpoint: string,
): Promise<ServerCredentials> {
    let pending = inFlight.get(store);
    if (!pending) {
        pending = new Map();
        inFlight.set(store, pending);
    }
    const existing = pending.get(endpoint);
    if (existing) return existing;
    const promise = loadOrRefresh(store, endpoint).finally(() =>
        pending!.delete(endpoint),
    );
    pending.set(endpoint, promise);
    return promise;
}

async function loadOrRefresh(
    store: CredentialStore,
    endpoint: string,
): Promise<ServerCredentials> {
    const credentials = await store.load();
    const server = credentials.servers[endpoint];
    if (!server?.accessToken) {
        throw new SignInRequiredError(endpoint, "signed_out");
    }
    if (
        !server.expiresAt ||
        server.expiresAt - Date.now() >= REFRESH_MARGIN_MS
    ) {
        return server;
    }
    if (!server.refreshToken) {
        throw new SignInRequiredError(endpoint, "expired");
    }

    let tokens;
    try {
        tokens = await refresh(server.tokenEndpoint, {
            clientId: server.clientId,
            refreshToken: server.refreshToken,
            resource: server.resource,
        });
    } catch {
        throw new SignInRequiredError(endpoint, "expired");
    }
    server.accessToken = tokens.accessToken;
    server.refreshToken = tokens.refreshToken || server.refreshToken;
    server.expiresAt = tokens.expiresAt;
    server.appId = tokens.appId || server.appId;
    await store.save(credentials);
    return server;
}
