/**
 * Run against a live API with a dedicated key and no concurrent media writes:
 * MEDIALIT_APIKEY=... MEDIALIT_SERVER=localhost:8000 \
 *   bun --filter @medialit/integration-tests test:cli
 *
 * This runs the built `medialit` command (`test:cli` builds it first) the way
 * CI would, with the API key in
 * MEDIALIT_API_KEY and a throwaway config folder. Set MEDIALIT_CLI to test
 * another build, such as an installed `medialit`. It deletes only media
 * created by this run.
 *
 * `medialit login` needs a browser, so it is not completed here. Set
 * MEDIALIT_CLI_TEST_LOGIN=true to check that login can discover the server,
 * register itself and reach the sign-in page. Each such run registers one
 * OAuth client on the server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
    checkProcessing,
    checkWebhooks,
    generatePng,
    integer,
    type JsonObject,
    object,
    retryRateLimited,
    serverOptions,
    sha256,
    text,
    type WebhookClient,
    WebhookRefused,
} from "./utils";

interface Stats {
    files: number;
    storage: number;
    maxStorage: number;
}

interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

const EXPECTED_CLI_COMMANDS = [
    "folders",
    "get",
    "login",
    "logout",
    "ls",
    "rm",
    "seal",
    "settings",
    "settings set",
    "sync",
    "trash",
    "trash empty --yes",
    "trash restore",
    "trash rm",
    "update",
    "upload",
    "webhooks create",
    "webhooks ls",
    "webhooks rm",
    "webhooks rotate",
    "webhooks secret",
    "webhooks test",
    "webhooks update",
    "whoami",
].sort();

const CLI_PACKAGE = fileURLToPath(new URL("../../cli/", import.meta.url));

export async function runCliIntegrationTests(
    options: {
        apiKey?: string;
        server?: string;
        cli?: string;
        testLogin?: boolean;
        log?: (message: string) => void;
    } = {},
): Promise<void> {
    const { apiKey, base } = serverOptions(options);
    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}`;
    const cli = options.cli ?? process.env.MEDIALIT_CLI;
    const builtCli = join(CLI_PACKAGE, "dist", "index.mjs");
    if (!cli) {
        assert(
            existsSync(builtCli),
            "No CLI to test. Set MEDIALIT_CLI to the medialit command, or run `bun --filter @medialit/cli build` in the MediaLit repository.",
        );
    }
    const testLogin =
        options.testLogin ?? process.env.MEDIALIT_CLI_TEST_LOGIN === "true";
    const log = options.log ?? console.log;
    const group = `__cli_integration_${randomUUID()}`;
    const png = generatePng(64, 36);
    const pending = new Set<string>();
    const workDir = await mkdtemp(join(tmpdir(), "medialit-cli-it-"));
    const configDir = join(workDir, "config");
    let baseline: Stats | undefined;
    let uploadAttempted = false;
    let failure: unknown;
    const cleanupErrors: unknown[] = [];

    function redact(value: string): string {
        return value.split(apiKey!).join("[redacted]");
    }

    /** Runs the CLI as a user would, in its own config folder, waiting out
     * the API's rate limit. */
    function medialit(
        args: string[],
        env: { apiKey?: string | null } = {},
    ): Promise<RunResult> {
        return retryRateLimited(() => spawnCli(args, env), log);
    }

    function spawnCli(
        args: string[],
        env: { apiKey?: string | null },
    ): Promise<RunResult> {
        const [command, commandArgs] = cli
            ? [cli, args]
            : [process.env.MEDIALIT_NODE ?? "node", [builtCli, ...args]];
        const childEnv: NodeJS.ProcessEnv = {
            ...process.env,
            MEDIALIT_CONFIG_DIR: configDir,
            MEDIALIT_ENDPOINT: endpoint,
        };
        delete childEnv.MEDIALIT_API_KEY;
        if (env.apiKey !== null) childEnv.MEDIALIT_API_KEY = apiKey;

        return new Promise((resolve, reject) => {
            const child = spawn(command, commandArgs, {
                env: childEnv,
                stdio: ["ignore", "pipe", "pipe"],
            });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (chunk) => (stdout += chunk));
            child.stderr.on("data", (chunk) => (stderr += chunk));
            const timeout = setTimeout(() => {
                child.kill();
                reject(
                    new Error(`medialit ${args.join(" ")} timed out after 60s`),
                );
            }, 60_000);
            child.on("error", (error) => {
                clearTimeout(timeout);
                reject(error);
            });
            child.on("close", (code) => {
                clearTimeout(timeout);
                resolve({ code, stdout, stderr });
            });
        });
    }

    async function ok(args: string[]): Promise<RunResult> {
        const result = await medialit(args);
        if (result.code !== 0) {
            throw new Error(
                `medialit ${args.join(" ")}: exited with ${result.code}: ${redact(
                    result.stderr,
                ).slice(0, 1000)}`,
            );
        }
        return result;
    }

    /** Deletes a file for good: `rm` moves sealed files to the trash
     * (issue #320), so `trash rm` deletes it from there. An upload never
     * sealed is gone already. */
    async function rmForGood(id: string, flags: string[] = []) {
        const deleted = object(
            await json(["rm", ...flags, "--", id]),
            "rm result",
        );
        const purged = await medialit(["trash", "rm", "--", id]);
        if (purged.code !== 0) {
            assert.match(purged.stderr, /The trash has no media/);
        }
        return deleted;
    }

    /** Media IDs can start with "-", so commands pass them after "--". */
    function withId(command: string, id: string): string[] {
        return [command, "--", id];
    }

    async function json(args: string[]): Promise<unknown> {
        // Options go before "--"; everything after it is positional.
        const end = args.indexOf("--");
        const result = await ok(
            end === -1
                ? [...args, "--json"]
                : [...args.slice(0, end), "--json", ...args.slice(end)],
        );
        try {
            return JSON.parse(result.stdout);
        } catch {
            throw new Error(
                `medialit ${args.join(" ")} --json printed invalid JSON`,
            );
        }
    }

    async function fails(
        args: string[],
        message: RegExp,
        env?: { apiKey?: string | null },
    ): Promise<void> {
        const result = await medialit(args, env);
        assert.equal(
            result.code,
            1,
            `medialit ${args.join(" ")} must exit with 1`,
        );
        assert.match(result.stderr, /^error: /m);
        assert.match(result.stderr, message);
        assert.equal(result.stdout, "", "Errors must not print to stdout");
    }

    async function stats(): Promise<Stats> {
        const info = object(await json(["whoami"]), "whoami");
        assert.equal(info.endpoint, endpoint);
        assert.equal(info.auth, "api-key");
        return {
            files: integer(info.files, "files"),
            storage: integer(info.storage, "storage"),
            maxStorage: integer(info.maxStorage, "maxStorage"),
        };
    }

    async function list(...filters: string[]): Promise<JsonObject[]> {
        const result = await json(["ls", "--group", group, ...filters]);
        assert(Array.isArray(result), "ls --json must print an array");
        return result.map((media) => object(media, "media item"));
    }

    async function checkTotals(bytes: number, files: number): Promise<void> {
        assert(baseline);
        const current = await stats();
        assert.equal(current.maxStorage, baseline.maxStorage);
        assert.equal(current.storage, baseline.storage + bytes);
        assert.equal(current.files, baseline.files + files);
    }

    async function writeImage(name: string): Promise<string> {
        const path = join(workDir, name);
        await writeFile(path, Uint8Array.from(png));
        return path;
    }

    async function download(url: string): Promise<Buffer> {
        const response = await fetch(url, {
            signal: AbortSignal.timeout(30_000),
        });
        assert.equal(
            response.status,
            200,
            `Downloading ${new URL(url).pathname} failed`,
        );
        return Buffer.from(await response.arrayBuffer());
    }

    function checkMedia(
        media: JsonObject,
        expected: { name: string; access: string; caption?: string },
    ): string {
        const mediaId = text(media.mediaId, "mediaId");
        assert.equal(media.originalFileName, expected.name);
        assert.equal(media.mimeType, "image/png");
        assert.equal(media.size, png.length);
        assert.equal(media.sha256, sha256(png), "sha256 of the upload");
        assert.equal(media.access, expected.access);
        assert.equal(media.group, group);
        if (expected.caption) assert.equal(media.caption, expected.caption);
        text(media.file, "file URL");
        return mediaId;
    }

    /** `medialit webhooks …` with --json. A refused URL exits with 1. */
    function webhookClient(): WebhookClient {
        const eventsFlag = (events?: string[]) =>
            events ? ["--events", events.join(",")] : [];
        const enabledFlag = (enabled?: boolean) =>
            enabled === undefined ? [] : [enabled ? "--enable" : "--disable"];
        async function write(args: string[]): Promise<JsonObject> {
            const result = await medialit([...args, "--json"]);
            if (result.code !== 0) {
                if (/^error: .*(url|not allowed)/m.test(result.stderr)) {
                    throw new WebhookRefused(result.stderr);
                }
                throw new Error(
                    `medialit ${args.join(" ")}: ${redact(result.stderr).slice(0, 500)}`,
                );
            }
            return object(JSON.parse(result.stdout));
        }
        return {
            create: (input) =>
                write([
                    "webhooks",
                    "create",
                    input.url,
                    ...eventsFlag(input.events),
                    ...enabledFlag(input.enabled),
                ]),
            list: async () => {
                const result = await json(["webhooks", "ls"]);
                assert(
                    Array.isArray(result),
                    "webhooks ls --json prints an array",
                );
                return result.map((item) => object(item));
            },
            update: (id, input) =>
                input.rotateSecret
                    ? write(["webhooks", "rotate", id])
                    : write([
                          "webhooks",
                          "update",
                          id,
                          ...(input.url ? ["--url", input.url] : []),
                          ...eventsFlag(input.events),
                          ...enabledFlag(input.enabled),
                      ]),
            remove: async (id) => {
                const result = object(await json(["webhooks", "rm", id]));
                assert.deepEqual(result, { deleted: true, id });
            },
            test: async (id) => object(await json(["webhooks", "test", id])),
            reveal: async (id) => {
                const result = object(await json(["webhooks", "secret", id]));
                assert.equal(result.id, id);
                return String(result.secret);
            },
        };
    }

    log(`MediaLit CLI integration run ${group} against ${endpoint}`);
    try {
        const version = (await ok(["--version"])).stdout.trim();
        if (!cli) {
            const pkg = JSON.parse(
                await readFile(join(CLI_PACKAGE, "package.json"), "utf8"),
            );
            assert.equal(version, pkg.version);
        }
        const help = (await ok(["--help"])).stdout;
        const commandsSection = help.split(/\n\s*\n/)[1] ?? "";
        // "webhooks create <url>   Add …" is the command "webhooks create".
        const commands = commandsSection
            .split("\n")
            .slice(1)
            .map((line) =>
                line
                    .trim()
                    .split(/\s{2,}/)[0]
                    .split(/\s+/)
                    .filter((word) => !/^[<[]/.test(word))
                    .join(" "),
            )
            .filter(Boolean)
            .sort();
        assert.deepEqual(
            commands,
            EXPECTED_CLI_COMMANDS,
            "CLI command inventory changed; update this integration test and exercise every command",
        );
        log(
            `PASS medialit ${version}: --version and complete command inventory`,
        );

        await fails(["ls"], /Not logged in to .*medialit login/, {
            apiKey: null,
        });
        await fails(["frobnicate"], /Unknown command "frobnicate"/);
        await fails(["get"], /Pass one media ID/);
        await fails(["upload"], /Pass at least one file/);
        await fails(["upload", join(workDir, "missing.png")], /is not a file/);
        await fails(
            [
                "upload",
                join(workDir, "missing.png"),
                "--video-streaming",
                "dash",
            ],
            /must be off, hls or mp4/,
        );
        log("PASS errors go to stderr with exit code 1");

        baseline = await stats();
        assert(
            baseline.maxStorage - baseline.storage >= png.length * 3,
            "Insufficient available storage for the CLI uploads",
        );
        assert.deepEqual(await list(), [], "Run group already contains media");
        log("PASS whoami with MEDIALIT_API_KEY and ls baseline");

        const tempName = `${group}-temp.png`;
        const caption = `${group}: CLI integration upload`;
        uploadAttempted = true;
        const tempUploads = await json([
            "upload",
            await writeImage(tempName),
            "--temp",
            "--group",
            group,
            "--caption",
            caption,
        ]);
        assert(Array.isArray(tempUploads) && tempUploads.length === 1);
        const tempId = checkMedia(object(tempUploads[0]), {
            name: tempName,
            access: "private",
            caption,
        });
        pending.add(tempId);
        assert.deepEqual(await list(), [], "--temp uploads must stay hidden");
        // The draft takes up storage but is not counted as media.
        await checkTotals(png.length, 0);
        log("PASS upload --temp leaves the upload temporary and hidden");

        // `--video-streaming` overrides the app's setting at seal; for an
        // image it changes nothing, but the server must accept it.
        const sealed = object(
            await json(["seal", "--video-streaming", "off", "--", tempId]),
            "sealed media",
        );
        assert.equal(sealed.mediaId, tempId);
        assert.deepEqual(
            (await list()).map((media) => media.mediaId),
            [tempId],
        );
        await checkTotals(png.length, 1);
        const fetched = object(await json(withId("get", tempId)), "media");
        checkMedia(fetched, { name: tempName, access: "private", caption });
        await checkProcessing(fetched, "sealed");
        const fetchedMetadata = object(fetched.metadata, "metadata");
        assert.equal(fetchedMetadata.kind, "image");
        assert.equal(fetchedMetadata.format, "png");
        const privateUrl = (await ok(withId("get", tempId))).stdout.trim();
        assert.match(privateUrl, /^https?:\/\//);
        assert.deepEqual(await download(privateUrl), png);
        log("PASS seal, get --json, get URL download and storage/count totals");

        // Without --json, stdout carries only URLs so it can be piped.
        const publicNames = [`${group}-a.png`, `${group}-b.png`];
        const human = await ok([
            "upload",
            await writeImage(publicNames[0]),
            await writeImage(publicNames[1]),
            "--public",
            "--group",
            group,
        ]);
        const urls = human.stdout.trim().split("\n");
        assert.equal(urls.length, 2, "upload must print one URL per file");
        for (const url of urls) assert.match(url, /^https?:\/\//);
        const publicIds = publicNames.map((name) => {
            const line = human.stderr
                .split("\n")
                .find((entry) => entry.startsWith(`${name}  `));
            return text(line?.split(/\s+/)[1], `${name} mediaId`);
        });
        publicIds.forEach((id) => pending.add(id));
        for (const url of urls) assert.deepEqual(await download(url), png);
        await checkTotals(png.length * 3, 3);
        log("PASS upload of several files seals them and prints only URLs");

        const publicListed = (await list("--public")).map((m) => m.mediaId);
        assert.deepEqual([...publicListed].sort(), [...publicIds].sort());
        const privateListed = (await list("--private")).map((m) => m.mediaId);
        assert.deepEqual(privateListed, [tempId]);
        const firstPage = await list("--limit", "2", "--page", "1");
        const secondPage = await list("--limit", "2", "--page", "2");
        assert.equal(firstPage.length, 2);
        assert.equal(secondPage.length, 1);
        assert.deepEqual(
            [...firstPage, ...secondPage].map((m) => m.mediaId).sort(),
            [tempId, ...publicIds].sort(),
        );
        const table = (await ok(["ls", "--group", group])).stdout;
        for (const id of [tempId, ...publicIds])
            assert.match(table, new RegExp(id));
        log("PASS ls filters (--public, --private, --group), paging and table");

        for (const id of [tempId, ...publicIds]) {
            const deleted = await rmForGood(id);
            assert.equal(deleted.deleted, true);
            assert.equal(deleted.mediaId, id);
            pending.delete(id);
        }
        await fails(withId("get", tempId), /./);
        assert.deepEqual(await list(), []);
        await checkTotals(0, 0);
        log("PASS rm and restored storage/count totals");

        // Unique paths (issue #306).
        const pathed = (await json([
            "upload",
            await writeImage(`${group}-sea.png`),
            "--path",
            `${group}/Trips/Sea.png`,
        ])) as JsonObject[];
        assert.equal(pathed.length, 1);
        assert.equal(pathed[0].group, `/${group}/Trips`);
        assert.equal(pathed[0].originalFileName, "Sea.png");
        assert.equal(pathed[0].uniquePath, true);
        const dirNames = [`${group}-c.png`, `${group}-d.png`];
        const dirUploads = (await json([
            "upload",
            await writeImage(dirNames[0]),
            await writeImage(dirNames[1]),
            "--dir",
            `${group}/trips/`,
        ])) as JsonObject[];
        assert.deepEqual(
            dirUploads.map(
                (media) => `${media.group}/${media.originalFileName}`,
            ),
            dirNames.map((name) => `/${group}/trips/${name}`),
        );
        const pathIds = [...pathed, ...dirUploads].map((media) =>
            text(media.mediaId, "mediaId"),
        );
        pathIds.forEach((id) => pending.add(id));
        await fails(
            [
                "upload",
                await writeImage(`${group}-again.png`),
                "--path",
                `/${group}/TRIPS/sea.png`,
            ],
            /already exists at path/,
        );
        await fails(
            [
                "upload",
                await writeImage(`${group}-e.png`),
                await writeImage(`${group}-f.png`),
                "--path",
                `${group}/x.png`,
            ],
            /--path names one file/,
        );
        assert.deepEqual(
            ((await json(["ls", "--dir", `${group}/TRIPS`])) as JsonObject[])
                .map((media) => media.mediaId)
                .sort(),
            [...pathIds].sort(),
        );
        const pathTable = (await ok(["ls", "--dir", `/${group}`])).stdout;
        assert.match(pathTable, new RegExp(`/${group}/Trips/Sea\\.png`));
        // folders: the folders in a folder, then the files directly in it.
        const top = (await json(["folders", `/${group}`])) as JsonObject;
        assert.deepEqual(
            (top.folders as JsonObject[]).map((folder) => [
                String(folder.name).toLowerCase(),
                folder.files,
            ]),
            [["trips", 3]],
        );
        assert.deepEqual(top.files, []);
        const trips = (await json([
            "folders",
            `/${group}/TRIPS`,
        ])) as JsonObject;
        assert.deepEqual(trips.folders, []);
        assert.equal((trips.files as JsonObject[]).length, 3);
        assert.match(
            (await ok(["folders", `/${group}`])).stdout,
            /trips\/\s+3 files/i,
        );
        await checkTotals(png.length * 3, 3);
        for (const id of pathIds) {
            await rmForGood(id);
            pending.delete(id);
        }
        await checkTotals(0, 0);
        log(
            "PASS upload --path and --dir, a taken path is refused, ls --dir, folders",
        );

        // Replace and update in place (issue #308).
        const [replacedOriginal] = (await json([
            "upload",
            await writeImage(`${group}-photo.png`),
            "--path",
            `${group}/Replace/Photo.png`,
        ])) as JsonObject[];
        const replaceId = text(replacedOriginal.mediaId, "mediaId");
        pending.add(replaceId);
        const nextPng = generatePng(80, 40);
        const nextPath = join(workDir, `${group}-next.png`);
        await writeFile(nextPath, Uint8Array.from(nextPng));
        const [replacedMedia] = (await json([
            "upload",
            nextPath,
            "--replace",
            replaceId,
        ])) as JsonObject[];
        assert.equal(replacedMedia.mediaId, replaceId);
        assert.equal(replacedMedia.group, `/${group}/Replace`);
        assert.equal(replacedMedia.originalFileName, "Photo.png");
        assert.equal(replacedMedia.size, nextPng.length);
        assert.equal(replacedMedia.sha256, sha256(nextPng));
        assert.deepEqual(
            await download(text(replacedMedia.file, "file URL")),
            nextPng,
        );
        await checkTotals(nextPng.length, 1);
        await fails(
            ["upload", nextPath, nextPath, "--replace", replaceId],
            /one file/,
        );
        await fails(
            ["upload", nextPath, "--replace", replaceId, "--public"],
            /doesn't apply with --replace/,
        );
        const jpgPath = join(workDir, `${group}-next.jpg`);
        await writeFile(jpgPath, Uint8Array.from(nextPng));
        await fails(
            ["upload", jpgPath, "--replace", replaceId],
            /same extension/,
        );
        log(
            "PASS upload --replace keeps the ID and path; bad uses are refused",
        );

        // Conditional writes (issue #309).
        assert.equal(replacedMedia.version, 2);
        await fails(
            ["upload", nextPath, "--replace", replaceId, "--if-version", "1"],
            /changed: .* version 2/,
        );
        await fails(
            ["upload", nextPath, "--if-version", "2"],
            /--if-version applies to/,
        );
        const [conditional] = (await json([
            "upload",
            nextPath,
            "--replace",
            replaceId,
            "--if-version",
            "2",
        ])) as JsonObject[];
        assert.equal(conditional.mediaId, replaceId);
        assert.equal(conditional.version, 3);
        await fails(
            ["update", "--caption", "x", "--if-version", "2", "--", replaceId],
            /changed: .* version 3/,
        );
        log("PASS --if-version replaces only the version given");

        const updated = object(
            await json([
                "update",
                "--path",
                `${group}/Replace/Moved.png`,
                "--caption",
                "moved",
                "--",
                replaceId,
            ]),
            "updated media",
        );
        assert.equal(updated.mediaId, replaceId);
        assert.equal(updated.group, `/${group}/Replace`);
        assert.equal(updated.originalFileName, "Moved.png");
        assert.equal(updated.caption, "moved");
        const renamed = (
            await ok(["update", "--name", "Final.png", "--", replaceId])
        ).stdout;
        assert.match(renamed, new RegExp(`/${group}/Replace/Final\\.png`));
        await fails(withId("update", replaceId), /Pass --path/);
        await fails(
            ["update", "--name", "Final.jpg", "--", replaceId],
            /extension/,
        );
        await fails(
            ["rm", "--if-version", "4", "--", replaceId],
            /changed: .* version 5/,
        );
        await rmForGood(replaceId, ["--if-version", "5"]);
        pending.delete(replaceId);
        await checkTotals(0, 0);
        log(
            "PASS update moves, renames and re-captions a file; rm --if-version",
        );

        // The trash (issue #320).
        const [trashed] = (await json([
            "upload",
            await writeImage(`${group}-trash.png`),
            "--path",
            `${group}/Trash/Bin.png`,
        ])) as JsonObject[];
        const trashId = text(trashed.mediaId, "mediaId");
        pending.add(trashId);
        await checkTotals(png.length, 1);
        assert.match(
            (await ok(withId("rm", trashId))).stdout,
            /Moved .* to the trash/,
        );
        await fails(withId("get", trashId), /./);
        await checkTotals(png.length, 0);
        const bin = object(await json(["trash", "--limit", "100"]), "trash");
        assert(Array.isArray(bin.items), "trash items");
        assert.ok(
            (bin.items as JsonObject[]).some(
                (item) => item.mediaId === trashId,
            ),
            "the deleted file is in `trash`",
        );
        assert.match((await ok(["trash"])).stdout, new RegExp(trashId));
        const restoredMedia = object(
            await json(["trash", "restore", "--", trashId]),
            "restored media",
        );
        assert.equal(restoredMedia.mediaId, trashId);
        assert.equal(restoredMedia.version, 2);
        assert.equal(restoredMedia.group, `/${group}/Trash`);
        const restoredUrl = (await ok(withId("get", trashId))).stdout.trim();
        assert.deepEqual(await download(restoredUrl), png);
        await checkTotals(png.length, 1);
        await json(withId("rm", trashId));
        assert.match(
            (await ok(["trash", "rm", "--", trashId])).stdout,
            /Permanently deleted /,
        );
        pending.delete(trashId);
        await fails(["trash", "restore", "--", trashId], /trash has no media/);
        await fails(["trash", "empty"], /Pass --yes/);
        await checkTotals(0, 0);
        log(
            "PASS rm moves a file to the trash; trash lists it, restore brings it back, trash rm deletes it for good",
        );

        await fails(["webhooks"], /Usage: medialit webhooks/);
        await fails(["webhooks", "frobnicate"], /Unknown webhooks command/);
        await fails(["webhooks", "create"], /Pass the endpoint's URL/);
        await fails(["webhooks", "update", "wh_x"], /Pass --url, --events/);
        await fails(
            ["webhooks", "update", "wh_x", "--enable", "--disable"],
            /not both/,
        );
        await fails(["webhooks", "test", "wh_missing"], /not found/);
        await fails(["webhooks", "secret", "wh_missing"], /not found/);
        await checkWebhooks(webhookClient(), group, log);
        // Human output: the secret alone, so it can be piped.
        const humanHook = await webhookClient().create({
            url: "https://cli-human.invalid/hooks",
        });
        try {
            const rotated = (
                await ok(["webhooks", "rotate", String(humanHook.id)])
            ).stdout.trim();
            assert.match(rotated, /^whsec_/);
            assert.equal(
                (
                    await ok(["webhooks", "secret", String(humanHook.id)])
                ).stdout.trim(),
                rotated,
            );
            const listedHuman = (await ok(["webhooks", "ls"])).stdout;
            assert.match(listedHuman, new RegExp(String(humanHook.id)));
            assert.equal(listedHuman.includes("whsec_"), false);
            assert.match(
                (await ok(["webhooks", "test", String(humanHook.id)])).stdout,
                /^Failed \(connection_failed\)\./,
            );
        } finally {
            assert.match(
                (await ok(["webhooks", "rm", String(humanHook.id)])).stdout,
                /^Deleted wh_/,
            );
        }
        log("PASS webhooks commands: errors and human output");

        const settingsBefore = object(await json(["settings"]));
        try {
            const changed = object(
                await json([
                    "settings",
                    "set",
                    "--video-streaming",
                    "mp4",
                    "--hls-renditions",
                    "480p,1080p",
                ]),
            );
            assert.equal(changed.videoStreaming, "mp4");
            assert.deepEqual(changed.hlsRenditions, ["1080p", "480p"]);
            assert.equal(changed.useWebP, settingsBefore.useWebP);
            assert.match(
                (await ok(["settings"])).stdout,
                /Video streaming: mp4\nHLS renditions: {2}1080p, 480p/,
            );
            await fails(["settings", "set"], /Pass --video-streaming/);
            // The server checks the values; its error reaches the user.
            await fails(
                ["settings", "set", "--video-streaming", "dash"],
                /videoStreaming|must be one of/,
            );
            const reset = object(
                await json(["settings", "set", "--hls-renditions", "default"]),
            );
            assert.equal(reset.videoStreaming, "mp4");
            assert.deepEqual(reset.hlsRenditions, ["1080p", "720p", "480p"]);
            assert.match(
                (await ok(["whoami"])).stdout,
                /Video minutes this month: \d+/,
            );
        } finally {
            await json([
                "settings",
                "set",
                "--video-streaming",
                String(settingsBefore.videoStreaming),
                "--hls-renditions",
                (settingsBefore.hlsRenditions as string[]).join(","),
            ]);
        }
        log("PASS settings commands: get, set, errors and reset");

        // --webp off on upload keeps the file as uploaded in an app that
        // converts to WebP, for sync clients (issue #330).
        const webpBefore = Boolean(settingsBefore.useWebP);
        try {
            await json(["settings", "set", "--webp", "on"]);
            const keptName = `${group}-kept.png`;
            const keptUploads = await json([
                "upload",
                await writeImage(keptName),
                "--webp",
                "off",
                "--group",
                group,
            ]);
            assert(Array.isArray(keptUploads) && keptUploads.length === 1);
            const kept = object(keptUploads[0], "kept media");
            pending.add(text(kept.mediaId, "kept mediaId"));
            assert.equal(kept.mimeType, "image/png");
            assert.equal(kept.size, png.length);
            assert.equal(
                kept.sha256,
                createHash("sha256").update(png).digest("hex"),
            );
            assert.equal(kept.originalFileName, keptName);
            assert.ok(kept.thumbnail, "the kept image has a thumbnail");
            const keptUrl = (
                await ok(withId("get", String(kept.mediaId)))
            ).stdout.trim();
            assert.deepEqual(await download(keptUrl), png);
            await fails(
                [
                    "upload",
                    await writeImage(keptName),
                    "--webp",
                    "off",
                    "--temp",
                ],
                /apply when a file is sealed/,
            );
        } finally {
            await json([
                "settings",
                "set",
                "--webp",
                webpBefore ? "on" : "off",
            ]);
        }
        log("PASS upload --webp off keeps the PNG and its hash with WebP on");

        // `medialit sync --once` both ways (issue #334): a folder of a PNG
        // and a text file goes up, a file uploaded elsewhere comes down, and
        // a run with nothing new transfers nothing.
        const syncDir = join(workDir, "sync");
        const syncFolder = `/${group}/sync`;
        const note = Buffer.from("synced by medialit sync\n");
        await mkdir(join(syncDir, "photos"), { recursive: true });
        await writeFile(
            join(syncDir, "photos", "pic.png"),
            Uint8Array.from(png),
        );
        await writeFile(join(syncDir, "note.txt"), Uint8Array.from(note));
        // The engine waits for files to settle before uploading them.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const syncOnce = async () => {
            const result = await ok([
                "sync",
                syncDir,
                "--once",
                "--json",
                "--dir",
                syncFolder,
            ]);
            return result.stdout
                .trim()
                .split("\n")
                .filter(Boolean)
                .map((line) => object(JSON.parse(line), "sync event"));
        };
        const activity = (events: JsonObject[]) =>
            events
                .filter((event) => event.event === "activity")
                .map((event) => `${event.kind} ${event.path}`)
                .sort();
        uploadAttempted = true;
        const first = await syncOnce();
        const synced = (await json([
            "ls",
            "--dir",
            syncFolder,
        ])) as JsonObject[];
        for (const media of synced) pending.add(text(media.mediaId, "mediaId"));
        assert.deepEqual(activity(first), [
            "upload note.txt",
            "upload photos/pic.png",
        ]);
        const syncedPng = synced.find(
            (media) => media.originalFileName === "pic.png",
        );
        assert(syncedPng, "the synced PNG is listed");
        assert.equal(syncedPng.group, `${syncFolder}/photos`);
        const syncedPngMedia = object(
            await json(withId("get", text(syncedPng.mediaId, "mediaId"))),
            "media",
        );
        assert.equal(syncedPngMedia.size, png.length);
        assert.equal(syncedPngMedia.sha256, sha256(png));
        await checkProcessing(syncedPngMedia, "sealed");
        assert.deepEqual(
            await download(
                (
                    await ok(withId("get", text(syncedPng.mediaId, "mediaId")))
                ).stdout.trim(),
            ),
            png,
        );
        const syncedNote = synced.find(
            (media) => media.originalFileName === "note.txt",
        );
        assert(syncedNote, "the synced text file is listed");
        assert.equal(syncedNote.size, note.length);

        const remoteNote = join(workDir, "from-elsewhere.txt");
        const remoteBytes = Buffer.from("uploaded with medialit upload\n");
        await writeFile(remoteNote, Uint8Array.from(remoteBytes));
        const [uploadedElsewhere] = (await json([
            "upload",
            remoteNote,
            "--path",
            `${syncFolder}/from-elsewhere.txt`,
        ])) as unknown[];
        pending.add(
            text(object(uploadedElsewhere, "upload result").mediaId, "mediaId"),
        );
        const second = await syncOnce();
        assert.deepEqual(activity(second), ["download from-elsewhere.txt"]);
        assert.deepEqual(
            await readFile(join(syncDir, "from-elsewhere.txt")),
            remoteBytes,
        );

        const third = await syncOnce();
        assert.deepEqual(activity(third), []);
        assert.deepEqual(
            third.find((event) => event.event === "done"),
            { event: "done", activity: 0, issues: 0, pending: false },
        );
        log("PASS sync --once uploads, downloads, and then has nothing to do");

        if (testLogin) {
            await checkLoginReachesSignIn();
            log(
                "PASS login discovers the server, registers and reaches sign-in",
            );
        } else {
            log("SKIP login (set MEDIALIT_CLI_TEST_LOGIN=true to check it)");
        }
    } catch (error) {
        failure = error;
    } finally {
        for (const mediaId of pending) {
            try {
                await rmForGood(mediaId);
                pending.delete(mediaId);
                log(`CLEANUP deleted ${mediaId}`);
            } catch (error) {
                cleanupErrors.push(error);
                log(`CLEANUP FAILED for ${mediaId}: ${String(error)}`);
            }
        }
        if (uploadAttempted && baseline) {
            try {
                assert.deepEqual(
                    await list(),
                    [],
                    "Run media remains after cleanup",
                );
                await checkTotals(0, 0);
            } catch (error) {
                cleanupErrors.push(error);
                log(`CLEANUP verification failed: ${String(error)}`);
            }
        }
        await rm(workDir, { recursive: true, force: true }).catch(
            (error: unknown) => cleanupErrors.push(error),
        );
    }

    if (failure) throw failure;
    if (cleanupErrors.length) {
        throw new AggregateError(
            cleanupErrors,
            "CLI integration cleanup failed",
        );
    }
    log("PASS MediaLit CLI lifecycle; media and config cleaned up");

    /**
     * Starts `medialit login --no-browser`, then follows the printed URL the
     * way a browser would until it reaches the sign-in page.
     */
    async function checkLoginReachesSignIn(): Promise<void> {
        const [command, args] = cli
            ? [cli, ["login", "--no-browser"]]
            : [
                  process.env.MEDIALIT_NODE ?? "node",
                  [builtCli, "login", "--no-browser"],
              ];
        const childEnv: NodeJS.ProcessEnv = {
            ...process.env,
            MEDIALIT_CONFIG_DIR: join(workDir, "login-config"),
            MEDIALIT_ENDPOINT: endpoint,
        };
        delete childEnv.MEDIALIT_API_KEY;
        const child = spawn(command, args, {
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
        });
        try {
            const authorizeUrl = await new Promise<string>(
                (resolve, reject) => {
                    let stderr = "";
                    const timeout = setTimeout(
                        () => reject(new Error("login did not print a URL")),
                        30_000,
                    );
                    child.stderr.on("data", (chunk) => {
                        stderr += chunk;
                        const match = stderr.match(
                            /https?:\/\/\S+authorize\?\S+/,
                        );
                        if (match) {
                            clearTimeout(timeout);
                            resolve(match[0]);
                        }
                    });
                    child.on("close", (code) => {
                        clearTimeout(timeout);
                        reject(
                            new Error(
                                `login exited with ${code} before printing a URL: ${stderr.slice(0, 1000)}`,
                            ),
                        );
                    });
                },
            );

            const url = new URL(authorizeUrl);
            assert.equal(url.searchParams.get("code_challenge_method"), "S256");
            assert.match(
                url.searchParams.get("redirect_uri") ?? "",
                /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
            );
            text(url.searchParams.get("client_id"), "client_id");

            const response = await fetch(url, {
                redirect: "manual",
                signal: AbortSignal.timeout(30_000),
            });
            assert(
                response.status >= 300 && response.status < 400,
                `The authorize URL must redirect to sign-in, got ${response.status}`,
            );
            const location = new URL(
                text(response.headers.get("location"), "Location"),
                url,
            );
            assert.doesNotMatch(
                location.search,
                /[?&]error=/,
                `The server rejected the login request: ${location.search}`,
            );
            const signIn = await fetch(location, {
                signal: AbortSignal.timeout(30_000),
            });
            assert.equal(signIn.status, 200);
            assert.match(await signIn.text(), /Sign in/i);
        } finally {
            child.kill();
        }
    }
}
