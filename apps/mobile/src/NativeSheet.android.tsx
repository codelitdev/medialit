/** A Material bottom sheet from `@expo/ui`, holding React Native content. */
import { Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose";
import type { ReactElement } from "react";

export { hasNativeSheet } from "./nativeSheetViews";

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
