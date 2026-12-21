import type { NextFunction, Response } from "express";
import { DATA_READ_SCOPE, DATA_WRITE_SCOPE } from "./options";
import type { ApiKeyAccessLevel } from "../db/schema/domain";

export type DataScope = typeof DATA_READ_SCOPE | typeof DATA_WRITE_SCOPE;

/** The scopes a key's access level grants. Keys made before access levels
 * existed are `read_write` and keep full access to their app. */
export function apiKeyScopes(access: ApiKeyAccessLevel): string[] {
    return access === "read"
        ? [DATA_READ_SCOPE]
        : [DATA_READ_SCOPE, DATA_WRITE_SCOPE];
}

/** MCP tools declare a risk; anything that is not a read needs write. */
export function toolScope(risk: "read" | "write" | "destructive"): DataScope {
    return risk === "read" ? DATA_READ_SCOPE : DATA_WRITE_SCOPE;
}

export function hasScope(
    scopes: readonly string[] | undefined,
    scope: DataScope,
): boolean {
    return Boolean(scopes?.includes(scope));
}

export function insufficientScopeMessage(
    scope: DataScope,
    credential: "oauth" | "apikey" = "oauth",
): string {
    if (credential === "apikey") {
        return `This API key lacks the ${scope} scope: it is read-only. Use a read and write key.`;
    }
    return `This token lacks the ${scope} scope. Re-authorize the client to grant it.`;
}

/** Run after the auth middleware, which sets `req.scopes`. */
export function requireScope(scope: DataScope) {
    return (req: any, res: Response, next: NextFunction): void => {
        if (hasScope(req.scopes, scope)) {
            next();
            return;
        }
        res.setHeader(
            "WWW-Authenticate",
            `Bearer error="insufficient_scope", scope="${scope}"`,
        );
        res.status(403).json({
            error: "insufficient_scope",
            error_description: insufficientScopeMessage(
                scope,
                req.apiKeyId ? "apikey" : "oauth",
            ),
        });
    };
}
