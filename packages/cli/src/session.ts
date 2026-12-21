import { MediaLit } from "medialit";
import { freshCredentials, SignInRequiredError } from "@medialit/auth";
import {
    credentialStore,
    DEFAULT_ENDPOINT,
    loadCredentials,
    normalizeEndpoint,
} from "./credentials";

export async function resolveEndpoint(flag?: string): Promise<string> {
    if (flag) return normalizeEndpoint(flag);
    if (process.env.MEDIALIT_ENDPOINT) {
        return normalizeEndpoint(process.env.MEDIALIT_ENDPOINT);
    }
    return (await loadCredentials()).current || DEFAULT_ENDPOINT;
}

/**
 * A client for the given server. `MEDIALIT_API_KEY` wins, for CI; otherwise
 * the login saved by `medialit login`, refreshed when it is about to expire.
 */
export async function getClient(
    endpointFlag?: string,
): Promise<{ client: MediaLit; endpoint: string }> {
    const endpoint = await resolveEndpoint(endpointFlag);
    if (process.env.MEDIALIT_API_KEY) {
        return {
            client: new MediaLit({
                apiKey: process.env.MEDIALIT_API_KEY,
                endpoint,
            }),
            endpoint,
        };
    }

    let server;
    try {
        server = await freshCredentials(credentialStore(), endpoint);
    } catch (err) {
        if (err instanceof SignInRequiredError) {
            throw new Error(
                err.reason === "expired"
                    ? "Your login has expired. Run `medialit login` again."
                    : `Not logged in to ${endpoint}. Run \`medialit login\` first.`,
            );
        }
        throw err;
    }

    return {
        client: new MediaLit({ accessToken: server.accessToken, endpoint }),
        endpoint,
    };
}
