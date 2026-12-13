/**
 * Storage for sign-in tokens: the Keychain on iOS, the Keystore on Android.
 * Some iOS releases refuse values over about 2 KB, so callers keep each
 * token under its own key. The web build uses `secure.web.ts`.
 */
import * as SecureStore from "expo-secure-store";

export const secure = {
    get: (key: string): Promise<string | null> => SecureStore.getItemAsync(key),
    set: (key: string, value: string): Promise<void> =>
        SecureStore.setItemAsync(key, value),
    remove: (key: string): Promise<void> => SecureStore.deleteItemAsync(key),
};
