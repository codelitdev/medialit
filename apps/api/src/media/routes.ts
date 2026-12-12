import express from "express";
import apikey from "../apikey/middleware";
import {
    getMedia,
    getMediaDetails,
    uploadMedia,
    deleteMedia,
    sealMedia,
    updateMedia,
    getMediaCount,
    getMediaChanges,
    getMediaFolders,
    getTotalSpaceOccupied,
    listTrash,
    restoreTrashed,
    deleteTrashed,
    emptyTrash,
} from "./handlers";
import {
    authenticateUpload,
    limitConcurrentUploads,
    preflightUploadSize,
} from "./upload-guards";
import { MAX_CONCURRENT_FORM_UPLOADS } from "../config/constants";
import { authenticatedApiLimiter } from "../auth/limiters";
import { DATA_READ_SCOPE, DATA_WRITE_SCOPE } from "../auth/options";
import { requireScope } from "../auth/scopes";

const router = express.Router();

router.post(
    "/create",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Upload Media'
        #swagger.description = 'Upload a new media file. Use OAuth Bearer auth, API key auth from Authorize (`x-medialit-apikey`), or pass `x-medialit-signature` for this endpoint only.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }, { "signatureAuth": [] }]
        #swagger.parameters['x-medialit-signature'] = {
            in: 'header',
            description: 'Upload Signature for secure client-side uploads',
            schema: { type: 'string' },
            required: false
        }
        #swagger.requestBody = {
            required: true,
            content: {
                "multipart/form-data": {
                    schema: {
                        type: "object",
                        properties: {
                            file: { type: "string", format: "binary" },
                            caption: { type: "string" },
                            access: { type: "string", enum: ["public", "private"] },
                            group: { type: "string" },
                            uniquePath: { type: "string", enum: ["true", "false"], description: "true keeps the file at a unique path: group is its folder, such as /photos/2026, and the file name its name. Always on when group starts with /. Fails with 409 when a sealed file in the app is already there, ignoring case." },
                            replaces: { type: "string", description: "The mediaId of a sealed file in the app whose content this upload replaces when it is sealed. The file keeps its mediaId, URLs, path, caption and access, so caption, access, group and uniquePath are ignored. The new file must have the same extension. Sealing returns the replaced file." },
                            replacesVersion: { type: "string", description: "With replaces: replace the file only if it is still at this version, checked now and again at seal. Fails with 412 otherwise." }
                        },
                        required: ["file"]
                    }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'The created Media object',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/Media' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Bad Request' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[404] = {
            description: 'Invalid signature',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/ErrorResponse' },
                    example: { error: 'Invalid signature' }
                }
            }
        }
        #swagger.responses[409] = {
            description: 'The upload keeps a unique path (sent with uniquePath, or its group starts with /), and a sealed file in the app is already at this group and file name (compared ignoring case). existing names that file.',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PathTaken' }
                }
            }
        }
        #swagger.responses[412] = {
            description: 'Sent with replacesVersion, and the file to replace is no longer at that version',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PreconditionFailed' }
                }
            }
        }
        #swagger.responses[503] = { description: 'Too many uploads in progress; retry after the Retry-After header' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    // Authenticate and check the declared size before reading the body, so
    // an unauthenticated or oversized upload is never stored. The handler
    // then streams the file straight to S3.
    authenticateUpload,
    preflightUploadSize,
    limitConcurrentUploads(MAX_CONCURRENT_FORM_UPLOADS),
    uploadMedia,
);

router.post(
    "/get/count",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Get Media Count'
        #swagger.description = 'Get the total number of media files.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.responses[200] = {
            description: 'Count retrieved successfully',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaCountResponse' }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getMediaCount,
);
router.post(
    "/get/size",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Get Total Size'
        #swagger.description = 'Get the total size of all media files in bytes.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.responses[200] = {
            description: 'Size retrieved successfully',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaSizeResponse' }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getTotalSpaceOccupied,
);
router.post(
    "/get/:mediaId",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Get Media Details'
        #swagger.description = 'Retrieve metadata for a specific media item.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.responses[200] = {
            description: 'Media details retrieved successfully. The ETag header is the version, such as "3".',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/Media' }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[404] = { description: 'Media not found' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getMediaDetails,
);
router.post(
    "/get",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'List Media'
        #swagger.description = 'List media files filtered by optional query payload.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/GetMediaQuery' }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'List retrieved successfully',
            content: {
                "application/json": {
                    schema: {
                        type: "array",
                        items: { $ref: '#/components/schemas/MediaListItem' }
                    }
                }
            }
        } 
        #swagger.responses[400] = { description: 'Bad Request' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getMedia,
);
router.post(
    "/folders",
    /*
        #swagger.tags = ['Media']
        #swagger.summary = 'List Folders'
        #swagger.description = 'The folders directly inside a folder, with how many files each holds. Folders come from the media groups: a file in `/photos/2026` puts `2026` inside `/photos`. To browse a folder, list its folders here and its files with POST /media/get and `subfolders: false`.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaFoldersQuery' }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'Folders listed',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaFoldersResponse' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Bad Request' }
        #swagger.responses[401] = { description: 'Unauthorized' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getMediaFolders,
);
router.post(
    "/changes",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'List Media Changes'
        #swagger.description = 'What changed in the app since a cursor, for keeping a copy of its files in sync. Without a cursor, the feed starts with every sealed media. Changes come in the order they happened, and each comes once: an `upsert` carries the media as it is now, and a `delete` the path it left. Store the returned cursor and send it next time; while `hasMore` is true, ask again at once. A move to another path appears as a delete at the old path and an upsert at the new one. Deletes are kept for 30 days: an older cursor gets 410, and the client syncs again without a cursor.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaChangesQuery' }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'Changes after the cursor, oldest first',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/MediaChangesResponse' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Bad Request, or the cursor is not one this endpoint returned' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[410] = {
            description: 'The cursor is older than the retention window. Sync again from the start, without a cursor.',
            content: {
                "application/json": {
                    schema: { type: 'object', properties: { error: { type: 'string', example: 'cursor_expired' }, message: { type: 'string' } } }
                }
            }
        }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    getMediaChanges,
);
router.post(
    "/seal/:mediaId",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Seal Media'
        #swagger.description = 'Seal a temporary upload so it is kept. Public media is published to the public bucket. When the app has WebP on, JPEG and PNG images are converted to WebP first, and the response describes the WebP. Send `processing.useWebP: false` to keep an image exactly as uploaded, with the same bytes, SHA-256 and MIME type; it still gets a thumbnail. Sealing media that is already sealed returns it unchanged, and ignores `processing`. `processing` overrides the processing settings of the app for this upload only: a field left out uses the setting of the app.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: {
                        type: 'object',
                        properties: {
                            processing: {
                                type: 'object',
                                additionalProperties: false,
                                description: 'Processing settings for this upload, instead of the settings of the app',
                                properties: {
                                    videoStreaming: {
                                        type: 'string',
                                        enum: ['off', 'hls', 'mp4'],
                                        description: 'How this video is prepared for playback'
                                    },
                                    generateCaptions: {
                                        type: 'boolean',
                                        description: 'Make captions for this video or audio file'
                                    },
                                    useWebP: {
                                        type: 'boolean',
                                        description: 'Convert this JPEG or PNG image to WebP. false keeps the file exactly as uploaded'
                                    }
                                }
                            }
                        }
                    },
                    example: { processing: { videoStreaming: 'off' } }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'The created Media object',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/Media' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Invalid processing settings (the media stays temporary), or more than one credential was sent, for example both a Bearer token and an API key' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[403] = {
            description: 'Not enough storage',
            content: {
                "application/json": {
                    schema: { type: 'object', properties: { error: { type: 'string' } } }
                }
            }
        }
        #swagger.responses[404] = { description: 'Media not found' }
        #swagger.responses[409] = { description: 'The media was uploaded with uniquePath, and another sealed file in the app is already at its group and file name (compared ignoring case), named in existing; or it replaces a file that is still processing or that another replacement is being sealed for. The media stays temporary.' }
        #swagger.responses[412] = {
            description: 'The media was uploaded with replacesVersion, and the file it replaces is no longer at that version. The media stays temporary.',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PreconditionFailed' }
                }
            }
        }
        #swagger.responses[500] = { description: 'Internal Server Error' }
        #swagger.responses[503] = {
            description: 'Another request is sealing this media and did not finish in time. Retry after the number of seconds in Retry-After; the retry returns the sealed media.',
            headers: {
                'Retry-After': {
                    description: 'Seconds to wait before retrying',
                    schema: { type: 'integer', example: 1 }
                }
            },
            content: {
                "application/json": {
                    schema: { type: 'object', properties: { error: { type: 'string' } } }
                }
            }
        }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    sealMedia,
);
router.patch(
    "/:mediaId",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Update Media'
        #swagger.description = 'Change the path (group and name) or caption of a sealed file. Its mediaId, URLs, content and access stay. A file uploaded with uniquePath keeps a unique path. To replace its content, upload a file with replaces set to its mediaId. A change goes up the version by one.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['if-match'] = {
            in: 'header',
            description: 'Only change it if the file is still at this version: its version field, or the ETag of Get Media Details, as in \"3\". An asterisk only checks that the file exists.',
            schema: { type: 'string' },
            required: false
        }
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.requestBody = {
            required: true,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/UpdateMediaPayload' },
                    example: { group: '/photos/2027', name: 'beach.jpg' }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'The updated Media object',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/Media' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Invalid fields, an invalid path, or a name with another extension' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[404] = { description: 'Media not found' }
        #swagger.responses[409] = { description: 'The file has a unique path, and another sealed file in the app is already at the new path (compared ignoring case); or a replacement or a conditional delete of the file is in progress' }
        #swagger.responses[412] = {
            description: 'Sent with If-Match, and the file is no longer at that version, or is gone',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PreconditionFailed' }
                }
            }
        }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    updateMedia,
);
router.delete(
    "/delete/:mediaId",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Delete Media'
        #swagger.description = 'Move a sealed file to the trash. It disappears from lists, counts and Get Media Details at once, its path is free, and the changes feed reports a delete. Its public URL stops serving at once, though a CDN can keep serving a cached copy until it expires. It still counts toward storage until it is permanently deleted: restore it or delete it from the trash, or it is permanently deleted after 30 days. An upload that was never sealed is permanently deleted at once.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['if-match'] = {
            in: 'header',
            description: 'Only delete it if the file is still at this version: its version field, or the ETag of Get Media Details, as in \"3\". An asterisk only checks that the file exists.',
            schema: { type: 'string' },
            required: false
        }
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.responses[200] = {
            description: 'Media deleted successfully',
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            message: { type: "string", example: "success" }
                        }
                    }
                }
            }
        }
        #swagger.responses[400] = { description: 'An If-Match that is not a version or an asterisk, or more than one credential was sent, for example both a Bearer token and an API key' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[409] = { description: 'A replacement of the file is being sealed' }
        #swagger.responses[412] = {
            description: 'Sent with If-Match, and the file is no longer at that version, or is gone',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PreconditionFailed' }
                }
            }
        }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    deleteMedia,
);

router.post(
    "/trash",
    /* 
        #swagger.tags = ['Trash']
        #swagger.summary = 'List Trash'
        #swagger.description = 'The files in the app\'s trash, most recently deleted first, with how many there are and how many bytes they take. Each is permanently deleted at deleteAt.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/TrashQuery' }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'A page of the trash',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/TrashResponse' }
                }
            }
        }
        #swagger.responses[400] = { description: 'Bad Request' }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_READ_SCOPE),
    listTrash,
);
router.post(
    "/trash/restore/:mediaId",
    /* 
        #swagger.tags = ['Trash']
        #swagger.summary = 'Restore Media'
        #swagger.description = 'Bring a file back from the trash with the same mediaId, URLs, group and name. Its version goes up by one, and the changes feed reports it as an upsert.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.responses[200] = {
            description: 'The restored file. The ETag header is its version.',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/Media' }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[404] = { description: 'The trash has no such file' }
        #swagger.responses[409] = {
            description: 'The file asked for a unique path, and another file is there now; existing names it. Or another change to the file is in progress.',
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/PathTaken' }
                }
            }
        }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    restoreTrashed,
);
router.delete(
    "/trash/delete/:mediaId",
    /* 
        #swagger.tags = ['Trash']
        #swagger.summary = 'Delete From Trash'
        #swagger.description = 'Permanently delete a file in the trash. This frees its storage and cannot be undone.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.parameters['mediaId'] = {
            in: 'path',
            description: 'ID of the media file',
            required: true,
            schema: { type: 'string' }
        }
        #swagger.responses[200] = {
            description: 'Permanently deleted',
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            message: { type: "string", example: "success" }
                        }
                    }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[404] = { description: 'The trash has no such file' }
        #swagger.responses[409] = { description: 'Another change to the file is in progress' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    deleteTrashed,
);
router.delete(
    "/trash",
    /* 
        #swagger.tags = ['Trash']
        #swagger.summary = 'Empty Trash'
        #swagger.description = 'Permanently delete every file in the app\'s trash. This frees their storage and cannot be undone.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.responses[200] = {
            description: 'How many files were deleted, and how many could not be',
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            deleted: { type: "integer", example: 12 },
                            failed: { type: "integer", example: 0 }
                        }
                    }
                }
            }
        }
        #swagger.responses[401] = { description: 'Unauthorized' }
        #swagger.responses[500] = { description: 'Internal Server Error' }
    */
    authenticatedApiLimiter,
    apikey,
    requireScope(DATA_WRITE_SCOPE),
    emptyTrash,
);

export default router;
