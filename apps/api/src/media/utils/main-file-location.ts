import path from "path";
import { Constants } from "@medialit/models";
import { cloudBucket, cloudPublicBucket } from "../../config/constants";
import generateKey from "./generate-key";

/* Where a media item's main file lives: temp and private files in the
   private bucket, sealed public files in the public one. */
export default function mainFileLocation(media: {
    mediaId: string;
    fileName: string;
    accessControl: string;
    temp?: boolean;
}): { Bucket: string; Key: string } {
    const isPrivate =
        media.temp || media.accessControl === Constants.AccessControl.PRIVATE;
    const fileExtension = path.extname(media.fileName).replace(".", "");
    return {
        Bucket: isPrivate ? cloudBucket : cloudPublicBucket,
        Key: generateKey({
            mediaId: media.mediaId,
            path: isPrivate
                ? Constants.PathKey.PRIVATE
                : Constants.PathKey.PUBLIC,
            filename: `main.${fileExtension}`,
        }),
    };
}
