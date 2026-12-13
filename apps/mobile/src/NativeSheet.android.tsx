/** A Material bottom sheet from `@expo/ui`, holding React Native content. */
import { Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose";
import type { ReactElement } from "react";
import { UIManager } from "react-native";

/** Whether this build has the native views the sheet is made of (an older
 * Expo Go may not). */
export const hasNativeSheet = [
    "HostView",
    "ModalBottomSheetView",
    "RNHostView",
].every((view) =>
    UIManager.hasViewManagerConfig(`ViewManagerAdapter_ExpoUI_${view}`),
);

export function NativeSheet({
    onClose,
    containerColor,
    contentColor,
    children,
}: {
    onClose: () => void;
    containerColor: string;
    contentColor: string;
    children: ReactElement;
}) {
    return (
        <Host style={{ position: "absolute", width: 0, height: 0 }}>
            <ModalBottomSheet
                onDismissRequest={onClose}
                containerColor={containerColor}
                contentColor={contentColor}
            >
                <RNHostView matchContents={{ vertical: true }}>
                    {children}
                </RNHostView>
            </ModalBottomSheet>
        </Host>
    );
}
