/** `storage.ts` for the web build, over `localStorage`. */
export const storage = {
    get: async (key: string): Promise<string | null> =>
        localStorage.getItem(key),
    set: async (key: string, value: string): Promise<void> =>
        localStorage.setItem(key, value),
    remove: async (key: string): Promise<void> => localStorage.removeItem(key),
    keys: async (): Promise<string[]> => Object.keys(localStorage),
};
