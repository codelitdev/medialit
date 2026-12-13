/** The Material bottom sheet exists only on Android (NativeSheet.android.tsx). */
import type { ReactElement } from "react";

export { hasNativeSheet } from "./nativeSheetViews";

export function NativeSheet(_props: {
    onClose: () => void;
    containerColor: string;
    contentColor: string;
    children: ReactElement;
}): ReactElement | null {
    return null;
}
