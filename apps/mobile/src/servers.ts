/** Reading a MediaLit server address as people type it. */

export class ServerAddressError extends Error {}

/** Private and local hosts, where a home server may run without HTTPS. */
function isLocal(hostname: string): boolean {
    return (
        hostname === "localhost" ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".localhost") ||
        /^127\./.test(hostname) ||
        /^10\./.test(hostname) ||
        /^192\.168\./.test(hostname) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
        hostname === "[::1]"
    );
}

/**
 * The API address for what someone typed: `media.example.com` is
 * `https://media.example.com`, and a path is kept for a server under one.
 * HTTP is allowed only for local addresses, since the app sends its sign-in
 * tokens there.
 */
export function serverAddress(input: string): string {
    const text = input.trim();
    if (!text) throw new ServerAddressError("Enter your server's address.");
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
        ? text
        : `https://${text}`;
    let url: URL;
    try {
        url = new URL(withScheme);
    } catch {
        throw new ServerAddressError("That isn't a web address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new ServerAddressError("Use an https:// address.");
    }
    if (!url.hostname || !/[.:[]|^localhost$/.test(url.hostname)) {
        throw new ServerAddressError(
            "Enter the full address, like media.example.com.",
        );
    }
    if (url.protocol === "http:" && !isLocal(url.hostname)) {
        throw new ServerAddressError(
            "Use https://. Plain http:// is allowed only on your own network.",
        );
    }
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host}${path}`;
}

/** `media.example.com`, for showing a server. */
export function serverName(address: string): string {
    try {
        const url = new URL(address);
        const path = url.pathname.replace(/\/+$/, "");
        return `${url.host}${path}`;
    } catch {
        return address;
    }
}
