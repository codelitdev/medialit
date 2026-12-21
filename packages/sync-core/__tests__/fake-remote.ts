import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
    CursorExpiredError,
    OfflineError,
    RemoteError,
    type ChangesPage,
    type DownloadStream,
    type Remote,
    type RemoteChange,
    type RemoteMedia,
    type UploadRequest,
} from "../src/remote";
import { normalizeFolder } from "../src/paths";

interface Stored {
    mediaId: string;
    group: string;
    name: string;
    version: number;
    bytes: Uint8Array;
    sha256: string;
    seq: number;
    trashed: boolean;
}

const sha = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");

/**
 * MediaLit's sync rules in memory: unique paths compared ignoring case,
 * versions, If-Match, the trash, and a changes feed that shows each media
 * once at its latest state.
 */
export class FakeRemote implements Remote {
    readonly media = new Map<string, Stored>();
    private seq = 0;
    private nextId = 1;
    offline = false;
    expireCursorsBefore = 0;
    pageSize = 100;
    calls: string[] = [];

    private gate(): void {
        if (this.offline) throw new OfflineError("offline (test)");
    }

    private key(group: string, name: string): string {
        return `${normalizeFolder(group).toLowerCase()}/${name.toLowerCase()}`;
    }

    private holder(group: string, name: string): Stored | undefined {
        const key = this.key(group, name);
        return [...this.media.values()].find(
            (m) => !m.trashed && this.key(m.group, m.name) === key,
        );
    }

    private view(m: Stored): RemoteMedia {
        return {
            mediaId: m.mediaId,
            group: m.group,
            originalFileName: m.name,
            version: m.version,
            sha256: m.sha256,
            size: m.bytes.byteLength,
        };
    }

    /** Puts a file on the server, as another device would. */
    put(path: string, content: string | Uint8Array): RemoteMedia {
        const slash = path.lastIndexOf("/");
        const group = slash === -1 ? "/" : "/" + path.slice(0, slash);
        const name = path.slice(slash + 1);
        const bytes =
            typeof content === "string"
                ? new TextEncoder().encode(content)
                : content;
        const existing = this.holder(group, name);
        if (existing) {
            existing.bytes = bytes;
            existing.sha256 = sha(bytes);
            existing.version++;
            existing.seq = ++this.seq;
            return this.view(existing);
        }
        const m: Stored = {
            mediaId: `m${this.nextId++}`,
            group: normalizeFolder(group),
            name,
            version: 1,
            bytes,
            sha256: sha(bytes),
            seq: ++this.seq,
            trashed: false,
        };
        this.media.set(m.mediaId, m);
        return this.view(m);
    }

    /**
     * Puts a file on the server without a unique path, as an upload that
     * does not ask for one can: it may share its path, ignoring case, with
     * another file.
     */
    putWithoutUniquePath(path: string, content: string): RemoteMedia {
        const slash = path.lastIndexOf("/");
        const bytes = new TextEncoder().encode(content);
        const m: Stored = {
            mediaId: `m${this.nextId++}`,
            group: normalizeFolder(slash === -1 ? "/" : path.slice(0, slash)),
            name: path.slice(slash + 1),
            version: 1,
            bytes,
            sha256: sha(bytes),
            seq: ++this.seq,
            trashed: false,
        };
        this.media.set(m.mediaId, m);
        return this.view(m);
    }

    /** Moves a file on the server, as another device would. */
    rename(mediaId: string, path: string): void {
        const m = this.media.get(mediaId)!;
        const slash = path.lastIndexOf("/");
        m.group = slash === -1 ? "/" : "/" + path.slice(0, slash);
        m.name = path.slice(slash + 1);
        m.version++;
        m.seq = ++this.seq;
    }

    remove(mediaId: string): void {
        const m = this.media.get(mediaId)!;
        m.trashed = true;
        m.seq = ++this.seq;
    }

    restore(mediaId: string): void {
        const m = this.media.get(mediaId)!;
        m.trashed = false;
        m.version++;
        m.seq = ++this.seq;
    }

    byPath(path: string): Stored | undefined {
        const slash = path.lastIndexOf("/");
        return this.holder(
            slash === -1 ? "/" : "/" + path.slice(0, slash),
            path.slice(slash + 1),
        );
    }

    live(): Stored[] {
        return [...this.media.values()].filter((m) => !m.trashed);
    }

    async changes(cursor: string | undefined): Promise<ChangesPage> {
        this.gate();
        this.calls.push(`changes ${cursor ?? "-"}`);
        const from = cursor ? Number(cursor) : 0;
        if (cursor && from < this.expireCursorsBefore) {
            throw new CursorExpiredError();
        }
        const changed = [...this.media.values()]
            .filter((m) => m.seq > from)
            .filter((m) => cursor || !m.trashed)
            .sort((a, b) => a.seq - b.seq);
        const page = changed.slice(0, this.pageSize);
        const changes: RemoteChange[] = page.map((m) =>
            m.trashed
                ? { type: "delete", mediaId: m.mediaId }
                : { type: "upsert", media: this.view(m) },
        );
        const last = page.length ? page[page.length - 1].seq : from;
        return {
            changes,
            cursor: String(cursor || page.length ? last : this.seq),
            hasMore: changed.length > page.length,
        };
    }

    async download(mediaId: string): Promise<DownloadStream> {
        this.gate();
        this.calls.push(`download ${mediaId}`);
        const m = this.media.get(mediaId);
        if (!m || m.trashed) throw new RemoteError("Not found", 404);
        const bytes = m.bytes;
        return {
            version: m.version,
            sha256: m.sha256,
            size: bytes.byteLength,
            body: (async function* () {
                yield bytes;
            })(),
        };
    }

    async upload(request: UploadRequest): Promise<RemoteMedia> {
        this.gate();
        const bytes = new Uint8Array(await readFile(request.file));
        request.onProgress?.(bytes.byteLength);
        if (request.replaces) {
            this.calls.push(`replace ${request.replaces}`);
            const m = this.media.get(request.replaces);
            if (!m || m.trashed) {
                throw new RemoteError("The media no longer exists", 412, null);
            }
            if (
                request.replacesVersion !== undefined &&
                m.version !== request.replacesVersion
            ) {
                throw new RemoteError("The media changed", 412, m.version);
            }
            m.bytes = bytes;
            m.sha256 = sha(bytes);
            m.version++;
            m.seq = ++this.seq;
            return this.view(m);
        }
        this.calls.push(`upload ${request.group}/${request.name}`);
        if (this.holder(request.group, request.name)) {
            throw new RemoteError("A file already exists at path", 409);
        }
        const m: Stored = {
            mediaId: `m${this.nextId++}`,
            group: normalizeFolder(request.group),
            name: request.name,
            version: 1,
            bytes,
            sha256: sha(bytes),
            seq: ++this.seq,
            trashed: false,
        };
        this.media.set(m.mediaId, m);
        return this.view(m);
    }

    async move(
        mediaId: string,
        to: { group: string; name: string },
        ifVersion: number,
    ): Promise<RemoteMedia> {
        this.gate();
        this.calls.push(`move ${mediaId} ${to.group}/${to.name}`);
        const m = this.media.get(mediaId);
        if (!m || m.trashed) throw new RemoteError("gone", 412, null);
        if (m.version !== ifVersion)
            throw new RemoteError("changed", 412, m.version);
        const holder = this.holder(to.group, to.name);
        if (holder && holder !== m) throw new RemoteError("taken", 409);
        m.group = normalizeFolder(to.group);
        m.name = to.name;
        m.version++;
        m.seq = ++this.seq;
        return this.view(m);
    }

    async trash(mediaId: string, ifVersion: number): Promise<void> {
        this.gate();
        this.calls.push(`trash ${mediaId}`);
        const m = this.media.get(mediaId);
        if (!m || m.trashed) throw new RemoteError("gone", 412, null);
        if (m.version !== ifVersion)
            throw new RemoteError("changed", 412, m.version);
        m.trashed = true;
        m.seq = ++this.seq;
    }
}
