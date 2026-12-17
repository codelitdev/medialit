/**
 * Small key-value storage that lasts between launches, for the upload list
 * and unfinished tus uploads. Not for secrets: see `secure.ts`. The web
 * build uses `storage.web.ts`.
 */
import Storage from "expo-sqlite/kv-store";

export const storage = {
    get: (key: string): Promise<string | null> => Storage.getItem(key),
    set: (key: string, value: string): Promise<void> =>
        Storage.setItem(key, value),
    remove: async (key: string): Promise<void> => {
        await Storage.removeItem(key);
    },
    keys: async (): Promise<string[]> => [...(await Storage.getAllKeys())],
};
