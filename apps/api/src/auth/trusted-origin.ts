import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Browser origins, besides the dashboard's, allowed to use the session. */
export function extraTrustedOrigins(
    env: NodeJS.ProcessEnv = process.env,
): string[] {
    return (env.AUTH_TRUSTED_ORIGINS ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);
}

function originOf(url: string): string | undefined {
    try {
        return new URL(url).origin;
    } catch {
        return undefined;
    }
}

/**
 * Refuses a change to a route that signs in with the session cookie when a
 * browser sends it from an origin we don't trust. SameSite does not cover
 * this: the cookie also goes along with requests from sibling subdomains,
 * such as the one that serves files.
 *
 * Browsers always name the page's origin on these requests. The dashboard's
 * own server calls send neither header, and pass.
 */
export function requireTrustedOrigin(trusted: Array<string | undefined>) {
    const origins = new Set(
        trusted.map((url) => url && originOf(url)).filter(Boolean),
    );
    return (req: Request, res: Response, next: NextFunction) => {
        if (SAFE_METHODS.has(req.method)) return next();
        const origin = req.get("origin");
        const site = req.get("sec-fetch-site");
        const allowed =
            origin === undefined
                ? site === undefined ||
                  site === "same-origin" ||
                  site === "none"
                : origins.has(origin);
        if (allowed) return next();
        res.status(403).json({ error: "Untrusted origin" });
    };
}
