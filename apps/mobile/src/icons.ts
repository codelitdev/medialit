/**
 * Icons for native header buttons and menus: SF Symbols on iOS, and on
 * Android the app's Feather icons drawn as images (Android menus take only
 * images).
 */
import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState, type ComponentProps } from "react";
import { Stack } from "expo-router";
import { Platform, type ImageSourcePropType } from "react-native";
import type { IconName } from "./ui";

/** What a toolbar button takes: an SF Symbol name or an image. */
type ToolbarIconProp = NonNullable<
    ComponentProps<typeof Stack.Toolbar.Button>["icon"]
>;
type SFSymbol = Extract<ToolbarIconProp, string>;

const ICONS = {
    upload: { ios: "plus", feather: "plus" },
    camera: { ios: "camera", feather: "camera" },
    photos: { ios: "photo.on.rectangle", feather: "image" },
    files: { ios: "folder", feather: "file" },
    account: { ios: "person.crop.circle", feather: "user" },
    share: { ios: "square.and.arrow.up", feather: "share-2" },
    more: { ios: "ellipsis.circle", feather: "more-vertical" },
    open: { ios: "safari", feather: "external-link" },
    copy: { ios: "doc.on.doc", feather: "copy" },
    trash: { ios: "trash", feather: "trash-2" },
} satisfies Record<string, { ios: SFSymbol; feather: IconName }>;

export type ToolbarIconName = keyof typeof ICONS;
type ToolbarIcon = SFSymbol | ImageSourcePropType | undefined;

const cache = new Map<string, ImageSourcePropType>();

/** Every toolbar icon, in `color` on Android. Android icons are undefined
 * for the first moment, while they're drawn. */
export function useToolbarIcons(
    color: string,
): Record<ToolbarIconName, ToolbarIcon> {
    const [, redraw] = useState(0);
    const names = Object.keys(ICONS) as ToolbarIconName[];

    useEffect(() => {
        if (Platform.OS !== "android") return;
        let live = true;
        Promise.all(
            names.map(async (name) => {
                const key = `${name}:${color}`;
                if (cache.has(key)) return;
                const source = await Feather.getImageSource(
                    ICONS[name].feather,
                    24,
                    color,
                );
                if (source) cache.set(key, source);
            }),
        )
            .then(() => live && redraw((n) => n + 1))
            .catch(() => undefined);
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [color]);

    return Object.fromEntries(
        names.map((name) => [
            name,
            Platform.OS === "ios"
                ? ICONS[name].ios
                : cache.get(`${name}:${color}`),
        ]),
    ) as Record<ToolbarIconName, ToolbarIcon>;
}
