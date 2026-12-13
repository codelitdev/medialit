import { Redirect } from "expo-router";
import { ActivityIndicator, View } from "react-native";
import { useSession } from "../../session";
import { useStyles } from "../../ui";

/** Where the browser returns after sign-in. The sign-in itself finishes in
 * the session; this waits for it, then goes to All files. */
export default function OAuthCallback() {
    const { account } = useSession();
    const { colors, styles } = useStyles();
    if (account === undefined) {
        return (
            <View style={styles.center}>
                <ActivityIndicator color={colors.primary} />
            </View>
        );
    }
    return <Redirect href="/" />;
}
