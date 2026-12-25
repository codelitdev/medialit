const MIME_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

/* Types a browser guesses from the bytes instead, so they can end up as
   HTML. */
const SNIFFED_TYPES = new Set(["unknown/unknown", "application/unknown"]);

/**
 * `attachment` for a file a browser would run as a page when opened: HTML,
 * SVG and other XML, multipart, and types it can't read. Stored with the
 * object, so opening its URL downloads it. Images still show in `<img>`,
 * which ignores this. Undefined for everything else.
 *
 * The type comes from whoever uploaded the file, so it can't be trusted.
 */
export function contentDisposition(
    contentType: string | undefined,
): "attachment" | undefined {
    if (contentType === undefined) return undefined;
    const type = contentType.split(";")[0].trim().toLowerCase();
    const active =
        !MIME_TYPE.test(type) ||
        SNIFFED_TYPES.has(type) ||
        type === "text/html" ||
        type === "text/xsl" ||
        type.endsWith("/xml") ||
        type.endsWith("+xml") ||
        type.startsWith("multipart/");
    return active ? "attachment" : undefined;
}
