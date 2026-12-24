import { Request, Response } from "express";
import { PRESIGNED_URL_INVALID } from "../config/strings";
import * as preSignedUrlService from "./service";
import { getSignatureFromReq } from "./utils";

/**
 * Authenticates a request by its signature (`?signature=` or the
 * `x-medialit-signature` header). Reads nothing from the body, so it can run
 * before an upload is parsed. The signature's group is put on `req.group`.
 */
export default async function signature(
    req: Request & {
        user?: any;
        appId?: string;
        group?: string;
        /** The signature, and the media it may replace, if any. */
        signatureAuth?: { replacesMediaId?: string };
    },
    res: Response,
    next: (...args: any[]) => void,
) {
    const signature = getSignatureFromReq(req);

    // A malformed signature (e.g. a NUL byte, which PostgreSQL rejects in a
    // text parameter) must not reach the query as an unhandled rejection.
    if (
        typeof signature !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(signature)
    ) {
        return res.status(404).json({ error: PRESIGNED_URL_INVALID });
    }

    let response;
    try {
        response =
            await preSignedUrlService.getUserAndGroupFromPresignedUrl(
                signature,
            );
    } catch (err) {
        return next(err);
    }
    if (response.status === "account_inactive") {
        return res.status(403).json({
            error: "account_inactive",
            error_description: "This account is deactivated",
        });
    }
    if (response.status !== "ok") {
        return res.status(404).json({ error: PRESIGNED_URL_INVALID });
    }

    req.user = response.user;
    req.appId = response.appId;
    if (response.group) {
        req.group = response.group;
    }
    req.signatureAuth = { replacesMediaId: response.replacesMediaId };

    next();
}
