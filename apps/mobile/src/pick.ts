/** Choosing what to upload, from the camera, the photo library or any
 * file, and turning each into an upload item for a folder. */
import * as DocumentPicker from "expo-document-picker";
import { File as DeviceFile } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { cleanName, mimeTypeOf, pickerName } from "./naming";
import type { UploadItem } from "./uploads";

export interface Picked {
    item: UploadItem;
    /** On web, the chosen file itself: a page can't read it again by URI. */
    file?: Blob;
}

const MEDIA_OPTIONS: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images", "videos"],
    allowsEditing: false,
    videoMaxDuration: 0,
    quality: 1,
    exif: false,
    // Keep the file as the phone saved it (HEIC, HEVC) instead of iOS
    // converting it to a more compatible copy first.
    preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
};

export class PermissionError extends Error {}

/** Takes a photo or records a video. */
export async function takeWithCamera(folder: string): Promise<Picked[]> {
    const camera = await ImagePicker.requestCameraPermissionsAsync();
    if (!camera.granted) {
        throw new PermissionError(
            "Allow camera access in Settings to take photos and videos",
        );
    }
    const result = await ImagePicker.launchCameraAsync(MEDIA_OPTIONS);
    return result.canceled
        ? []
        : result.assets.map((a) => fromMedia(a, folder));
}

/** Chooses photos and videos from the library. */
export async function choosePhotosAndVideos(folder: string): Promise<Picked[]> {
    if (Platform.OS === "ios") {
        // Needed to read the original file when iOS doesn't convert it.
        const library = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!library.granted) {
            throw new PermissionError(
                "Allow access to your photos in Settings to choose them",
            );
        }
    }
    const result = await ImagePicker.launchImageLibraryAsync({
        ...MEDIA_OPTIONS,
        allowsMultipleSelection: true,
        selectionLimit: 0,
        orderedSelection: true,
    });
    return result.canceled
        ? []
        : result.assets.map((a) => fromMedia(a, folder));
}

/** Chooses any files, from the phone or a cloud drive it has. */
export async function chooseFiles(folder: string): Promise<Picked[]> {
    const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        // Read in place: a copy of a large video would double what it takes
        // on the phone. Android's picker gives a content:// URI that stays
        // readable while the app runs.
        copyToCacheDirectory: false,
    });
    if (result.canceled) return [];
    return result.assets.map((asset) =>
        toPicked(
            {
                uri: asset.uri,
                name: asset.name,
                size: asset.size ?? asset.file?.size,
                mimeType: asset.mimeType,
                file: asset.file,
            },
            folder,
        ),
    );
}

function fromMedia(asset: ImagePicker.ImagePickerAsset, folder: string) {
    return toPicked(
        {
            uri: asset.uri,
            name: pickerName(
                asset.fileName ?? asset.file?.name,
                Platform.OS === "android",
            ),
            size: asset.fileSize ?? asset.file?.size,
            mimeType: asset.mimeType,
            file: asset.file,
        },
        folder,
    );
}

function toPicked(
    asset: {
        uri: string;
        name?: string | null;
        size?: number;
        mimeType?: string | null;
        file?: Blob;
    },
    folder: string,
): Picked {
    const now = new Date();
    const name = cleanName(asset.name, asset.mimeType, now);
    return {
        item: {
            id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            folder,
            uri: asset.uri,
            size: asset.size ?? sizeOnDevice(asset.uri),
            mimeType: mimeTypeOf(name, asset.mimeType),
            addedAt: now.getTime(),
            state: "queued",
            bytesUploaded: 0,
        },
        file: asset.file,
    };
}

function sizeOnDevice(uri: string): number {
    if (Platform.OS === "web") return 0;
    try {
        return new DeviceFile(uri).size;
    } catch {
        return 0;
    }
}
