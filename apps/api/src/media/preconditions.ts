/**
 * Conditional writes (issue #309): a client sends back the `version` it
 * last saw, and the write happens only if the media is still at it.
 */
import { findSealedMediaAtPath, type IfVersion } from "@/db";
import type { PathTakenError } from "./media-path";
import { PreconditionFailedError } from "./replace";

/** An If-Match header that isn't a version or "*". */
export class InvalidIfMatchError extends Error {
    readonly status = 400;
    constructor() {
        super(
            'If-Match must be the media\'s version as an ETag, such as "3", or *.',
        );
        this.name = "InvalidIfMatchError";
    }
}

/**
 * The precondition an If-Match header asks for: undefined without one, "*"
 * for any version, or the version from an ETag such as `"3"`. A bare `3` is
 * accepted too. Throws `InvalidIfMatchError` for anything else, including
 * weak ETags and lists, which no media version matches.
 */
export function parseIfMatch(header: unknown): IfVersion | undefined {
    if (header === undefined || header === null) return undefined;
    const text = String(header).trim();
    if (!text) return undefined;
    if (text === "*") return "*";
    // Up to nine digits, so it fits the version column.
    const match = /^(?:"([1-9][0-9]{0,8})"|([1-9][0-9]{0,8}))$/.exec(text);
    if (!match) throw new InvalidIfMatchError();
    return Number(match[1] ?? match[2]);
}

/** A media's version as an ETag header value. */
export function versionETag(version: number): string {
    return `"${version}"`;
}

/** The body of a 412: the error and the media's current version, null
 * when it is gone. */
export function preconditionFailedBody(err: PreconditionFailedError): {
    error: string;
    version: number | null;
} {
    return { error: err.message, version: err.version };
}

/** The body of a 409 for a taken path: the error and, when it can still be
 * found, the media at that path, so a client can decide to replace it. */
export async function pathTakenBody(
    err: PathTakenError,
    appId: string,
): Promise<{
    error: string;
    existing?: { mediaId: string; version: number; sha256: string | null };
}> {
    const slash = err.path.lastIndexOf("/");
    const existing =
        slash < 0
            ? null
            : await findSealedMediaAtPath({
                  appId,
                  folder: err.path.slice(0, slash) || "/",
                  fileName: err.path.slice(slash + 1),
              }).catch(() => null);
    return { error: err.message, ...(existing ? { existing } : {}) };
}
