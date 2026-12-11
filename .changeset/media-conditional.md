---
"@medialit/api": minor
"@medialit/models": minor
"medialit": minor
"@medialit/uploader": minor
"@medialit/cli": minor
---

Conditional writes. Every file has a `version` that starts at 1 and goes up each time it is replaced, moved, renamed or re-captioned. It is in media responses, lists, the changes feed and `media.updated` webhooks, and `POST /media/get/{mediaId}` sends it as an `ETag`. `PATCH /media/{mediaId}` and `DELETE /media/delete/{mediaId}` take `If-Match: "<version>"` (or `*`), and replacement uploads take `replacesVersion` (a form field or tus metadata, checked at upload and at seal): when the file has changed since, the write fails with `412` and the body carries the current `version`, or `null` when the file is gone. A move or re-caption fails with `409` while a replacement or a conditional delete holds the file. A `409` for a taken unique path now names the file there in `existing` (`mediaId`, `version`, `sha256`). The Node SDK takes `ifVersion` on `update()`, `delete()` and `replace()` and `replacesVersion` on `upload()`, and throws `PreconditionFailedError`; `@medialit/uploader` takes `replacesVersion`; the MCP `update_media`, `delete_media` and `upload_media` tools take `ifVersion` or `replacesVersion` and return a `conflict` with reason `version_mismatch`; the CLI takes `--if-version <n>` on `upload --replace`, `update` and `rm`.
