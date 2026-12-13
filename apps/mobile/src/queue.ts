/**
 * Runs the upload list: one file at a time, with tus, then sealed. The
 * list is saved after every change, and anything unfinished continues when
 * the app opens again.
 */
import {
    MediaLitUploadError,
    isUploadAbortedError,
    uploadFile,
} from "@medialit/uploader";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Platform } from "react-native";
import { ApiError, createSignature, seal } from "./api";
import { numberedName } from "./naming";
import { SignedOutError, signedInServer } from "./auth";
import type { Picked } from "./pick";
import { storage } from "./storage";
import { fingerprintOf, forgetUpload, tusStorage } from "./tus-storage";
import {
    afterRestart,
    nextQueued,
    reduceUploads,
    type UploadAction,
    type UploadItem,
} from "./uploads";

const LIST_KEY = "medialit.uploads";
/** How often progress redraws the list. */
const PROGRESS_INTERVAL_MS = 250;
/** How many numbered names to try before giving up on a taken one. */
const MAX_COPIES = 99;
/** Bytes per request: one 8 MiB S3 part, the server's default. Smaller
 * than the uploader's 48 MiB default, so a phone that loses signal resends
 * at most this much, and a file under a free plan's 50 MB limit still goes
 * up in several resumable pieces. */
const CHUNK_SIZE = 8 * 1024 * 1024;

/** Web files by item ID. A page can't open a chosen file again, so a web
 * upload that stops can resume only while the page stays open. */
const webFiles = new Map<string, Blob>();

type State = { loaded: boolean; items: UploadItem[] };
type Action = UploadAction | { type: "loaded"; items: UploadItem[] };

function reducer(state: State, action: Action): State {
    if (action.type === "loaded") return { loaded: true, items: action.items };
    return { ...state, items: reduceUploads(state.items, action) };
}

export function useUploads(
    signedIn: boolean,
    onSignedOut: () => void,
    onUploaded: (item: UploadItem) => void,
) {
    const [state, dispatch] = useReducer(reducer, {
        loaded: false,
        items: [],
    });
    const [activeId, setActiveId] = useState<string | null>(null);
    const controller = useRef<AbortController | null>(null);
    const signedOut = useRef(onSignedOut);
    signedOut.current = onSignedOut;
    const uploaded = useRef(onUploaded);
    uploaded.current = onUploaded;

    useEffect(() => {
        storage
            .get(LIST_KEY)
            .then((raw) => (raw ? (JSON.parse(raw) as UploadItem[]) : []))
            .catch(() => [])
            .then((items) =>
                dispatch({ type: "loaded", items: afterRestart(items) }),
            );
    }, []);

    useEffect(() => {
        if (state.loaded) {
            storage
                .set(LIST_KEY, JSON.stringify(state.items))
                .catch(() => undefined);
        }
    }, [state]);

    useEffect(() => {
        if (!state.loaded || !signedIn || activeId) return;
        const next = nextQueued(state.items);
        if (!next) return;
        const abort = new AbortController();
        controller.current = abort;
        setActiveId(next.id);
        run(
            next,
            dispatch,
            abort.signal,
            () => signedOut.current(),
            (item) => uploaded.current(item),
        ).finally(() => {
            controller.current = null;
            setActiveId(null);
        });
    }, [state, signedIn, activeId]);

    const add = useCallback((picked: Picked[]) => {
        for (const { item, file } of picked) {
            if (file) webFiles.set(item.id, file);
            dispatch({ type: "add", item });
        }
    }, []);

    const retry = useCallback(
        (id: string) => dispatch({ type: "retry", id }),
        [],
    );

    const remove = useCallback(
        (id: string) => {
            if (id === activeId) controller.current?.abort();
            webFiles.delete(id);
            forgetUpload(id).catch(() => undefined);
            dispatch({ type: "remove", id });
        },
        [activeId],
    );

    return { loaded: state.loaded, items: state.items, add, retry, remove };
}

async function run(
    item: UploadItem,
    dispatch: (action: UploadAction) => void,
    signal: AbortSignal,
    onSignedOut: () => void,
    onUploaded: (item: UploadItem) => void,
): Promise<void> {
    dispatch({ type: "start", id: item.id });
    let mediaId = item.mediaId;
    try {
        if (!mediaId) {
            let signature = item.signature;
            if (!signature) {
                signature = await createSignature(item.folder);
                dispatch({ type: "signed", id: item.id, signature });
            }
            const source = sourceOf(item);
            let lastProgress = 0;
            const media = await uploadFile(source as Blob, {
                getSignature: async () => ({
                    signature,
                    endpoint: await signedInServer(),
                }),
                fileName: item.name,
                mimeType: item.mimeType,
                access: "private",
                uniquePath: true,
                chunkSize: CHUNK_SIZE,
                urlStorage: tusStorage,
                fingerprint: async () => fingerprintOf(item.id),
                signal,
                onProgress: ({ bytesUploaded, bytesTotal }) => {
                    const now = Date.now();
                    if (now - lastProgress < PROGRESS_INTERVAL_MS) return;
                    lastProgress = now;
                    dispatch({
                        type: "progress",
                        id: item.id,
                        bytesUploaded,
                        bytesTotal,
                    });
                },
            });
            mediaId = media.mediaId;
            dispatch({ type: "uploaded", id: item.id, mediaId });
        }
        await seal(mediaId);
        dispatch({ type: "done", id: item.id });
        onUploaded(item);
    } catch (error) {
        if (signal.aborted || isUploadAbortedError(error)) return;
        const copy = (item.copy ?? 1) + 1;
        if (statusOf(error) === 409 && copy <= MAX_COPIES) {
            // The name is taken in this folder: start again as `name (2)`.
            // The upload refused at seal stays temporary, and the API
            // deletes it.
            await forgetUpload(item.id).catch(() => undefined);
            dispatch({
                type: "renamed",
                id: item.id,
                name: numberedName(item.originalName ?? item.name, copy),
                copy,
            });
            return;
        }
        if (error instanceof SignedOutError) onSignedOut();
        dispatch({ type: "failed", id: item.id, ...describe(error) });
    }
}

/** What tus-js-client reads: a `{ uri, name, size, type }` object in React
 * Native, the chosen `File` on web. */
function sourceOf(item: UploadItem): Blob | object {
    if (Platform.OS !== "web") {
        return {
            uri: item.uri,
            name: item.name,
            size: item.size,
            type: item.mimeType,
        };
    }
    const file = webFiles.get(item.id);
    if (!file) throw new Error("Choose the file again to upload it");
    return file;
}

/** The message to show, and whether a retry can continue the same upload. */
function describe(error: unknown): { error: string; keepSignature: boolean } {
    if (error instanceof SignedOutError) {
        return { error: error.message, keepSignature: true };
    }
    const status = statusOf(error);
    const message = error instanceof Error ? error.message : String(error);
    if (status === 409) {
        return {
            error: "A file with this name is already in MediaLit",
            keepSignature: false,
        };
    }
    // An expired or refused signature needs a new one; anything else (no
    // connection, a server error, a stall) can continue as it was.
    const refused = status === 401 || status === 403;
    return {
        error: status === 0 && !message ? "The upload stopped" : message,
        keepSignature: !refused,
    };
}

function statusOf(error: unknown): number {
    return error instanceof MediaLitUploadError || error instanceof ApiError
        ? (error.status ?? 0)
        : 0;
}
