export const PRODUCTION_API_URL = "https://api.medialit.cloud";

/** MediaLit Cloud, where Sign in goes. Any other server, QA included, is
 * signed in to as a self-hosted one. `EXPO_PUBLIC_MEDIALIT_API_URL`
 * overrides it when the app is bundled. After sign-in, the app talks to the
 * account's own server. */
export const DEFAULT_SERVER = (
    process.env.EXPO_PUBLIC_MEDIALIT_API_URL || PRODUCTION_API_URL
).replace(/\/+$/, "");

/** The app's URL scheme, as in app.json. */
export const SCHEME = "medialit";

/** Shown on the consent screen and in the account's list of apps. */
export const CLIENT_NAME = "MediaLit for iOS and Android";

/** As the desktop app and the CLI ask for. */
export const SCOPES = [
    "openid",
    "email",
    "offline_access",
    "data:read",
    "data:write",
];
