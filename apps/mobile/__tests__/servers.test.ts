/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { serverAddress, serverName } from "../src/servers";

describe("serverAddress", () => {
    test("adds https and drops trailing slashes", () => {
        expect(serverAddress("media.example.com")).toBe(
            "https://media.example.com",
        );
        expect(serverAddress("  https://media.example.com/ ")).toBe(
            "https://media.example.com",
        );
    });

    test("keeps a port and a path", () => {
        expect(serverAddress("example.com:8443/medialit/")).toBe(
            "https://example.com:8443/medialit",
        );
    });

    test("drops a query and fragment", () => {
        expect(serverAddress("https://media.example.com/?x=1#y")).toBe(
            "https://media.example.com",
        );
    });

    test("allows http only on a local network", () => {
        expect(serverAddress("http://192.168.1.20:8000")).toBe(
            "http://192.168.1.20:8000",
        );
        expect(serverAddress("http://nas.local")).toBe("http://nas.local");
        expect(() => serverAddress("http://media.example.com")).toThrow(
            /https/,
        );
    });

    test("refuses what isn't a server address", () => {
        expect(() => serverAddress("")).toThrow(/Enter/);
        expect(() => serverAddress("ftp://media.example.com")).toThrow(/https/);
        expect(() => serverAddress("media")).toThrow(/full address/);
    });
});

describe("serverName", () => {
    test("shows the host and path", () => {
        expect(serverName("https://media.example.com")).toBe(
            "media.example.com",
        );
        expect(serverName("https://example.com:8443/medialit")).toBe(
            "example.com:8443/medialit",
        );
    });
});
