import { Database } from "bun:sqlite";
import type { RemoteMedia } from "./remote";

/** A file as both sides last agreed on it. */
export interface BaseEntry {
    mediaId: string;
    /** Relative local path, NFC. */
    path: string;
    version: number;
    sha256: string;
    size: number;
    /** The local file's mtime when it was last synced, to skip rehashing. */
    mtimeMs: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS base (
    media_id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    version INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS remote (
    media_id TEXT PRIMARY KEY,
    grp TEXT,
    name TEXT NOT NULL,
    version INTEGER NOT NULL,
    sha256 TEXT,
    size INTEGER NOT NULL,
    mime_type TEXT
);
CREATE TABLE IF NOT EXISTS meta (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL
);
`;

/**
 * The local index, in SQLite: the last synced state of every file (`base`),
 * the server's current state as read from the changes feed (`remote`), and
 * the feed's cursor.
 */
export class SyncIndex {
    private readonly db: Database;

    constructor(file: string) {
        this.db = new Database(file, { create: true });
        this.db.exec("PRAGMA journal_mode = WAL;");
        this.db.exec("PRAGMA busy_timeout = 5000;");
        this.db.exec(SCHEMA);
    }

    close(): void {
        this.db.close();
    }

    getMeta(key: string): string | undefined {
        const row = this.db
            .query<{ v: string }, [string]>("SELECT v FROM meta WHERE k = ?")
            .get(key);
        return row?.v;
    }

    setMeta(key: string, value: string | undefined): void {
        if (value === undefined) {
            this.db.query("DELETE FROM meta WHERE k = ?").run(key);
        } else {
            this.db
                .query(
                    "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
                )
                .run(key, value);
        }
    }

    /**
     * Starts over when the index was made for another server, app or folder:
     * its state says nothing about this one.
     */
    useScope(scope: string): void {
        if (this.getMeta("scope") === scope) return;
        this.db.transaction(() => {
            this.db.exec(
                "DELETE FROM base; DELETE FROM remote; DELETE FROM meta;",
            );
            this.setMeta("scope", scope);
        })();
    }

    get cursor(): string | undefined {
        return this.getMeta("cursor");
    }

    allBase(): BaseEntry[] {
        return this.db
            .query<
                {
                    media_id: string;
                    path: string;
                    version: number;
                    sha256: string;
                    size: number;
                    mtime_ms: number;
                },
                []
            >("SELECT * FROM base")
            .all()
            .map((row) => ({
                mediaId: row.media_id,
                path: row.path,
                version: row.version,
                sha256: row.sha256,
                size: row.size,
                mtimeMs: row.mtime_ms,
            }));
    }

    putBase(entry: BaseEntry): void {
        this.db
            .query(
                `INSERT INTO base (media_id, path, version, sha256, size, mtime_ms)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(media_id) DO UPDATE SET path = excluded.path,
                   version = excluded.version, sha256 = excluded.sha256,
                   size = excluded.size, mtime_ms = excluded.mtime_ms`,
            )
            .run(
                entry.mediaId,
                entry.path,
                entry.version,
                entry.sha256,
                entry.size,
                entry.mtimeMs,
            );
    }

    deleteBase(mediaId: string): void {
        this.db.query("DELETE FROM base WHERE media_id = ?").run(mediaId);
    }

    allRemote(): RemoteMedia[] {
        return this.db
            .query<
                {
                    media_id: string;
                    grp: string | null;
                    name: string;
                    version: number;
                    sha256: string | null;
                    size: number;
                    mime_type: string | null;
                },
                []
            >("SELECT * FROM remote")
            .all()
            .map((row) => ({
                mediaId: row.media_id,
                group: row.grp,
                originalFileName: row.name,
                version: row.version,
                sha256: row.sha256,
                size: row.size,
                mimeType: row.mime_type ?? undefined,
            }));
    }

    /** Records what we know the server now holds, after our own write. */
    putRemote(media: RemoteMedia): void {
        this.db
            .query(
                `INSERT INTO remote (media_id, grp, name, version, sha256, size, mime_type)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(media_id) DO UPDATE SET grp = excluded.grp,
                   name = excluded.name, version = excluded.version,
                   sha256 = excluded.sha256, size = excluded.size,
                   mime_type = excluded.mime_type
                 WHERE excluded.version >= remote.version`,
            )
            .run(
                media.mediaId,
                media.group ?? null,
                media.originalFileName,
                media.version,
                media.sha256,
                media.size,
                media.mimeType ?? null,
            );
    }

    deleteRemote(mediaId: string): void {
        this.db.query("DELETE FROM remote WHERE media_id = ?").run(mediaId);
    }

    /** Applies one page of the changes feed and its cursor atomically. */
    applyChanges(
        upserts: RemoteMedia[],
        deletes: string[],
        cursor: string,
    ): void {
        this.db.transaction(() => {
            for (const mediaId of deletes) this.deleteRemote(mediaId);
            for (const media of upserts) this.putRemote(media);
            this.setMeta("cursor", cursor);
        })();
    }

    /** Forgets the server's state, to read the whole feed again. */
    resetRemote(): void {
        this.db.transaction(() => {
            this.db.exec("DELETE FROM remote;");
            this.setMeta("cursor", undefined);
        })();
    }
}
