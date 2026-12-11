import express from "express";
import apikey from "../apikey/middleware";
import { getSignature } from "./handlers";
import { authenticatedApiLimiter } from "../auth/limiters";
import { DATA_WRITE_SCOPE } from "../auth/options";
import { requireScope } from "../auth/scopes";

const router = express.Router();
router.post(
    "/create",
    /* 
        #swagger.tags = ['Media']
        #swagger.summary = 'Create Upload Signature'
        #swagger.description = 'Generate a signature for secure client-side uploads.'
        #swagger.security = [{ "bearerAuth": [] }, { "apiKeyAuth": [] }]
        #swagger.requestBody = {
            required: false,
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            group: { type: "string", description: "The group of files uploaded with the signature. It wins over the group the upload sends." },
                            replaces: { type: "string", description: "The mediaId of a file the signature may replace. The upload must send replaces with this ID. A signature without it cannot replace files." }
                        }
                    }
                }
            }
        }
        #swagger.responses[200] = {
            description: 'Signature generated successfully',
            content: {
                "application/json": {
                    schema: {
                        $ref: "#/components/schemas/SignatureResponse"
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
    requireScope(DATA_WRITE_SCOPE),
    getSignature,
);

export default router;
