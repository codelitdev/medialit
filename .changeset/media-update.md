---
"@medialit/api": minor
"@medialit/models": minor
"@medialit/web": minor
"medialit": minor
"@medialit/uploader": minor
"@medialit/cli": minor
---

Sealed files can be updated in place, keeping their `mediaId` and URLs. An upload with `replaces` set to a file's `mediaId` (a form field, tus metadata, `medialit.replace()`, the uploader's `replaces` option, the MCP `upload_media` input, or `medialit upload --replace`) gives that file new content when it is sealed: a new thumbnail, size and SHA-256, fresh processing, and its old derivatives removed. The file keeps its path, caption and access, the new file must have the same extension (400 otherwise), and sealing fails with 409 while the file is still processing or another replacement of it is being sealed. `PATCH /media/{mediaId}`, `medialit.update()`, the MCP `update_media` tool and `medialit update` move, rename and re-caption a file, keeping unique paths unique. Upload signatures can replace a file only when created with `replaces` for it. A new opt-in `media.updated` webhook event reports replacements, moves and caption changes. Files are now stored with `Cache-Control: max-age=300` (`MEDIA_CACHE_MAX_AGE`), and with `CLOUDFRONT_DISTRIBUTION_ID` set, a replaced file is invalidated in CloudFront.
