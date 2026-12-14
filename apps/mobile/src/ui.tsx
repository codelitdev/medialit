/** Shared pieces of the design system for the app's screens. */
import Feather from "@expo/vector-icons/Feather";
import { useMemo, type ComponentProps } from "react";
import {
    Pressable,
    StyleSheet,
    Text,
    useColorScheme,
    type StyleProp,
    type ViewStyle,
} from "react-native";
import type { FileKind } from "./format";
import {
    cardShadow,
    radius,
    space,
    type,
    useColors,
    type Colors,
} from "./theme";

export type IconName = ComponentProps<typeof Feather>["name"];

/** Feather icons: the same outline style as the web app's lucide icons. */
export function Icon({
    name,
    size = 20,
    color,
}: {
    name: IconName;
    size?: number;
    color: string;
}) {
    return <Feather name={name} size={size} color={color} />;
}

export const KIND_ICONS: Record<FileKind, IconName> = {
    image: "image",
    video: "film",
    audio: "music",
    pdf: "file-text",
    text: "file-text",
    other: "file",
};

export function useStyles() {
    const colors = useColors();
    const scheme = useColorScheme() === "dark" ? "dark" : "light";
    return useMemo(
        () => ({ colors, scheme, styles: makeStyles(colors, scheme) }),
        [colors, scheme],
    );
}

/** The design system's Button, large size. */
export function Button({
    label,
    icon,
    onPress,
    disabled,
    variant = "primary",
    style,
}: {
    label: string;
    icon?: IconName;
    onPress: () => void;
    disabled?: boolean;
    variant?: "primary" | "secondary" | "destructive";
    style?: StyleProp<ViewStyle>;
}) {
    const { colors, styles } = useStyles();
    const background = {
        primary: [colors.primary, colors.primaryHover],
        secondary: [colors.secondary, colors.border],
        destructive: [colors.destructiveSoft, colors.destructiveSoft],
    }[variant];
    const foreground = {
        primary: colors.primaryForeground,
        secondary: colors.secondaryForeground,
        destructive: colors.destructive,
    }[variant];
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            style={({ pressed }) => [
                styles.button,
                { backgroundColor: background[pressed ? 1 : 0] },
                disabled && { opacity: 0.5 },
                style,
            ]}
        >
            {icon && <Icon name={icon} size={18} color={foreground} />}
            <Text style={[styles.buttonLabel, { color: foreground }]}>
                {label}
            </Text>
        </Pressable>
    );
}

/** A square, borderless button around an icon. */
export function IconButton({
    icon,
    label,
    onPress,
    color,
}: {
    icon: IconName;
    label: string;
    onPress: () => void;
    color?: string;
}) {
    const { colors, styles } = useStyles();
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={label}
            hitSlop={6}
            style={({ pressed }) => [
                styles.iconButton,
                pressed && { backgroundColor: colors.muted },
            ]}
        >
            <Icon name={icon} color={color ?? colors.mutedForeground} />
        </Pressable>
    );
}

function makeStyles(colors: Colors, scheme: "light" | "dark") {
    return StyleSheet.create({
        screen: { flex: 1, backgroundColor: colors.background },
        grow: { flex: 1 },
        center: { flex: 1, alignItems: "center", justifyContent: "center" },
        pad: { paddingHorizontal: space[5] },
        header: {
            flexDirection: "row",
            alignItems: "center",
            gap: space[2],
            paddingHorizontal: space[5],
            paddingBottom: space[3],
        },
        logo: { width: 28, height: 28 },
        brand: { ...type("h3", "700"), color: colors.foreground, flex: 1 },
        heading: { ...type("h1"), color: colors.foreground },
        title: { ...type("h2"), color: colors.foreground },
        h3: { ...type("h3"), color: colors.foreground },
        body: { ...type("body"), color: colors.mutedForeground },
        bodyStrong: { ...type("body", "600"), color: colors.foreground },
        small: { ...type("bodySm"), color: colors.mutedForeground },
        caption: { ...type("caption"), color: colors.mutedForeground },
        label: { ...type("label"), color: colors.foreground },
        link: { ...type("label"), color: colors.primary },
        quiet: { ...type("label", "500"), color: colors.mutedForeground },
        // `.cl-btn--lg`, at least 44 tall to suit a finger.
        button: {
            minHeight: 44,
            borderRadius: radius.control,
            paddingHorizontal: space[5],
            flexDirection: "row",
            gap: space[2],
            alignItems: "center",
            justifyContent: "center",
        },
        buttonLabel: { ...type("body", "600"), lineHeight: undefined },
        iconButton: {
            width: 40,
            height: 40,
            borderRadius: radius.control,
            alignItems: "center",
            justifyContent: "center",
        },
        // `.cl-card`
        card: {
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: radius.card,
            ...cardShadow(scheme),
        },
        error: {
            ...type("bodySm"),
            color: colors.destructive,
            backgroundColor: colors.destructiveSoft,
            borderRadius: radius.control,
            padding: space[3],
        },
        track: {
            height: 6,
            borderRadius: radius.full,
            backgroundColor: colors.muted,
            overflow: "hidden",
        },
        bar: {
            height: 6,
            borderRadius: radius.full,
            backgroundColor: colors.primary,
        },
        divider: { height: 1, backgroundColor: colors.border },
    });
}
