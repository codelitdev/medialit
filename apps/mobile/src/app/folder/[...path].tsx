import { useLocalSearchParams } from "expo-router";
import { FolderScreen } from "../../FolderScreen";

/** A folder inside All files: `/folder/photos/2026` is `/photos/2026`. */
export default function Folder() {
    const { path } = useLocalSearchParams<{ path: string | string[] }>();
    const names = (Array.isArray(path) ? path : [path]).filter(Boolean);
    return <FolderScreen folder={`/${names.join("/")}`} />;
}
