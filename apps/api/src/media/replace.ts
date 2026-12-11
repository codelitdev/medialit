/**
 * Replacement uploads (issue #308): an upload that names a sealed media in
 * the same app, whose content it replaces when it is sealed. The media keeps
 * its ID, URLs, path, caption and access.
 */
import path from "node:path";
import { findReplaceTarget, type MediaRecord } from "@/db";

/** The media to replace isn't a sealed media in the app. */
export class ReplaceTargetGoneError extends Error {
    readonly status = 404;
    constructor(mediaId: string) {
        super(`The media to replace was not found: ${mediaId}`);
    }
}

/** The media to replace is still processing, or another replacement of
 * it is being sealed. */
export class MediaBusyError extends Error {
    readonly status = 409;
    constructor(mediaId: string) {
        super(
            `The media is still processing or being replaced: ${mediaId}. Replace it once that has finished.`,
        );
    }
}

/** The replacement can't be used for this media. */
export class ReplaceRejectedError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403,
    ) {
        super(message);
    }
}

/** A file name's extension, lowercase, without the dot; "" without one. */
export function extensionOf(fileName: string): string {
    return path.extname(fileName).replace(".", "").toLowerCase();
}

/** True for a value a form field or tus metadata may carry for `replaces`. */
export function replacesValue(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Checks a replacement upload before its bytes are kept and returns the
 * media it replaces. Throws `ReplaceTargetGoneError` (404) when there is no
 * such sealed media in the app, and `ReplaceRejectedError` when the new
 * file's extension differs from the media's (400), or the upload's
 * signature wasn't minted to replace this media (403).
 *
 * `signature` is the upload's signature, when it came with one: only a
 * signature minted with `replaces` set to this media can replace it.
 */
export async function resolveReplacement(input: {
    userId: string;
    appId: string;
    mediaId: string;
    originalFileName: string;
    signature?: { replacesMediaId?: string };
}): Promise<MediaRecord> {
    if (input.signature && input.signature.replacesMediaId !== input.mediaId) {
        throw new ReplaceRejectedError(
            "This signature can't replace media. Create a signature with replaces set to the media's ID.",
            403,
        );
    }
    const target = await findReplaceTarget({
        userId: input.userId,
        appId: input.appId,
        mediaId: input.mediaId,
    });
    if (!target) throw new ReplaceTargetGoneError(input.mediaId);
    const expected = extensionOf(target.originalFileName);
    const given = extensionOf(input.originalFileName);
    if (expected !== given) {
        throw new ReplaceRejectedError(
            `The new file must have the same extension as the file it replaces (${expected ? `.${expected}` : "none"}), not ${given ? `.${given}` : "none"}.`,
            400,
        );
    }
    return target;
}

/**
 * Refuses an upload whose signature was minted to replace a media, unless
 * it replaces that media.
 */
export function checkSignatureUse(
    signature: { replacesMediaId?: string } | undefined,
    replaces: string | undefined,
): void {
    if (signature?.replacesMediaId && signature.replacesMediaId !== replaces) {
        throw new ReplaceRejectedError(
            `This signature can only replace media ${signature.replacesMediaId}. Send replaces with that ID.`,
            403,
        );
    }
}
