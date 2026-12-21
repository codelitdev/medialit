import { afterEach, describe, expect, test } from "bun:test";
import { getPublicApiBase } from "./api-base";

const saved = {
    PUBLIC_API_URL: process.env.PUBLIC_API_URL,
    API_SERVER: process.env.API_SERVER,
};

function setEnv(env: { PUBLIC_API_URL?: string; API_SERVER?: string }) {
    for (const key of ["PUBLIC_API_URL", "API_SERVER"] as const) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
    }
}

afterEach(() => setEnv(saved));

describe("getPublicApiBase", () => {
    test("a public URL on a real domain is used as is", () => {
        setEnv({
            PUBLIC_API_URL: "https://medialit.example.com/",
            API_SERVER: "http://medialit:8000",
        });
        expect(
            getPublicApiBase(new Headers({ host: "app.medialit.example.com" })),
        ).toBe("https://medialit.example.com");
    });

    test("the Docker Compose trial shows the public URL, not the internal one", () => {
        setEnv({
            PUBLIC_API_URL: "http://api.localtest.me",
            API_SERVER: "http://medialit:8000",
        });
        expect(
            getPublicApiBase(new Headers({ host: "app.localtest.me" })),
        ).toBe("http://api.localtest.me");
    });

    test("a local public URL gives way to the host the dashboard was opened on", () => {
        setEnv({ PUBLIC_API_URL: "http://localhost:8000" });
        expect(
            getPublicApiBase(new Headers({ host: "192.168.1.20:3000" })),
        ).toBe("http://192.168.1.20:8000");
    });

    test("with nothing configured, it falls back to the API_SERVER, then the default", () => {
        setEnv({ API_SERVER: "http://127.0.0.1:9000" });
        expect(getPublicApiBase(new Headers())).toBe("http://127.0.0.1:9000");
        setEnv({});
        expect(getPublicApiBase(new Headers())).toBe("http://127.0.0.1:8000");
    });
});
