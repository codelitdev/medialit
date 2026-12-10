---
"@medialit/api": minor
"@medialit/models": minor
"medialit": minor
"@medialit/uploader": minor
"@medialit/cli": minor
---

Uploads can ask for a unique path with `uniquePath`: the file's group is its folder, such as `/photos/2026`, and its file name its name. The folder and name are checked and normalized, and the upload fails with 409 when a sealed file in the app is already at that path, ignoring case. Files with no group count as being at the root `/`. Set it with the `uniquePath` form field or tus metadata, the SDK and uploader `uniquePath` option, the MCP `upload_media` input, or the CLI's `--path` and `--dir`. Uploads without it work as before. Media responses carry `uniquePath`, and `POST /media/get`, `medialit.list()`, `list_media` and `medialit ls --dir` take a `folder` filter that lists a folder and the folders below it. The uploader no longer retries a 409 from the request that creates an upload.
