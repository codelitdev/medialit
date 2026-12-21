/**
 * Signing in to a self-hosted MediaLit: the server's address, checked
 * before the browser opens. The last address is kept for next time.
 */
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Text, TextInput } from "react-native";
import { checkServer } from "../auth";
import { serverAddress, ServerAddressError } from "../servers";
import { useSession } from "../session";
import { storage } from "../storage";
import { radius, space, type } from "../theme";
import { Button, useStyles } from "../ui";

const LAST_SERVER_KEY = "medialit.last-server";

export default function ServerScreen() {
    const { signIn, error: signInError } = useSession();
    const { colors, styles } = useStyles();
    const [input, setInput] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<"checking" | "signing-in" | null>(null);

    useEffect(() => {
        storage
            .get(LAST_SERVER_KEY)
            .then((last) => last && setInput((now) => now || last))
            .catch(() => undefined);
    }, []);

    const go = async () => {
        setError(null);
        let address: string;
        try {
            address = serverAddress(input);
        } catch (e) {
            setError(e instanceof ServerAddressError ? e.message : String(e));
            return;
        }
        setBusy("checking");
        try {
            await checkServer(address);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(null);
            return;
        }
        await storage.set(LAST_SERVER_KEY, address).catch(() => undefined);
        setBusy("signing-in");
        const signedIn = await signIn(address);
        setBusy(null);
        if (signedIn) router.dismissAll();
    };

    const shown = error ?? (busy ? null : signInError);

    return (
        <KeyboardAvoidingView
            style={[styles.screen, { padding: space[5], gap: space[3] }]}
            behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
            <Stack.Screen options={{ title: "Self-hosted server" }} />
            <Text style={styles.body}>
                Enter the address of the MediaLit server you or your team runs.
                You&apos;ll sign in on that server.
            </Text>
            <TextInput
                value={input}
                onChangeText={(text) => {
                    setInput(text);
                    setError(null);
                }}
                onSubmitEditing={go}
                placeholder="media.example.com"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="url"
                keyboardType="url"
                textContentType="URL"
                inputMode="url"
                returnKeyType="go"
                autoFocus
                editable={!busy}
                accessibilityLabel="Server address"
                selectionColor={colors.primary}
                cursorColor={colors.primary}
                style={{
                    ...type("body"),
                    color: colors.foreground,
                    backgroundColor: colors.card,
                    borderWidth: 1,
                    borderColor: error ? colors.destructive : colors.input,
                    borderRadius: radius.control,
                    paddingHorizontal: space[4],
                    paddingVertical: space[3],
                    marginTop: space[2],
                }}
            />
            {shown && (
                <Text style={styles.error} accessibilityRole="alert">
                    {shown}
                </Text>
            )}
            <Button
                label={
                    busy === "checking"
                        ? "Checking…"
                        : busy === "signing-in"
                          ? "Signing in…"
                          : "Continue"
                }
                onPress={go}
                disabled={!!busy || !input.trim()}
                style={{ marginTop: space[2] }}
            />
        </KeyboardAvoidingView>
    );
}
