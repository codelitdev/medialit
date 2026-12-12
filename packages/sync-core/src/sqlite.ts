import { createRequire } from "node:module";

/** What the index needs from SQLite: the part bun:sqlite and node:sqlite
 * share. Bun runs the desktop sidecar; Node runs the published CLI. */
export interface Sqlite {
    exec(sql: string): void;
    run(sql: string, ...params: SqlValue[]): void;
    get<T>(sql: string, ...params: SqlValue[]): T | undefined;
    all<T>(sql: string, ...params: SqlValue[]): T[];
    /** Runs `fn` in a transaction, rolling back if it throws. */
    transaction(fn: () => void): void;
    close(): void;
}

export type SqlValue = string | number | null;

/** The Bun runtime, when running in it. Read from globalThis so this file
 * also typechecks for Node, without Bun's types. */
const bun = (globalThis as { Bun?: { version: string } }).Bun;

interface Statement {
    run(...params: SqlValue[]): unknown;
    get(...params: SqlValue[]): unknown;
    all(...params: SqlValue[]): unknown[];
    /** bun:sqlite only; node:sqlite finalizes its statements on close. */
    finalize?(): void;
}

interface Driver {
    prepare(sql: string): Statement;
    exec(sql: string): void;
    close(): void;
}

/** Thrown where neither SQLite is available, such as Node before 22.13. */
export class SqliteUnavailableError extends Error {
    constructor(cause: unknown) {
        super(
            "Folder sync needs SQLite, which comes with Bun and with Node 22.13 or later. " +
                `This is ${bun ? `Bun ${bun.version}` : `Node ${process.versions.node}`}.`,
            { cause },
        );
        this.name = "SqliteUnavailableError";
    }
}

function openDriver(file: string): Driver {
    const require = createRequire(import.meta.url);
    if (bun) {
        const { Database } = require("bun:sqlite");
        return new Database(file, { create: true });
    }
    let DatabaseSync: new (file: string) => Driver;
    try {
        ({ DatabaseSync } = withoutSqliteWarning(() => require("node:sqlite")));
    } catch (error) {
        throw new SqliteUnavailableError(error);
    }
    return new DatabaseSync(file);
}

/** Node prints an ExperimentalWarning the first time node:sqlite loads. It
 * says nothing a user of the CLI can act on. */
function withoutSqliteWarning<T>(load: () => T): T {
    const emit = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
        const text = typeof warning === "string" ? warning : warning.message;
        if (/SQLite is an experimental feature/.test(text)) return;
        return (emit as (...args: unknown[]) => void).call(
            process,
            warning,
            ...rest,
        );
    }) as typeof process.emitWarning;
    try {
        return load();
    } finally {
        process.emitWarning = emit;
    }
}

export function openSqlite(file: string): Sqlite {
    const db = openDriver(file);
    const statements = new Map<string, Statement>();
    const statement = (sql: string) => {
        let prepared = statements.get(sql);
        if (!prepared) {
            prepared = db.prepare(sql);
            statements.set(sql, prepared);
        }
        return prepared;
    };
    let depth = 0;
    return {
        exec: (sql) => db.exec(sql),
        run: (sql, ...params) => {
            statement(sql).run(...params);
        },
        // bun:sqlite returns null for no row, node:sqlite undefined.
        get: <T>(sql: string, ...params: SqlValue[]) =>
            (statement(sql).get(...params) ?? undefined) as T | undefined,
        all: <T>(sql: string, ...params: SqlValue[]) =>
            statement(sql).all(...params) as T[],
        transaction: (fn) => {
            // Nested calls join the outer transaction.
            if (depth > 0) return fn();
            db.exec("BEGIN");
            depth++;
            try {
                fn();
                db.exec("COMMIT");
            } catch (error) {
                db.exec("ROLLBACK");
                throw error;
            } finally {
                depth--;
            }
        },
        close: () => {
            // SQLite keeps the file open until every statement is finalized.
            for (const prepared of statements.values()) prepared.finalize?.();
            statements.clear();
            db.close();
        },
    };
}
