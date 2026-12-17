/**
 * Where tus-js-client remembers unfinished uploads, so one that stopped (the
 * app was closed, the phone lost signal) continues from where it was
 * instead of starting again. React Native has no `localStorage`, which
 * tus-js-client uses in a browser.
 */
import type { PreviousUpload, UrlStorage } from "tus-js-client";
import { storage } from "./storage";

const PREFIX = "tus::";

async function entries(prefix: string): Promise<PreviousUpload[]> {
    const keys = (await storage.keys()).filter((key) => key.startsWith(prefix));
    const uploads: PreviousUpload[] = [];
    for (const key of keys) {
        const raw = await storage.get(key);
        if (!raw) continue;
        try {
            uploads.push({ ...JSON.parse(raw), urlStorageKey: key });
        } catch {
            await storage.remove(key);
        }
    }
    return uploads;
}

export const tusStorage: UrlStorage = {
    findAllUploads: () => entries(PREFIX),
    findUploadsByFingerprint: (fingerprint) =>
        entries(`${PREFIX}${fingerprint}::`),
    removeUpload: (key) => storage.remove(key),
    addUpload: async (fingerprint, upload) => {
        const key = `${PREFIX}${fingerprint}::${Date.now()}`;
        await storage.set(key, JSON.stringify(upload));
        return key;
    },
};

/** The fingerprint of one item in the upload list. */
export const fingerprintOf = (id: string) => `medialit-mobile/${id}`;

/** Forgets an item's unfinished upload, when the item is removed. */
export async function forgetUpload(id: string): Promise<void> {
    for (const upload of await entries(`${PREFIX}${fingerprintOf(id)}::`)) {
        await storage.remove(upload.urlStorageKey);
    }
}
