/**
 * A menu's actions on Android and web: a Material bottom sheet from
 * `@expo/ui` on Android, or the platform's alert where that sheet isn't
 * available (an older Expo Go, the web).
 */
import { useEffect } from "react";
import { Alert, Platform, Pressable, Text, View } from "react-native";
import type { ToolbarIconName } from "./icons";
import { hasNativeSheet, NativeSheet } from "./NativeSheet";
import { space } from "./theme";
import { Icon, useStyles, type IconName } from "./ui";

export interface SheetAction {
    label: string;
    icon: ToolbarIconName;
    onPress: () => void;
    destructive?: boolean;
    disabled?: boolean;
}

export function ActionSheet({
    open,
    title,
    actions,
    icons,
    onClose,
}: {
    open: boolean;
    title?: string;
    actions: SheetAction[];
    icons: Record<ToolbarIconName, IconName>;
    onClose: () => void;
}) {
    const { colors, styles } = useStyles();

    // Without the sheet, a native alert lists the actions.
    useEffect(() => {
        if (!open || hasNativeSheet) return;
        const enabled = actions.filter((action) => !action.disabled);
        if (Platform.OS === "web") {
            onClose();
            return;
        }
        Alert.alert(
            title ?? "",
            undefined,
            [
                ...enabled.map((action) => ({
                    text: action.label,
                    style: action.destructive
                        ? ("destructive" as const)
                        : ("default" as const),
                    onPress: action.onPress,
                })),
                { text: "Cancel", style: "cancel" as const },
            ],
            { cancelable: true, onDismiss: onClose },
        );
        onClose();
    }, [open, actions, title, onClose]);

    if (!open || !hasNativeSheet) return null;

    return (
        <NativeSheet
            onClose={onClose}
            containerColor={colors.card}
            contentColor={colors.foreground}
        >
            <View
                style={{
                    paddingHorizontal: space[2],
                    paddingBottom: space[6],
                }}
            >
                {title && (
                    <Text
                        style={[
                            styles.label,
                            {
                                color: colors.mutedForeground,
                                paddingHorizontal: space[4],
                                paddingBottom: space[2],
                            },
                        ]}
                    >
                        {title}
                    </Text>
                )}
                {actions.map((action) => {
                    const color = action.destructive
                        ? colors.destructive
                        : colors.foreground;
                    return (
                        <Pressable
                            key={action.label}
                            accessibilityRole="button"
                            disabled={action.disabled}
                            android_ripple={{ color: colors.muted }}
                            onPress={() => {
                                onClose();
                                action.onPress();
                            }}
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: space[4],
                                paddingHorizontal: space[4],
                                paddingVertical: space[4],
                                opacity: action.disabled ? 0.4 : 1,
                            }}
                        >
                            <Icon
                                name={icons[action.icon]}
                                color={
                                    action.destructive
                                        ? colors.destructive
                                        : colors.primary
                                }
                            />
                            <Text style={[styles.bodyStrong, { color }]}>
                                {action.label}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>
        </NativeSheet>
    );
}
