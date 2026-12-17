/**
 * One folder of the app's files, as the web app's Files page shows them:
 * its folders, then its files. The header's Upload menu uploads into it.
 */
import { Image } from "expo-image";
import { router, Stack } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
    Alert,
    FlatList,
    Platform,
    Pressable,
    RefreshControl,
    Text,
    useWindowDimensions,
    View,
} from "react-native";
import {
    listFiles,
    listFolders,
    type FileEntry,
    type FolderEntry,
} from "./api";
import { rememberFile } from "./files";
import {
    fileCount,
    fileKind,
    formatBytes,
    progressOf,
    statusLine,
} from "./format";
import { HeaderActions } from "./HeaderActions";
import { folderTitle } from "./naming";
import {
    chooseFiles,
    choosePhotosAndVideos,
    takeWithCamera,
    type Picked,
} from "./pick";
import { useSession } from "./session";
import { radius, space } from "./theme";
import { Button, Icon, KIND_ICONS, useStyles } from "./ui";
import type { UploadItem } from "./uploads";

const PAGE_SIZE = 30;
const COLUMNS = 2;

interface Listing {
    folders: FolderEntry[];
    files: FileEntry[];
    page: number;
    more: boolean;
}

/** The logo and name, as the home screen's title. */
function HomeTitle() {
    const { styles } = useStyles();
    return (
        <View
            style={{
                flexDirection: "row",
                alignItems: "center",
                gap: space[2],
            }}
            accessibilityRole="header"
            accessibilityLabel="MediaLit"
        >
            <Image
                source={require("../assets/logo.png")}
                style={styles.logo}
                contentFit="contain"
            />
            <Text style={[styles.brand, { flex: 0 }]}>MediaLit</Text>
        </View>
    );
}

/** The route for a folder: `/photos/2026` opens `/folder/photos/2026`. */
function openFolder(path: string) {
    router.push({
        pathname: "/folder/[...path]",
        params: { path: path.split("/").filter(Boolean) },
    });
}

export function FolderScreen({ folder }: { folder: string }) {
    const { colors, styles } = useStyles();
    const { width } = useWindowDimensions();
    const { uploads, lastUploaded, trashed } = useSession();
    const [listing, setListing] = useState<Listing | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const loadId = useRef(0);
    const listingRef = useRef(listing);
    listingRef.current = listing;

    const load = useCallback(
        async (mode: "open" | "refresh" | "more") => {
            const id = ++loadId.current;
            if (mode === "refresh") setRefreshing(true);
            if (mode === "more") setLoadingMore(true);
            setError(null);
            try {
                const current = mode === "more" ? listingRef.current : null;
                const page = current ? current.page + 1 : 1;
                const [folders, files] = await Promise.all([
                    current
                        ? Promise.resolve(current.folders)
                        : listFolders(folder),
                    listFiles(folder, page, PAGE_SIZE),
                ]);
                if (id !== loadId.current) return;
                setListing({
                    folders,
                    files: current ? [...current.files, ...files] : files,
                    page,
                    more: files.length === PAGE_SIZE,
                });
            } catch (e) {
                if (id === loadId.current) {
                    setError(e instanceof Error ? e.message : String(e));
                }
            } finally {
                if (id === loadId.current) {
                    setRefreshing(false);
                    setLoadingMore(false);
                }
            }
        },
        [folder],
    );

    useEffect(() => {
        load("open");
    }, [load]);

    // Show a finished upload when it landed here or in a folder inside.
    useEffect(() => {
        if (!lastUploaded) return;
        const inside = folder === "/" ? "/" : `${folder}/`;
        if (
            lastUploaded.folder === folder ||
            lastUploaded.folder.startsWith(inside)
        ) {
            load("refresh");
        }
    }, [lastUploaded, folder, load]);

    // Drop a file moved to the Trash from its preview.
    useEffect(() => {
        if (!trashed) return;
        setListing((current) =>
            current
                ? {
                      ...current,
                      files: current.files.filter(
                          (file) => file.mediaId !== trashed,
                      ),
                  }
                : current,
        );
    }, [trashed]);

    const pick = async (how: (folder: string) => Promise<Picked[]>) => {
        setError(null);
        try {
            const picked = await how(folder);
            if (picked.length) uploads.add(picked);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    };

    const confirmRemove = (item: UploadItem) => {
        const unfinished = item.state !== "done" && item.state !== "failed";
        if (!unfinished || Platform.OS === "web") {
            uploads.remove(item.id);
            return;
        }
        Alert.alert(
            "Stop this upload?",
            "The file stays on your phone. What was uploaded so far is discarded.",
            [
                { text: "Keep uploading", style: "cancel" },
                {
                    text: "Stop",
                    style: "destructive",
                    onPress: () => uploads.remove(item.id),
                },
            ],
        );
    };

    const active = uploads.items.filter((item) => item.state !== "done");
    const tile = (width - space[5] * 2 - space[3] * (COLUMNS - 1)) / COLUMNS;
    const root = folder === "/";

    const header = (
        <View style={{ gap: space[4], paddingBottom: space[4] }}>
            {error && (
                <Text style={styles.error} accessibilityRole="alert">
                    {error}
                </Text>
            )}
            {active.length > 0 && (
                <View
                    style={[styles.card, { padding: space[4], gap: space[3] }]}
                >
                    <Text style={styles.label}>
                        Uploading {fileCount(active.length)}
                    </Text>
                    {active.map((item) => (
                        <UploadRow
                            key={item.id}
                            item={item}
                            onRetry={() => uploads.retry(item.id)}
                            onRemove={() => confirmRemove(item)}
                        />
                    ))}
                </View>
            )}
            {listing && listing.folders.length > 0 && (
                <View style={{ gap: space[2] }}>
                    {listing.folders.map((entry) => (
                        <FolderRow
                            key={entry.path}
                            entry={entry}
                            onPress={() => openFolder(entry.path)}
                        />
                    ))}
                </View>
            )}
        </View>
    );

    return (
        <>
            <Stack.Screen
                options={{
                    headerShown: true,
                    title: root ? "MediaLit" : folderTitle(folder),
                    // Home shows the logo and name; a custom title has no
                    // large-title form on iOS, so home keeps the small one.
                    headerLargeTitle: false,
                    headerTitle: root ? () => <HomeTitle /> : undefined,
                }}
            />
            <HeaderActions
                actions={[
                    {
                        kind: "menu",
                        label: "Upload",
                        icon: "upload",
                        title: "Upload to this folder",
                        items: [
                            ...(Platform.OS === "web"
                                ? []
                                : [
                                      {
                                          label: "Take photo or video",
                                          icon: "camera" as const,
                                          onPress: () => pick(takeWithCamera),
                                      },
                                  ]),
                            {
                                label: "Photos and videos",
                                icon: "photos",
                                onPress: () => pick(choosePhotosAndVideos),
                            },
                            {
                                label: "Files",
                                icon: "files",
                                onPress: () => pick(chooseFiles),
                            },
                        ],
                    },
                    ...(root
                        ? [
                              {
                                  kind: "button" as const,
                                  label: "Account",
                                  icon: "account" as const,
                                  onPress: () => router.push("/account"),
                              },
                          ]
                        : []),
                ]}
            />

            {!listing && !error ? (
                <View style={styles.center}>
                    <ActivityIndicator color={colors.primary} />
                </View>
            ) : (
                <FlatList
                    data={listing?.files ?? []}
                    keyExtractor={(file) => file.mediaId}
                    numColumns={COLUMNS}
                    style={styles.screen}
                    contentInsetAdjustmentBehavior="automatic"
                    columnWrapperStyle={{ gap: space[3] }}
                    contentContainerStyle={[
                        styles.pad,
                        {
                            gap: space[3],
                            paddingTop: space[2],
                            paddingBottom: space[8],
                        },
                    ]}
                    ListHeaderComponent={header}
                    ListEmptyComponent={
                        listing && !listing.folders.length ? (
                            <Empty onUpload={() => pick(chooseFiles)} />
                        ) : undefined
                    }
                    ListFooterComponent={
                        listing?.more ? (
                            <ActivityIndicator
                                color={colors.primary}
                                style={{ marginVertical: space[4] }}
                            />
                        ) : undefined
                    }
                    onEndReachedThreshold={0.5}
                    onEndReached={() => {
                        if (listing?.more && !loadingMore && !refreshing) {
                            load("more");
                        }
                    }}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => load("refresh")}
                            tintColor={colors.primary}
                            colors={[colors.primary]}
                        />
                    }
                    renderItem={({ item }) => (
                        <FileTile
                            entry={item}
                            size={tile}
                            onPress={() => {
                                rememberFile(item);
                                router.push({
                                    pathname: "/file/[id]",
                                    params: { id: item.mediaId },
                                });
                            }}
                        />
                    )}
                />
            )}
        </>
    );
}

function FolderRow({
    entry,
    onPress,
}: {
    entry: FolderEntry;
    onPress: () => void;
}) {
    const { colors, styles } = useStyles();
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="button"
            style={({ pressed }) => [
                styles.card,
                {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: space[3],
                    paddingHorizontal: space[4],
                    paddingVertical: space[3],
                    borderRadius: radius.control + 2,
                },
                pressed && { backgroundColor: colors.muted },
            ]}
        >
            <Icon name="folder" color={colors.primary} />
            <View style={styles.grow}>
                <Text style={styles.bodyStrong} numberOfLines={1}>
                    {entry.name}
                </Text>
                <Text style={styles.caption}>
                    {fileCount(entry.files)} · {formatBytes(entry.size)}
                </Text>
            </View>
            <Icon
                name="chevron-right"
                size={18}
                color={colors.mutedForeground}
            />
        </Pressable>
    );
}

function FileTile({
    entry,
    size,
    onPress,
}: {
    entry: FileEntry;
    size: number;
    onPress: () => void;
}) {
    const { colors, styles } = useStyles();
    const kind = fileKind(entry.mimeType);
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={`${entry.originalFileName}, ${formatBytes(entry.size)}`}
            style={({ pressed }) => [
                styles.card,
                { width: size, overflow: "hidden" },
                pressed && { opacity: 0.85 },
            ]}
        >
            <View
                style={{
                    height: size * 0.75,
                    backgroundColor: colors.muted,
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                {entry.thumbnail ? (
                    <Image
                        source={{ uri: entry.thumbnail }}
                        contentFit="cover"
                        transition={150}
                        recyclingKey={entry.mediaId}
                        style={{ width: "100%", height: "100%" }}
                    />
                ) : (
                    <Icon
                        name={KIND_ICONS[kind]}
                        size={28}
                        color={colors.mutedForeground}
                    />
                )}
                {kind === "video" && entry.thumbnail && (
                    <View
                        style={{
                            position: "absolute",
                            right: space[2],
                            bottom: space[2],
                            backgroundColor: "rgba(0,0,0,0.55)",
                            borderRadius: radius.full,
                            padding: space[1],
                        }}
                    >
                        <Icon name="film" size={12} color="#fff" />
                    </View>
                )}
            </View>
            <View style={{ padding: space[3], gap: 2 }}>
                <Text style={styles.label} numberOfLines={1}>
                    {entry.originalFileName}
                </Text>
                <View
                    style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: space[1],
                    }}
                >
                    {entry.access === "private" && (
                        <Icon
                            name="lock"
                            size={11}
                            color={colors.mutedForeground}
                        />
                    )}
                    <Text style={styles.caption}>
                        {formatBytes(entry.size)}
                    </Text>
                </View>
            </View>
        </Pressable>
    );
}

function UploadRow({
    item,
    onRetry,
    onRemove,
}: {
    item: UploadItem;
    onRetry: () => void;
    onRemove: () => void;
}) {
    const { colors, styles } = useStyles();
    const failed = item.state === "failed";
    return (
        <View style={{ gap: space[1] }}>
            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: space[3],
                }}
            >
                <Text style={[styles.small, styles.grow]} numberOfLines={1}>
                    {item.name}
                </Text>
                {failed && (
                    <Pressable onPress={onRetry} hitSlop={8}>
                        <Text style={styles.link}>Retry</Text>
                    </Pressable>
                )}
                <Pressable onPress={onRemove} hitSlop={8}>
                    <Text style={styles.quiet}>
                        {failed ? "Remove" : "Stop"}
                    </Text>
                </Pressable>
            </View>
            <Text
                style={[
                    styles.caption,
                    failed && { color: colors.destructive },
                ]}
            >
                {statusLine(item)}
                {item.folder !== "/" ? ` · ${item.folder}` : ""}
            </Text>
            {!failed && (
                <View style={styles.track}>
                    <View
                        style={[
                            styles.bar,
                            { width: `${Math.round(progressOf(item) * 100)}%` },
                        ]}
                    />
                </View>
            )}
        </View>
    );
}

function Empty({ onUpload }: { onUpload: () => void }) {
    const { colors, styles } = useStyles();
    return (
        <View
            style={{
                alignItems: "center",
                gap: space[3],
                paddingVertical: space[12],
            }}
        >
            <Icon name="folder" size={36} color={colors.mutedForeground} />
            <Text style={styles.h3}>No files here yet</Text>
            <Text style={[styles.small, { textAlign: "center" }]}>
                Upload photos, videos or any other file to this folder.
            </Text>
            <Button
                label="Choose files"
                icon="upload"
                variant="secondary"
                onPress={onUpload}
            />
        </View>
    );
}
