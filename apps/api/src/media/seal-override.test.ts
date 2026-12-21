import { test } from "node:test";
import assert from "node:assert/strict";
import {
    captionsInEffect,
    isOverride,
    webpInEffect,
    withOverride,
} from "./processing-plan.js";
import { sealMediaSchema } from "./schemas.js";

const app = {
    videoStreaming: "hls" as const,
    hlsRenditions: ["720p" as const],
};

test("an override replaces only the fields it sets", () => {
    assert.deepEqual(withOverride(app, { videoStreaming: "off" }), {
        videoStreaming: "off",
        hlsRenditions: ["720p"],
    });
    assert.deepEqual(withOverride(app, {}), app);
    assert.deepEqual(withOverride(app, undefined), app);
    assert.equal(isOverride({ videoStreaming: "mp4" }), true);
    assert.equal(isOverride({}), false);
    assert.equal(isOverride(undefined), false);
    assert.equal(isOverride({ generateCaptions: false }), true);
    assert.equal(isOverride({ useWebP: false }), true);
});

test("WebP: the override wins, then the app's setting, then off", () => {
    assert.equal(webpInEffect(true, { useWebP: false }), false);
    assert.equal(webpInEffect(false, { useWebP: true }), true);
    assert.equal(webpInEffect(null, { useWebP: true }), true);
    assert.equal(webpInEffect(true, {}), true);
    assert.equal(webpInEffect(true, undefined), true);
    assert.equal(webpInEffect(undefined, undefined), false);
});

test("captions: the override wins, then the app's setting, then off", () => {
    assert.equal(captionsInEffect(true, { generateCaptions: false }), false);
    assert.equal(captionsInEffect(false, { generateCaptions: true }), true);
    assert.equal(captionsInEffect(true, {}), true);
    assert.equal(captionsInEffect(null, undefined), false);
});

test("the seal body: optional, with a strict processing object", () => {
    const valid = (body: unknown) => !sealMediaSchema.validate(body).error;
    // Clients from before phase 2 send nothing, or other fields.
    assert.ok(valid({}));
    assert.ok(valid({ somethingElse: 1 }));
    assert.ok(valid({ processing: null }));
    assert.ok(valid({ processing: {} }));
    assert.ok(valid({ processing: { videoStreaming: "off" } }));
    assert.ok(valid({ processing: { videoStreaming: "mp4" } }));
    assert.ok(valid({ processing: { generateCaptions: true } }));
    assert.ok(!valid({ processing: { generateCaptions: "yes" } }));
    assert.ok(valid({ processing: { useWebP: false } }));
    assert.ok(!valid({ processing: { useWebP: "false" } }));
    // A typo or a bad value is refused, not ignored.
    assert.ok(!valid({ processing: { videoStreming: "off" } }));
    assert.ok(!valid({ processing: { videoStreaming: "dash" } }));
    assert.ok(!valid({ processing: "off" }));
});
