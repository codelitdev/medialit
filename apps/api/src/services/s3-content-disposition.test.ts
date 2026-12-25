import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";

let s3: typeof import("./s3");

before(async () => {
    // Read on import; the client refuses to start without one.
    process.env.CLOUD_REGION ||= "us-east-1";
    s3 = await import("./s3");
});

/** The input of the only command `run` sends. */
async function sent(run: () => Promise<unknown>) {
    const send = mock.method(S3Client.prototype, "send", async () => ({}));
    await run();
    assert.equal(send.mock.callCount(), 1);
    const [command] = send.mock.calls[0].arguments as unknown as [
        { input: Record<string, unknown> },
    ];
    return command.input;
}

afterEach(() => mock.restoreAll());

for (const [type, expected] of [
    ["text/html", "attachment"],
    ["image/png", undefined],
] as const) {
    test(`${type} is written with ${expected ?? "no"} Content-Disposition`, async () => {
        const Body = Buffer.from("x");
        const put = await sent(() =>
            s3.putObject({ Key: "k", Body, ContentType: type }),
        );
        assert.equal(put.ContentDisposition, expected);
        mock.restoreAll();

        const copy = await sent(() =>
            s3.copyObject({
                sourceKey: "a",
                destinationKey: "b",
                ContentType: type,
                CacheControl: "max-age=1",
            }),
        );
        assert.equal(copy.MetadataDirective, "REPLACE");
        assert.equal(copy.ContentDisposition, expected);
        mock.restoreAll();

        const upload = s3.streamToObject({ Key: "k", Body, ContentType: type });
        const params = (
            upload as unknown as { params: Record<string, unknown> }
        ).params;
        assert.equal(params.ContentDisposition, expected);
    });
}
