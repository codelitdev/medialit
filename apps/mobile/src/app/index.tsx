import { router, Stack } from "expo-router";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FolderScreen } from "../FolderScreen";
import { useSession } from "../session";
import { space } from "../theme";
import { Button, useStyles } from "../ui";

/** All files, or sign-in when nobody is signed in. */
export default function Home() {
    const { account } = useSession();
    const { colors, styles } = useStyles();
    if (account === undefined) {
        return (
            <View style={styles.center}>
                <Stack.Screen options={{ headerShown: false }} />
                <ActivityIndicator color={colors.primary} />
            </View>
        );
    }
    if (account === null) return <SignIn />;
    return <FolderScreen folder="/" />;
}

function SignIn() {
    const { signIn, signingIn, error } = useSession();
    const { styles } = useStyles();
    const insets = useSafeAreaInsets();
    return (
        <View
            style={[
                styles.screen,
                styles.pad,
                {
                    paddingTop: insets.top + space[6],
                    paddingBottom: insets.bottom + space[6],
                },
            ]}
        >
            <Stack.Screen options={{ headerShown: false }} />
            <View
                style={{
                    flex: 1,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: space[3],
                }}
            >
                <Image
                    source={require("../../assets/logo.png")}
                    style={{ width: 72, height: 72, marginBottom: space[3] }}
                    accessibilityIgnoresInvertColors
                />
                <Text
                    style={[styles.heading, { textAlign: "center" }]}
                    accessibilityRole="header"
                >
                    MediaLit
                </Text>
                <Text
                    style={[
                        styles.body,
                        { textAlign: "center", maxWidth: 280 },
                    ]}
                >
                    Browse, preview and upload your files from anywhere.
                </Text>
            </View>

            <View style={{ gap: space[3] }}>
                {error && (
                    <Text
                        style={[styles.error, { textAlign: "center" }]}
                        accessibilityRole="alert"
                    >
                        {error}
                    </Text>
                )}
                <Button
                    label={signingIn ? "Signing in…" : "Sign in"}
                    onPress={() => signIn()}
                    disabled={signingIn}
                />
                <Pressable
                    onPress={() => router.push("/server")}
                    accessibilityRole="button"
                    hitSlop={8}
                    style={{ alignSelf: "center", paddingVertical: space[1] }}
                >
                    <Text style={styles.link}>Use a self-hosted server</Text>
                </Pressable>
            </View>
        </View>
    );
}
