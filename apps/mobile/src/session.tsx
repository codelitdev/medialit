/**
 * Who is signed in, and the upload list, for every screen. Uploads belong to
 * the app rather than a screen, so they carry on while you move between
 * folders.
 */
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from "react";
import {
    currentAccount,
    finishWebSignIn,
    signIn as startSignIn,
    signOut as endSession,
    type Account,
} from "./auth";
import { useUploads } from "./queue";
import { ownerOf } from "./uploads";
import type { UploadItem } from "./uploads";

interface Session {
    /** `undefined` while the app finds out. */
    account: Account | null | undefined;
    signingIn: boolean;
    error: string | null;
    /** Signs in to MediaLit Cloud, or to a self-hosted `server`. Resolves
     * true once signed in. */
    signIn: (server?: string) => Promise<boolean>;
    signOut: () => Promise<void>;
    uploads: ReturnType<typeof useUploads>;
    /** The last finished upload, so a screen showing its folder refreshes. */
    lastUploaded: UploadItem | null;
    /** The last file moved to the Trash, so folder screens drop it. */
    trashed: string | null;
    markTrashed: (mediaId: string) => void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
    const [account, setAccount] = useState<Account | null | undefined>();
    const [signingIn, setSigningIn] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [lastUploaded, setLastUploaded] = useState<UploadItem | null>(null);
    const [trashed, markTrashed] = useState<string | null>(null);

    useEffect(() => {
        finishWebSignIn()
            .catch((e: unknown) => {
                setError(e instanceof Error ? e.message : String(e));
                return null;
            })
            .then((signedIn) => signedIn ?? currentAccount())
            .then(setAccount)
            .catch(() => setAccount(null));
    }, []);

    const signIn = useCallback(async (server?: string) => {
        setSigningIn(true);
        setError(null);
        try {
            const signedIn = await startSignIn(server);
            if (signedIn) setAccount(signedIn);
            return !!signedIn;
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            return false;
        } finally {
            setSigningIn(false);
        }
    }, []);

    const signOut = useCallback(async () => {
        await endSession();
        setAccount(null);
    }, []);

    const uploads = useUploads(
        account ? ownerOf(account) : null,
        () => setAccount(null),
        setLastUploaded,
    );

    const value = useMemo(
        () => ({
            account,
            signingIn,
            error,
            signIn,
            signOut,
            uploads,
            lastUploaded,
            trashed,
            markTrashed,
        }),
        [
            account,
            signingIn,
            error,
            signIn,
            signOut,
            uploads,
            lastUploaded,
            trashed,
        ],
    );
    return (
        <SessionContext.Provider value={value}>
            {children}
        </SessionContext.Provider>
    );
}

export function useSession(): Session {
    const session = useContext(SessionContext);
    if (!session) throw new Error("useSession needs a SessionProvider");
    return session;
}
