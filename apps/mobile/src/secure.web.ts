/**
 * `secure.ts` for the web build. Browsers have no keychain, so tokens go in
 * `localStorage`, as a web app's would. The web build is for development
 * and testing; the phone apps use the Keychain or Keystore.
 */
export const secure = {
    get: async (key: string): Promise<string | null> =>
        localStorage.getItem(key),
    set: async (key: string, value: string): Promise<void> =>
        localStorage.setItem(key, value),
    remove: async (key: string): Promise<void> => localStorage.removeItem(key),
};
