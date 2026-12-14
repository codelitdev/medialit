/**
 * Signing in to MediaLit with OAuth, the way the desktop app and the CLI do
 * (`@medialit/auth`): discovery, dynamic client registration as a native
 * app, then the authorization code flow with PKCE. The user signs in and
 * picks a MediaLit app in the browser, which returns to this app at
 * `medialit://oauth/callback`.
 *
 * `@medialit/auth` itself can't run here: it waits for the browser on a
 * loopback HTTP server and hashes with `node:crypto`. The steps are the
 * same, and `expo-auth-session` does the browser part.
 */
import { isRunningInExpoGo } from "expo";
import Constants from "expo-constants";
import * as AuthSession from "expo-auth-session";
import { Platform } from "react-native";
import { CLIENT_NAME, DEFAULT_SERVER, SCHEME, SCOPES } from "./config";
import { serverName } from "./servers";
import { secure } from "./secure";
import { storage } from "./storage";

interface ServerMetadata {
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint?: string;
    revocationEndpoint?: string;
    userinfoEndpoint?: string;
    /** The audience to request tokens for. */
    resource: string;
}

/** Who is signed in. Tokens stay in `secure`; this is the rest. */
export interface Account {
    /** The MediaLit server the account is on. */
    endpoint: string;
    clientId: string;
    resource: string;
    tokenEndpoint: string;
    revocationEndpoint?: string;
    expiresAt?: number;
    email?: string;
    appId?: string;
}

export class SignedOutError extends Error {
    constructor() {
        super("Sign in again to keep uploading");
    }
}

const ACCOUNT_KEY = "medialit.account";
const ACCESS_KEY = "medialit.access";
const REFRESH_KEY = "medialit.refresh";
const CLIENT_KEY = "medialit.client";
/** Refresh this long before the access token runs out. */
const REFRESH_MARGIN_MS = 60 * 1000;

/** Where the browser returns to: `medialit://oauth/callback` in a build of
 * the app, `exp://<dev server>/--/oauth/callback` in Expo Go (which can't
 * receive `medialit://`), and the page's own address on web. */
export function redirectUri(): string {
    // Expo Go reports itself as a bare build (`Constants.executionEnvironment`),
    // so `makeRedirectUri` would answer `medialit://` there too. Ask Expo Go's
    // own module instead, and build its address from the dev server's.
    const devServer = Constants.expoConfig?.hostUri;
    if (Platform.OS !== "web" && isRunningInExpoGo() && devServer) {
        return `exp://${devServer}/--/oauth/callback`;
    }
    return AuthSession.makeRedirectUri({
        native: `${SCHEME}://oauth/callback`,
        path: "oauth/callback",
    });
}

/** The redirect to register. The server accepts any port on a loopback
 * address (RFC 8252), so a web build on another port still matches. */
export function registeredRedirect(uri: string): string {
    const url = new URL(uri);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol === "http:" && loopback && url.port) {
        url.port = "";
        return url.toString();
    }
    return uri;
}

/** Finds the server's OAuth endpoints the same way MCP clients do. */
async function discover(endpoint: string): Promise<ServerMetadata> {
    const resource = await getJson(
        `${endpoint}/.well-known/oauth-protected-resource`,
    );
    const issuer = resource.authorization_servers?.[0];
    if (!issuer) {
        throw new Error(`${endpoint} does not support signing in with OAuth`);
    }
    const issuerUrl = new URL(issuer);
    const path = issuerUrl.pathname === "/" ? "" : issuerUrl.pathname;
    const server = await getJson(
        `${issuerUrl.origin}/.well-known/oauth-authorization-server${path}`,
    );
    return {
        authorizationEndpoint: server.authorization_endpoint,
        tokenEndpoint: server.token_endpoint,
        registrationEndpoint: server.registration_endpoint,
        revocationEndpoint: server.revocation_endpoint,
        userinfoEndpoint: server.userinfo_endpoint,
        resource: resource.resource,
    };
}

/** Registers this app once per server and redirect, and remembers it. */
async function clientIdFor(
    server: string,
    metadata: ServerMetadata,
    redirect: string,
): Promise<string> {
    const cacheKey = `${server} ${redirect}`;
    const cached = JSON.parse((await storage.get(CLIENT_KEY)) || "{}");
    if (cached[cacheKey]) return cached[cacheKey];
    if (!metadata.registrationEndpoint) {
        throw new Error("This server does not let the app register itself");
    }
    const response = await reach(metadata.registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            client_name: CLIENT_NAME,
            application_type: "native",
            redirect_uris: [registeredRedirect(redirect)],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            scope: SCOPES.join(" "),
        }),
    });
    const body = await readJson(response);
    if (!response.ok || !body.client_id) {
        throw new Error(
            `Could not register the app: ${errorMessage(body, response)}`,
        );
    }
    await storage.set(
        CLIENT_KEY,
        JSON.stringify({ ...cached, [cacheKey]: body.client_id }),
    );
    return body.client_id;
}

/** What the web build keeps while the page is away signing in. */
interface PendingWebSignIn {
    server: string;
    metadata: ServerMetadata;
    clientId: string;
    redirect: string;
    state: string;
    codeVerifier: string;
}

const PENDING_KEY = "medialit.pending-sign-in";

/** Opens the browser to sign in. Resolves with the account, or null when
 * the user closes the browser. On web the page itself goes to the sign-in
 * page and `finishWebSignIn` completes it on return, since a popup can be
 * blocked. */
export async function signIn(
    server: string = DEFAULT_SERVER,
): Promise<Account | null> {
    const metadata = await discover(server);
    const redirect = redirectUri();
    const clientId = await clientIdFor(server, metadata, redirect);
    const request = new AuthSession.AuthRequest({
        clientId,
        redirectUri: redirect,
        scopes: SCOPES,
        usePKCE: true,
        extraParams: { resource: metadata.resource },
    });
    if (Platform.OS === "web") {
        const url = await request.makeAuthUrlAsync({
            authorizationEndpoint: metadata.authorizationEndpoint,
        });
        const pending: PendingWebSignIn = {
            server,
            metadata,
            clientId,
            redirect,
            state: request.state,
            codeVerifier: request.codeVerifier ?? "",
        };
        sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
        window.location.assign(url);
        return new Promise(() => undefined);
    }
    const result = await request.promptAsync({
        authorizationEndpoint: metadata.authorizationEndpoint,
    });
    if (result.type === "cancel" || result.type === "dismiss") return null;
    if (result.type !== "success") {
        const error =
            result.type === "error"
                ? result.params.error_description || result.error?.message
                : undefined;
        throw new Error(error || "Signing in did not finish");
    }
    return finishSignIn(
        server,
        metadata,
        clientId,
        redirect,
        result.params.code,
        request.codeVerifier,
    );
}

/** On web, completes a sign-in when the page comes back from the sign-in
 * page with a code. Null when the page isn't returning from one. */
export async function finishWebSignIn(): Promise<Account | null> {
    if (Platform.OS !== "web") return null;
    const raw = sessionStorage.getItem(PENDING_KEY);
    const params = new URLSearchParams(window.location.search);
    if (!raw || !params.has("state")) return null;
    sessionStorage.removeItem(PENDING_KEY);
    window.history.replaceState(null, "", "/");
    const pending = JSON.parse(raw) as PendingWebSignIn;
    if (params.get("state") !== pending.state) {
        throw new Error("The sign-in response did not match. Sign in again.");
    }
    const code = params.get("code");
    if (!code) {
        throw new Error(
            params.get("error_description") ||
                params.get("error") ||
                "Signing in did not finish",
        );
    }
    return finishSignIn(
        pending.server ?? DEFAULT_SERVER,
        pending.metadata,
        pending.clientId,
        pending.redirect,
        code,
        pending.codeVerifier,
    );
}

async function finishSignIn(
    server: string,
    metadata: ServerMetadata,
    clientId: string,
    redirect: string,
    code: string,
    codeVerifier: string | undefined,
): Promise<Account> {
    if (!codeVerifier) throw new Error("Signing in lost its PKCE key");
    const tokens = await requestTokens(metadata.tokenEndpoint, {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirect,
        client_id: clientId,
        code_verifier: codeVerifier,
        resource: metadata.resource,
    });
    const email =
        tokens.email ??
        (metadata.userinfoEndpoint
            ? await fetchEmail(metadata.userinfoEndpoint, tokens.accessToken)
            : undefined);
    const account: Account = {
        endpoint: server,
        clientId,
        resource: metadata.resource,
        tokenEndpoint: metadata.tokenEndpoint,
        revocationEndpoint: metadata.revocationEndpoint,
        expiresAt: tokens.expiresAt,
        email,
        appId: tokens.appId,
    };
    await save(account, tokens);
    return account;
}

/** The signed-in account, if any. */
export async function currentAccount(): Promise<Account | null> {
    const raw = await secure.get(ACCOUNT_KEY);
    return raw ? (JSON.parse(raw) as Account) : null;
}

/** The server of the signed-in account, which the app's calls go to. */
export async function signedInServer(): Promise<string> {
    const account = await currentAccount();
    if (!account) throw new SignedOutError();
    return account.endpoint;
}

/**
 * Checks that an address is a MediaLit server the app can sign in to,
 * before the browser opens. Throws a message to show when it isn't.
 */
export async function checkServer(server: string): Promise<void> {
    const name = serverName(server);
    let response: Response;
    try {
        response = await fetch(
            `${server}/.well-known/oauth-protected-resource`,
        );
    } catch {
        throw new Error(
            `${name} can't be reached. Check the address and your connection.`,
        );
    }
    const resource = await readJson(response);
    if (!response.ok || !resource.authorization_servers?.[0]) {
        throw new Error(`${name} doesn't look like a MediaLit server.`);
    }
    let metadata: ServerMetadata;
    try {
        metadata = await discover(server);
    } catch {
        throw new Error(`${name} doesn't look like a MediaLit server.`);
    }
    if (!metadata.registrationEndpoint) {
        throw new Error(
            `${name} doesn't let apps sign in. Ask whoever runs it to allow app sign-in.`,
        );
    }
}

let refreshing: Promise<string> | null = null;

/** A current access token, refreshed when it is about to run out. Throws
 * `SignedOutError` when the account is gone or the refresh is refused. */
export async function accessToken(): Promise<string> {
    const account = await currentAccount();
    const token = await secure.get(ACCESS_KEY);
    if (!account || !token) throw new SignedOutError();
    if (
        !account.expiresAt ||
        Date.now() < account.expiresAt - REFRESH_MARGIN_MS
    ) {
        return token;
    }
    refreshing ??= refresh(account).finally(() => {
        refreshing = null;
    });
    return refreshing;
}

async function refresh(account: Account): Promise<string> {
    const refreshToken = await secure.get(REFRESH_KEY);
    if (!refreshToken) throw new SignedOutError();
    let tokens: Tokens;
    try {
        tokens = await requestTokens(account.tokenEndpoint, {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: account.clientId,
            resource: account.resource,
        });
    } catch (error) {
        if (error instanceof TokenError && error.status < 500) {
            await forget();
            throw new SignedOutError();
        }
        throw error;
    }
    await save(
        { ...account, expiresAt: tokens.expiresAt },
        { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken },
    );
    return tokens.accessToken;
}

/** Revokes the refresh token, best effort, and forgets the account. */
export async function signOut(): Promise<void> {
    const account = await currentAccount();
    const refreshToken = await secure.get(REFRESH_KEY);
    if (account?.revocationEndpoint && refreshToken) {
        await fetch(account.revocationEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                token: refreshToken,
                token_type_hint: "refresh_token",
                client_id: account.clientId,
            }).toString(),
        }).catch(() => undefined);
    }
    await forget();
}

async function forget(): Promise<void> {
    await Promise.all([
        secure.remove(ACCOUNT_KEY),
        secure.remove(ACCESS_KEY),
        secure.remove(REFRESH_KEY),
    ]);
}

interface Tokens {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
    email?: string;
    appId?: string;
}

class TokenError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

async function save(account: Account, tokens: Tokens): Promise<void> {
    await secure.set(ACCESS_KEY, tokens.accessToken);
    if (tokens.refreshToken) await secure.set(REFRESH_KEY, tokens.refreshToken);
    await secure.set(ACCOUNT_KEY, JSON.stringify(account));
}

async function requestTokens(
    tokenEndpoint: string,
    params: Record<string, string>,
): Promise<Tokens> {
    const response = await reach(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
    });
    const body = await readJson(response);
    if (!response.ok || !body.access_token) {
        throw new TokenError(errorMessage(body, response), response.status);
    }
    return {
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
        expiresAt: body.expires_in
            ? Date.now() + body.expires_in * 1000
            : undefined,
        email: jwtClaim(body.id_token, "email"),
        appId: jwtClaim(body.access_token, "app_id"),
    };
}

/** Only for showing who is signed in, so failures are ignored. */
async function fetchEmail(
    userinfoEndpoint: string,
    token: string,
): Promise<string | undefined> {
    try {
        const response = await reach(userinfoEndpoint, {
            headers: { authorization: `Bearer ${token}` },
        });
        const body = await readJson(response);
        return typeof body.email === "string" ? body.email : undefined;
    } catch {
        return undefined;
    }
}

/** Reads a claim without verifying the token. Only for display. */
export function jwtClaim(token: unknown, name: string): string | undefined {
    if (typeof token !== "string") return undefined;
    const payload = token.split(".")[1];
    if (!payload) return undefined;
    try {
        const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
        const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
        const value = JSON.parse(atob(padded))[name];
        return typeof value === "string" ? value : undefined;
    } catch {
        return undefined;
    }
}

async function getJson(url: string) {
    const response = await reach(url);
    if (!response.ok) {
        throw new Error(`${url} responded with ${response.status}`);
    }
    return response.json();
}

async function readJson(response: Response) {
    return response.json().catch(() => ({}));
}

function errorMessage(body: any, response: Response): string {
    return (
        body?.error_description ||
        body?.error ||
        `the server responded with ${response.status}`
    );
}

/** `fetch`, with a readable error when the API can't be reached. A web
 * build also lands here when the API refuses its origin (CORS). */
async function reach(url: string, init?: RequestInit): Promise<Response> {
    try {
        return await fetch(url, init);
    } catch {
        throw new Error(
            Platform.OS === "web"
                ? "MediaLit can't be reached from this page. Check the connection, or that the API allows this origin."
                : "MediaLit can't be reached. Check the connection.",
        );
    }
}
