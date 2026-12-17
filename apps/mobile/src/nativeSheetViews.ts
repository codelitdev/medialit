/** Whether this build has the native views the Material bottom sheet is made
 * of: only Android builds with `@expo/ui` (an older Expo Go may lack them).
 * Shared by NativeSheet.tsx and NativeSheet.android.tsx. */
import { Platform, UIManager } from "react-native";

export const hasNativeSheet =
    Platform.OS === "android" &&
    ["HostView", "ModalBottomSheetView", "RNHostView"].every((view) =>
        UIManager.hasViewManagerConfig(`ViewManagerAdapter_ExpoUI_${view}`),
    );
