/**
 * A screen's header buttons and menus, each platform's own way:
 *
 * - iOS: header toolbar buttons and UIKit menus (`Stack.Toolbar`).
 * - Android: icon buttons in the native header, and a menu opens a Material
 *   bottom sheet, as Google Drive's New and file actions do. Expo Go's
 *   `@expo/ui` lacks the views `Stack.Toolbar` needs on Android, so it isn't
 *   used there.
 * - Web: icon buttons, and a menu opens the same sheet.
 */
import { Stack } from "expo-router";
import { Fragment, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { ActionSheet, type SheetAction } from "./ActionSheet";
import { useToolbarIcons, type ToolbarIconName } from "./icons";
import { space } from "./theme";
import { Icon, useStyles, type IconName } from "./ui";

export type HeaderAction =
    | {
          kind: "button";
          label: string;
          icon: ToolbarIconName;
          onPress: () => void;
          disabled?: boolean;
      }
    | {
          kind: "menu";
          label: string;
          icon: ToolbarIconName;
          /** Shown at the top of the menu. */
          title?: string;
          items: SheetAction[];
      };

/** Feather names for the Android and web header. */
const FEATHER: Record<ToolbarIconName, IconName> = {
    upload: "plus",
    camera: "camera",
    photos: "image",
    files: "file",
    account: "user",
    share: "share-2",
    more: "more-vertical",
    open: "external-link",
    copy: "copy",
    trash: "trash-2",
};

export function HeaderActions({ actions }: { actions: HeaderAction[] }) {
    const { colors } = useStyles();
    const icons = useToolbarIcons(colors.primary);
    const [open, setOpen] = useState<Extract<
        HeaderAction,
        { kind: "menu" }
    > | null>(null);

    if (Platform.OS === "ios") {
        return (
            <Stack.Toolbar placement="right">
                {actions.map((action) =>
                    action.kind === "button" ? (
                        <Stack.Toolbar.Button
                            key={action.label}
                            icon={icons[action.icon]}
                            accessibilityLabel={action.label}
                            disabled={action.disabled}
                            onPress={action.onPress}
                        />
                    ) : (
                        <Stack.Toolbar.Menu
                            key={action.label}
                            icon={icons[action.icon]}
                            accessibilityLabel={action.label}
                            title={action.title}
                        >
                            {action.items.map((item) => (
                                <Stack.Toolbar.MenuAction
                                    key={item.label}
                                    icon={icons[item.icon]}
                                    destructive={item.destructive}
                                    disabled={item.disabled}
                                    onPress={item.onPress}
                                >
                                    {item.label}
                                </Stack.Toolbar.MenuAction>
                            ))}
                        </Stack.Toolbar.Menu>
                    ),
                )}
            </Stack.Toolbar>
        );
    }

    return (
        <Fragment>
            <Stack.Screen
                options={{
                    headerRight: () => (
                        <View
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: space[1],
                            }}
                        >
                            {actions.map((action) => {
                                const disabled =
                                    action.kind === "button" && action.disabled;
                                return (
                                    <Pressable
                                        key={action.label}
                                        accessibilityRole="button"
                                        accessibilityLabel={action.label}
                                        disabled={disabled}
                                        hitSlop={4}
                                        android_ripple={{
                                            color: colors.muted,
                                            borderless: true,
                                            radius: 22,
                                        }}
                                        onPress={() =>
                                            action.kind === "button"
                                                ? action.onPress()
                                                : setOpen(action)
                                        }
                                        style={{
                                            width: 44,
                                            height: 44,
                                            alignItems: "center",
                                            justifyContent: "center",
                                            opacity: disabled ? 0.4 : 1,
                                        }}
                                    >
                                        <Icon
                                            name={FEATHER[action.icon]}
                                            size={22}
                                            color={colors.foreground}
                                        />
                                    </Pressable>
                                );
                            })}
                        </View>
                    ),
                }}
            />
            <ActionSheet
                open={!!open}
                title={open?.title}
                actions={open?.items ?? []}
                icons={FEATHER}
                onClose={() => setOpen(null)}
            />
        </Fragment>
    );
}
