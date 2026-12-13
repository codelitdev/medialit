/**
 * Shows a text file in the preview: loads it from the file's URL and renders
 * it as a page in a web view, with JavaScript off. Links open in the browser.
 */
import * as WebBrowser from "expo-web-browser";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import {
    MAX_TEXT_PREVIEW_BYTES,
    previewPage,
    type TextPreview as Kind,
} from "./previews";
import { formatBytes } from "./format";
import { space } from "./theme";
import { Button, useStyles } from "./ui";

type State =
    | { status: "loading" }
    | { status: "ready"; text: string }
    | { status: "tooLarge" }
    | { status: "error" };

export function TextPreview({
    kind,
    url,
    size,
    fileName,
    mimeType,
    onOpen,
}: {
    kind: Kind;
    url: string;
    size: number;
    fileName: string;
    mimeType: string;
    onOpen: () => void;
}) {
    const { colors, styles } = useStyles();
    const [state, setState] = useState<State>({ status: "loading" });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (size > MAX_TEXT_PREVIEW_BYTES) {
            setState({ status: "tooLarge" });
            return;
        }
        const controller = new AbortController();
        setState({ status: "loading" });
        fetch(url, { signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw new Error(String(response.status));
                setState({ status: "ready", text: await response.text() });
            })
            .catch(() => {
                if (!controller.signal.aborted) setState({ status: "error" });
            });
        return () => controller.abort();
    }, [url, size, attempt]);

    const html = useMemo(
        () =>
            state.status === "ready"
                ? previewPage(kind, state.text, fileName, mimeType, colors)
                : "",
        [state, kind, fileName, mimeType, colors],
    );

    if (state.status === "loading") {
        return <ActivityIndicator color={colors.primary} />;
    }
    if (state.status !== "ready") {
        return (
            <View
                style={{
                    alignItems: "center",
                    gap: space[3],
                    padding: space[5],
                }}
            >
                <Text style={[styles.small, { textAlign: "center" }]}>
                    {state.status === "tooLarge"
                        ? `This file is too large to preview here (over ${formatBytes(MAX_TEXT_PREVIEW_BYTES)}).`
                        : "This file couldn't be loaded."}
                </Text>
                {state.status === "error" ? (
                    <Button
                        label="Try again"
                        variant="secondary"
                        onPress={() => setAttempt((n) => n + 1)}
                    />
                ) : (
                    <Button
                        label="Open"
                        icon="external-link"
                        variant="secondary"
                        onPress={onOpen}
                    />
                )}
            </View>
        );
    }
    if (Platform.OS === "web") {
        return (
            <iframe
                srcDoc={html}
                sandbox=""
                title={`Contents of ${fileName}`}
                style={{ border: 0, width: "100%", height: "100%" }}
            />
        );
    }
    return (
        <WebView
            originWhitelist={["about:*"]}
            source={{ html }}
            javaScriptEnabled={false}
            style={{ width: "100%", flex: 1, backgroundColor: colors.card }}
            containerStyle={{ width: "100%", flex: 1 }}
            accessibilityLabel={`Contents of ${fileName}`}
            onShouldStartLoadWithRequest={(request) => {
                if (request.url.startsWith("about:")) return true;
                if (/^(https?|mailto):/i.test(request.url)) {
                    WebBrowser.openBrowserAsync(request.url).catch(
                        () => undefined,
                    );
                }
                return false;
            }}
        />
    );
}
