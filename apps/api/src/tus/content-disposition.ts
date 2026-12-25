import type { CreateMultipartUploadCommandInput } from "@aws-sdk/client-s3";
import type { S3Store } from "@tus/s3-store";
import { contentDisposition } from "../services/content-disposition";

type MultipartClient = {
    createMultipartUpload(
        input: CreateMultipartUploadCommandInput,
    ): Promise<unknown>;
};

/** Stores each upload with the Content-Disposition its type needs. The S3
 * store has no option for it. */
export function setContentDisposition(store: S3Store): void {
    const { client } = store as unknown as { client: MultipartClient };
    const create = client.createMultipartUpload.bind(client);
    client.createMultipartUpload = (input) =>
        create({
            ...input,
            ContentDisposition: contentDisposition(input.ContentType),
        });
}
