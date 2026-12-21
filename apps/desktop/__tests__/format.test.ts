import { describe, expect, test } from "bun:test";
import { computerTrash } from "../ui/format";

describe("settings window text", () => {
    test("names the Trash on a Mac and the recycle bin on Windows", () => {
        expect(
            computerTrash(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
            ),
        ).toBe("the Trash");
        expect(
            computerTrash(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0",
            ),
        ).toBe("the recycle bin");
    });
});
