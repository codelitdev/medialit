import swaggerAutogen from "swagger-autogen";
import joiToSwagger from "joi-to-swagger";
import path from "path";
import fs from "fs";

import {
    uploadMediaSchema,
    getMediaSchema,
    mediaResponseSchema,
    mediaListItemResponseSchema,
    mediaCountResponseSchema,
    mediaSizeResponseSchema,
    mediaChangesSchema,
    mediaFoldersSchema,
    mediaFoldersResponseSchema,
    trashQuerySchema,
    trashResponseSchema,
    updateMediaSchema,
    mediaChangesResponseSchema,
} from "./media/schemas";
import {
    mediaSettingsSchema,
    mediaSettingsResponseSchema,
} from "./media-settings/schemas";
import { signatureResponseSchema } from "./signature/schemas";
import {
    createWebhookSchema,
    updateWebhookSchema,
    webhookEndpointListSchema,
    webhookEndpointSchema,
    webhookIdSchema,
    webhookSecretSchema,
    webhookTestResultSchema,
} from "./webhooks/schemas";

const doc = {
    openapi: "3.0.3",
    info: {
        title: "Medialit API",
        description: "Easy file uploads for serverless apps",
        version: "0.3.0",
        termsOfService: "https://medialit.cloud/p/terms",
        contact: {
            name: "Medialit Support",
            url: "https://medialit.cloud",
        },
        license: {
            name: "AGPL-3.0",
            url: "https://www.gnu.org/licenses/agpl-3.0.en.html",
        },
    },
    servers: [
        {
            url: "{protocol}://{host}",
            description: "API Server",
            variables: {
                protocol: {
                    default: "https",
                    enum: ["https", "http"],
                },
                host: {
                    default: "api.medialit.cloud",
                },
            },
        },
    ],
    tags: [
        {
            name: "Media",
            description: "Upload, list, and manage media resources.",
        },
        {
            name: "Trash",
            description:
                "Deleted files wait in the trash for 30 days, where they can be restored or permanently deleted.",
        },
        {
            name: "Media processing",
            description:
                "How new uploads are processed: WebP conversion and its quality, and thumbnail sizes.",
        },
        {
            name: "Webhooks",
            description:
                "Endpoints that receive signed events when media processing finishes or fails.",
        },
    ],
    components: {
        securitySchemes: {
            apiKeyAuth: {
                type: "apiKey",
                in: "header",
                name: "x-medialit-apikey",
            },
            bearerAuth: {
                type: "http",
                scheme: "bearer",
                bearerFormat: "JWT",
            },
            signatureAuth: {
                type: "apiKey",
                in: "header",
                name: "x-medialit-signature",
            },
        },
        schemas: {}, // Leave empty for autogen, verify later
    },
};

const outputFile = path.join(__dirname, "swagger_output.json");
const routes = [path.join(__dirname, "app.ts")];

swaggerAutogen()(outputFile, routes, doc).then(() => {
    // Post-process to inject Joi schemas directly (avoiding autogen inference)
    const content = JSON.parse(fs.readFileSync(outputFile, "utf8"));

    const operationIdByMethodAndPath: Record<string, string> = {
        "get /health": "getHealth",
        "post /settings/media/create": "updateMediaSettings",
        "post /settings/media/get": "getMediaSettings",
        "post /settings/webhooks/create": "createWebhook",
        "post /settings/webhooks/get": "listWebhooks",
        "post /settings/webhooks/secret": "revealWebhookSecret",
        "post /settings/webhooks/update": "updateWebhook",
        "post /settings/webhooks/delete": "deleteWebhook",
        "post /settings/webhooks/test": "testWebhook",
        "post /media/signature/create": "createUploadSignature",
        "post /media/create": "uploadMedia",
        "post /media/get/count": "getMediaCount",
        "post /media/get/size": "getMediaSize",
        "post /media/get/{mediaId}": "getMediaDetails",
        "post /media/get": "listMedia",
        "post /media/changes": "listMediaChanges",
        "post /media/seal/{mediaId}": "sealMedia",
        "patch /media/{mediaId}": "updateMedia",
        "delete /media/delete/{mediaId}": "deleteMedia",
        "post /media/trash": "listTrash",
        "post /media/trash/restore/{mediaId}": "restoreMedia",
        "delete /media/trash/delete/{mediaId}": "deleteFromTrash",
        "delete /media/trash": "emptyTrash",
    };

    const errorDescriptionByStatus: Record<string, string> = {
        "400": "Bad Request",
        "401": "Unauthorized",
        "404": "Not Found",
        "409": "Conflict",
        "500": "Internal Server Error",
    };

    // Inject components.schemas manually
    content.components.schemas = {
        ...content.components.schemas,
        Media: joiToSwagger(mediaResponseSchema).swagger,
        MediaListItem: joiToSwagger(mediaListItemResponseSchema).swagger,
        MediaSettings: joiToSwagger(mediaSettingsResponseSchema).swagger,
        MediaSettingsPayload: joiToSwagger(mediaSettingsSchema).swagger,
        UploadMediaPayload: joiToSwagger(uploadMediaSchema).swagger,
        GetMediaQuery: joiToSwagger(getMediaSchema).swagger,
        UpdateMediaPayload: joiToSwagger(updateMediaSchema).swagger,
        MediaChangesQuery: joiToSwagger(mediaChangesSchema).swagger,
        MediaFoldersQuery: joiToSwagger(mediaFoldersSchema).swagger,
        MediaFoldersResponse: joiToSwagger(mediaFoldersResponseSchema).swagger,
        TrashQuery: joiToSwagger(trashQuerySchema).swagger,
        TrashResponse: joiToSwagger(trashResponseSchema).swagger,
        MediaChangesResponse: joiToSwagger(mediaChangesResponseSchema).swagger,
        SignatureResponse: joiToSwagger(signatureResponseSchema).swagger,
        MediaCountResponse: joiToSwagger(mediaCountResponseSchema).swagger,
        MediaSizeResponse: joiToSwagger(mediaSizeResponseSchema).swagger,
        WebhookEndpoint: joiToSwagger(webhookEndpointSchema).swagger,
        WebhookEndpointList: joiToSwagger(webhookEndpointListSchema).swagger,
        CreateWebhookPayload: joiToSwagger(createWebhookSchema).swagger,
        UpdateWebhookPayload: joiToSwagger(updateWebhookSchema).swagger,
        WebhookIdPayload: joiToSwagger(webhookIdSchema).swagger,
        WebhookTestResult: joiToSwagger(webhookTestResultSchema).swagger,
        WebhookSecret: joiToSwagger(webhookSecretSchema).swagger,
        ErrorResponse: {
            type: "object",
            properties: {
                error: {
                    type: "string",
                    example: "Unauthorized",
                },
            },
            required: ["error"],
            additionalProperties: false,
        },
        PreconditionFailed: {
            type: "object",
            properties: {
                error: { type: "string" },
                version: {
                    type: "integer",
                    nullable: true,
                    description:
                        "The file's version now; null when it no longer exists",
                    example: 4,
                },
            },
            required: ["error", "version"],
        },
        PathTaken: {
            type: "object",
            properties: {
                error: { type: "string" },
                existing: {
                    type: "object",
                    description:
                        "The sealed file at the path, when it can be found",
                    properties: {
                        mediaId: { type: "string" },
                        version: { type: "integer" },
                        sha256: { type: "string", nullable: true },
                    },
                    required: ["mediaId", "version", "sha256"],
                },
            },
            required: ["error"],
        },
    };

    if (content.paths) {
        delete content.paths["/mcp"];
        delete content.paths["/.well-known/oauth-authorization-server"];
        delete content.paths["/oauth/authorize"];
        delete content.paths["/oauth/authorize/send-otp"];
        delete content.paths["/oauth/authorize/verify-otp"];
        delete content.paths["/oauth/token"];
        delete content.paths["/oauth/revoke"];
        delete content.paths["/oauth/register"];
        delete content.paths["/oauth/userinfo"];
        // The billing webhook router is mounted at /webhooks/billing, but
        // swagger-autogen records its route without the mount prefix.
        delete content.paths["/"];
        delete content.paths["/{provider}"];
        for (const apiPath of Object.keys(content.paths)) {
            if (
                apiPath.startsWith("/api/") ||
                apiPath.startsWith("/oauth/") ||
                apiPath.startsWith("/.well-known") ||
                apiPath.startsWith("/payment/") ||
                apiPath.startsWith("/webhooks/") ||
                apiPath === "/mcp" ||
                apiPath === "/ready" ||
                apiPath === "/openapi.json"
            ) {
                delete content.paths[apiPath];
            }
        }
    }

    Object.entries(content.paths || {}).forEach(([apiPath, pathItem]: any) => {
        Object.entries(pathItem || {}).forEach(([method, operation]: any) => {
            if (!operation || typeof operation !== "object") {
                return;
            }

            const operationId =
                operationIdByMethodAndPath[`${method} ${apiPath}`];
            if (operationId) {
                operation.operationId = operationId;
            }

            if (Array.isArray(operation.parameters)) {
                operation.parameters.forEach((parameter: any) => {
                    if (parameter && typeof parameter === "object") {
                        delete parameter.type;
                    }
                });
            }

            if (apiPath === "/health" && method === "get") {
                operation.security = [];
            }

            if (apiPath === "/media/get" && method === "post") {
                delete operation.parameters;
                operation.requestBody = {
                    required: false,
                    content: {
                        "application/json": {
                            schema: {
                                $ref: "#/components/schemas/GetMediaQuery",
                            },
                        },
                    },
                };
                operation.responses = operation.responses || {};
                operation.responses["200"] = {
                    description: "List retrieved successfully",
                    content: {
                        "application/json": {
                            schema: {
                                type: "array",
                                items: {
                                    $ref: "#/components/schemas/MediaListItem",
                                },
                            },
                        },
                    },
                };
            }

            operation.responses = operation.responses || {};
            // Authenticated routes reject requests that send more than one
            // credential mechanism (ADR 0001 in the Platform repository).
            if (operation.responses["401"] && !operation.responses["400"]) {
                operation.responses["400"] = {
                    description:
                        "More than one credential was sent, for example both a Bearer token and an API key",
                    content: {
                        "application/json": {
                            schema: {
                                $ref: "#/components/schemas/ErrorResponse",
                            },
                            example: {
                                error: "credential_ambiguous",
                                error_description:
                                    "Exactly one credential mechanism is allowed.",
                            },
                        },
                    },
                };
            }
            ["400", "401", "404", "409", "500"].forEach((statusCode) => {
                const existingResponse = operation.responses[statusCode];
                if (!existingResponse || existingResponse.$ref) {
                    return;
                }

                operation.responses[statusCode] = {
                    ...existingResponse,
                    description:
                        existingResponse.description ||
                        errorDescriptionByStatus[statusCode],
                    content: existingResponse.content || {
                        "application/json": {
                            schema: {
                                $ref: "#/components/schemas/ErrorResponse",
                            },
                            example: {
                                error: errorDescriptionByStatus[statusCode],
                            },
                        },
                    },
                };
            });
        });
    });

    if (content.openapi && content.swagger) {
        delete content.swagger;
    }

    fs.writeFileSync(outputFile, JSON.stringify(content, null, 2));
});
