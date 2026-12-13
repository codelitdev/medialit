/**
 * A file, opened from a folder as a native sheet: shown when the app can
 * show it, with its details. The header shares its link, opens it in the
 * browser, and moves it to the Trash.
 */
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useState } from "react";
import {
    ActivityIndicator,
    Alert,
    Platform,
    ScrollView,
    Share,
    Text,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getFile, moveToTrash, type FileDetails } from "../../api";
import { rememberedFile } from "../../files";
import { fileKind, formatBytes, formatDate } from "../../format";
import { HeaderActions } from "../../HeaderActions";
import { previewOf } from "../../previews";
import { useSession } from "../../session";
import { TextPreview } from "../../TextPreview";
import { space } from "../../theme";
import { Button, Icon, KIND_ICONS, useStyles } from "../../ui";

export default function FileScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const { colors, styles } = useStyles();
    const insets = useSafeAreaInsets();
    const { markTrashed } = useSession();
    const [details, setDetails] = useState<FileDetails | null>(null);
    const [error, setError] = useState<string | null>(null);
    const entry = details ?? rememberedFile(id);
    const url = details?.file;

    useEffect(() => {
        getFile(id)
            .then(setDetails)
            .catch((e: unknown) =>
                setError(e instanceof Error ? e.message : String(e)),
            );
    }, [id]);

    const open = () => {
        if (url) WebBrowser.openBrowserAsync(url).catch(() => undefined);
    };

    const shareLink = async () => {
        if (!url) return;
        if (Platform.OS === "web") {
            await Clipboard.setStringAsync(url);
            return;
        }
        await Share.share({ message: url, url }).catch(() => undefined);
    };

    const trash = () => {
        const go = async () => {
            try {
                await moveToTrash(id);
                markTrashed(id);
                router.back();
            } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
            }
        };
        if (Platform.OS === "web") {
            go();
            return;
        }
        Alert.alert(
            "Move to Trash?",
            `${entry?.originalFileName ?? "This file"} can be restored from the Trash for 30 days.`,
            [
                { text: "Cancel", style: "cancel" },
                { text: "Move to Trash", style: "destructive", onPress: go },
            ],
        );
    };

    const kind = fileKind(entry?.mimeType ?? "");
    const text = entry
        ? previewOf(entry.mimeType, entry.originalFileName)
        : null;

    return (
        <View style={[styles.screen, { paddingBottom: insets.bottom }]}>
            <Stack.Screen options={{ title: entry?.originalFileName ?? "" }} />
            {Platform.OS === "ios" && (
                <Stack.Toolbar placement="left">
                    <Stack.Toolbar.Button onPress={() => router.back()}>
                        Done
                    </Stack.Toolbar.Button>
                </Stack.Toolbar>
            )}
            <HeaderActions
                actions={[
                    {
                        kind: "button",
                        label:
                            Platform.OS === "web" ? "Copy link" : "Share link",
                        icon: Platform.OS === "web" ? "copy" : "share",
                        disabled: !url,
                        onPress: shareLink,
                    },
                    {
                        kind: "menu",
                        label: "More",
                        icon: "more",
                        title: entry?.originalFileName,
                        items: [
                            {
                                label: "Open in browser",
                                icon: "open",
                                disabled: !url,
                                onPress: open,
                            },
                            {
                                label: "Move to Trash",
                                icon: "trash",
                                destructive: true,
                                onPress: trash,
                            },
                        ],
                    },
                ]}
            />

            <View
                style={{
                    flex: 1,
                    backgroundColor: colors.muted,
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                {!details && !error ? (
                    <ActivityIndicator color={colors.primary} />
                ) : url && entry && kind === "image" ? (
                    <Image
                        source={{ uri: url }}
                        placeholder={
                            entry.thumbnail
                                ? { uri: entry.thumbnail }
                                : undefined
                        }
                        contentFit="contain"
                        transition={150}
                        style={{ width: "100%", height: "100%" }}
                        accessibilityLabel={entry.originalFileName}
                    />
                ) : url && (kind === "video" || kind === "audio") ? (
                    <Player url={url} />
                ) : url && entry && text ? (
                    <TextPreview
                        kind={text}
                        url={url}
                        size={entry.size}
                        fileName={entry.originalFileName}
                        mimeType={entry.mimeType}
                        onOpen={open}
                    />
                ) : (
                    <View style={{ alignItems: "center", gap: space[3] }}>
                        <Icon
                            name={KIND_ICONS[kind]}
                            size={48}
                            color={colors.mutedForeground}
                        />
                        {url && (
                            <Button
                                label="Open in browser"
                                icon="external-link"
                                variant="secondary"
                                onPress={open}
                            />
                        )}
                    </View>
                )}
            </View>

            <ScrollView
                style={{ flexGrow: 0, maxHeight: 220 }}
                contentContainerStyle={{ padding: space[5], gap: space[2] }}
            >
                {error && (
                    <Text
                        style={[styles.error, { marginBottom: space[2] }]}
                        accessibilityRole="alert"
                    >
                        {error}
                    </Text>
                )}
                {entry && (
                    <>
                        <Row label="Size" value={formatBytes(entry.size)} />
                        <Row label="Type" value={entry.mimeType} />
                        <Row
                            label="Uploaded"
                            value={formatDate(entry.createdAt)}
                        />
                        <Row
                            label="Access"
                            value={
                                entry.access === "private"
                                    ? "Private"
                                    : "Public"
                            }
                        />
                    </>
                )}
                {details?.processing &&
                    details.processing.status !== "ready" && (
                        <Row
                            label="Processing"
                            value={
                                details.processing.status === "failed"
                                    ? "Failed"
                                    : "In progress"
                            }
                        />
                    )}
            </ScrollView>
        </View>
    );
}

function Player({ url }: { url: string }) {
    const player = useVideoPlayer(url);
    return (
        <VideoView
            player={player}
            nativeControls
            contentFit="contain"
            allowsPictureInPicture={false}
            style={{ width: "100%", height: "100%" }}
        />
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
            }}
        >
            <Text style={styles.small}>{label}</Text>
            <Text style={[styles.small, { flexShrink: 1 }]} numberOfLines={1}>
                {value}
            </Text>
        </View>
    );
}
