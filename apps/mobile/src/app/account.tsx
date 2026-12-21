/** The signed-in account: who, which MediaLit, and Sign out. */
import Constants from "expo-constants";
import { router } from "expo-router";
import {
    Alert,
    Platform,
    Pressable,
    ScrollView,
    Text,
    View,
} from "react-native";
import { serverName } from "../servers";
import { useSession } from "../session";
import { radius, space } from "../theme";
import { useStyles } from "../ui";

export default function AccountScreen() {
    const { account, signOut, uploads } = useSession();
    const { colors, styles } = useStyles();
    const email = account?.email;
    const unfinished = uploads.items.filter(
        (item) => item.state !== "done" && item.state !== "failed",
    ).length;

    const confirmSignOut = () => {
        const go = async () => {
            await signOut();
            router.dismissAll();
        };
        if (Platform.OS === "web") {
            go();
            return;
        }
        Alert.alert(
            "Sign out?",
            unfinished
                ? "Unfinished uploads stop, and continue when you sign in to this account again."
                : "You can sign in again at any time.",
            [
                { text: "Cancel", style: "cancel" },
                { text: "Sign out", style: "destructive", onPress: go },
            ],
        );
    };

    const group = [
        styles.card,
        { borderRadius: radius.card, overflow: "hidden" as const },
    ];

    return (
        <ScrollView
            style={styles.screen}
            contentContainerStyle={{ padding: space[5], gap: space[6] }}
            contentInsetAdjustmentBehavior="automatic"
        >
            <View style={{ alignItems: "center", gap: space[2] }}>
                <View
                    style={{
                        width: 64,
                        height: 64,
                        borderRadius: radius.full,
                        backgroundColor: colors.primary,
                        alignItems: "center",
                        justifyContent: "center",
                    }}
                >
                    <Text
                        style={[
                            styles.heading,
                            { color: colors.primaryForeground },
                        ]}
                    >
                        {(email?.[0] ?? "?").toUpperCase()}
                    </Text>
                </View>
                <Text style={styles.bodyStrong}>{email ?? "Signed in"}</Text>
            </View>

            <View style={group}>
                <Row
                    label="Server"
                    value={account ? serverName(account.endpoint) : "–"}
                />
                <View style={[styles.divider, { marginLeft: space[4] }]} />
                <Row
                    label="App version"
                    value={Constants.expoConfig?.version ?? "–"}
                />
            </View>

            <View style={group}>
                <Pressable
                    onPress={confirmSignOut}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                        { padding: space[4], alignItems: "center" },
                        pressed && { backgroundColor: colors.muted },
                    ]}
                >
                    <Text
                        style={[
                            styles.bodyStrong,
                            { color: colors.destructive },
                        ]}
                    >
                        Sign out
                    </Text>
                </Pressable>
            </View>
        </ScrollView>
    );
}

function Row({ label, value }: { label: string; value: string }) {
    const { styles } = useStyles();
    return (
        <View
            style={{
                flexDirection: "row",
                justifyContent: "space-between",
                gap: space[4],
                padding: space[4],
            }}
        >
            <Text style={styles.label}>{label}</Text>
            <Text style={[styles.small, { flexShrink: 1 }]} numberOfLines={1}>
                {value}
            </Text>
        </View>
    );
}
