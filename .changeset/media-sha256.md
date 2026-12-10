---
"@medialit/api": minor
"@medialit/models": minor
"medialit": minor
"@medialit/uploader": minor
---

Media responses carry `sha256`, the SHA-256 of the file's bytes. Uploads are hashed as they stream (form-data, tus and MCP), WebP conversion at seal records the WebP's hash, and a background job hashes existing media and any upload that couldn't be hashed inline; `sha256` is `null` until then. `POST /media/get`, `medialit.list()` and the `list_media` MCP tool filter by `sha256`, so a client can check whether a file is already uploaded.
