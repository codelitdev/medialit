import { homedir } from "node:os";
import { join } from "node:path";
import { fileStore, type Credentials } from "@medialit/auth";

export { normalizeEndpoint } from "@medialit/auth";
export type { Credentials, ServerCredentials } from "@medialit/auth";

export const DEFAULT_ENDPOINT = "https://api.medialit.cloud";

export function configDir(): string {
    if (process.env.MEDIALIT_CONFIG_DIR) return process.env.MEDIALIT_CONFIG_DIR;
    if (process.platform === "win32") {
        return join(
            process.env.APPDATA || join(homedir(), "AppData", "Roaming"),
            "medialit",
        );
    }
    return join(
        process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
        "medialit",
    );
}

/**
 * The CLI keeps its login in a file so it works on servers and in CI, where
 * there is no keychain. The config dir is read on every call so tests can
 * point it somewhere else.
 */
export const credentialStore = () =>
    fileStore(join(configDir(), "credentials.json"));

export const loadCredentials = (): Promise<Credentials> =>
    credentialStore().load();

export const saveCredentials = (credentials: Credentials): Promise<void> =>
    credentialStore().save(credentials);
