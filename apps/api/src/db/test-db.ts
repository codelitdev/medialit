import { createHash, randomUUID } from "node:crypto";
import {
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const packageFolder = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
);
const migrationsFolder = path.join(packageFolder, "drizzle");
const lockfile = path.join(packageFolder, "../../bun.lock");
const cacheFolder = path.join(packageFolder, "node_modules/.cache/test-db");

const clients: PGlite[] = [];

// Closes the file's databases after its tests: an open one keeps the process
// running for seconds after they finish. Registered here, not in
// `createTestPGlite`, because from inside a `before` hook it would run too early.
after(async () => {
    for (const client of clients) if (!client.closed) await client.close();
});

/** An in-memory Postgres (PGlite) with every migration applied. */
export async function createTestPGlite(): Promise<PGlite> {
    const client = new PGlite({ loadDataDir: await migratedDataDir() });
    clients.push(client);
    return client;
}

/**
 * A PGlite data directory with every migration applied. Migrating takes
 * seconds and each test file runs in its own process, so the first one to need
 * it saves it to disk and the others load the copy. The file name is a hash of
 * the migrations and the lockfile, so changing either makes a new one.
 */
async function migratedDataDir(): Promise<Blob> {
    const key = createHash("sha256");
    for (const name of (
        await readdir(migrationsFolder, { recursive: true })
    ).sort()) {
        if (!name.endsWith(".sql") && !name.endsWith("_journal.json")) continue;
        key.update(name).update(
            await readFile(path.join(migrationsFolder, name)),
        );
    }
    // The lockfile stands for PGlite's version: a dump only loads in the same one.
    key.update(await readFile(lockfile));
    const file = path.join(cacheFolder, `${key.digest("hex")}.tar`);

    const cached = await readFile(file).catch(() => null);
    if (cached) return new Blob([new Uint8Array(cached)]);

    const client = new PGlite();
    let dump: Blob;
    try {
        await migrate(drizzle(client), { migrationsFolder });
        // Without it, every load would replay the migrations from the WAL.
        await client.exec("CHECKPOINT");
        dump = await client.dumpDataDir("none");
    } finally {
        await client.close();
    }

    await mkdir(cacheFolder, { recursive: true });
    // Renamed into place, so a test process never reads a half-written file.
    const partial = `${file}.${randomUUID()}`;
    await writeFile(partial, new Uint8Array(await dump.arrayBuffer()));
    await rename(partial, file);
    for (const name of await readdir(cacheFolder)) {
        const old = path.join(cacheFolder, name);
        if (old === file) continue;
        const age =
            Date.now() -
            ((await stat(old).catch(() => null))?.mtimeMs ?? Date.now());
        if (age > 60 * 60 * 1000) await rm(old, { force: true });
    }
    return dump;
}
