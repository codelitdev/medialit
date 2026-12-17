/**
 * The app's navigation: a native stack, so headers, the back button, back
 * gestures and sheets are the platform's own, in MediaLit's colours and type.
 */
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useColorScheme, View } from "react-native";
import { SessionProvider } from "../session";
import { fontFiles, useColors } from "../theme";

export default function RootLayout() {
    const [fontsLoaded, fontError] = useFonts(fontFiles);
    const colors = useColors();
    const dark = useColorScheme() === "dark";
    // The native header takes light or dark from this theme, so it must
    // follow the phone, or iOS draws light glass over a dark screen.
    const base = dark ? DarkTheme : DefaultTheme;
    const theme = {
        ...base,
        colors: {
            ...base.colors,
            primary: colors.primary,
            background: colors.background,
            card: colors.background,
            text: colors.foreground,
            border: colors.border,
            notification: colors.destructive,
        },
    };
    if (!fontsLoaded && !fontError) {
        return <View style={{ flex: 1, backgroundColor: colors.background }} />;
    }
    return (
        <ThemeProvider value={theme}>
            <SessionProvider>
                <StatusBar style="auto" />
                <Stack
                    screenOptions={{
                        headerStyle: { backgroundColor: colors.background },
                        headerTintColor: colors.primary,
                        headerTitleStyle: {
                            fontFamily: "HankenGrotesk_600SemiBold",
                            color: colors.foreground,
                        },
                        headerLargeTitleStyle: {
                            fontFamily: "HankenGrotesk_700Bold",
                            color: colors.foreground,
                        },
                        headerShadowVisible: false,
                        headerBackButtonDisplayMode: "minimal",
                        contentStyle: { backgroundColor: colors.background },
                    }}
                >
                    <Stack.Screen
                        name="index"
                        options={{ title: "MediaLit" }}
                    />
                    <Stack.Screen name="folder/[...path]" />
                    <Stack.Screen
                        name="file/[id]"
                        options={{ presentation: "modal", title: "" }}
                    />
                    <Stack.Screen
                        name="account"
                        options={{ presentation: "modal", title: "Account" }}
                    />
                    <Stack.Screen
                        name="server"
                        options={{
                            presentation: "modal",
                            title: "Self-hosted server",
                        }}
                    />
                    <Stack.Screen
                        name="oauth/callback"
                        options={{ headerShown: false }}
                    />
                </Stack>
            </SessionProvider>
        </ThemeProvider>
    );
}
