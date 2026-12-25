/**
 * JSON for a response header. Headers can't hold characters above U+00FF, so
 * anything outside plain ASCII is escaped; `JSON.parse` reads it back as is.
 */
export function toHeaderJson(value: unknown): string {
    return JSON.stringify(value).replace(
        /[^\x20-\x7e]/g,
        (character) =>
            `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}
