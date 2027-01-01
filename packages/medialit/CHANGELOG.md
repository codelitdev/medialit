# medialit

## 0.10.1

### Patch Changes

- bbc32ac: `require("medialit")` works in CommonJS projects. It failed with `MODULE_NOT_FOUND`.

## 0.10.0

### Minor Changes

- d0a77bb: `MediaLitRequestError` carries `retryAfterSeconds`, read from the response's `Retry-After` header (seconds or an HTTP date), or `null` when there is none. MediaLit sends it with `429` when an API key is rate limited and with some `503`s, so a caller can wait as long as the server asks before retrying.

## 0.9.0

### Minor Changes

- 1a64d1d: The Node SDK throws a `MediaLitRequestError` when the API answers with an error, with the response's HTTP `status`, so a caller can tell a missing file (`404`) from a server failure without matching messages. Every method now throws it, `PreconditionFailedError` and `CursorExpiredError` extend it, and a failed response whose body isn't JSON no longer throws a `SyntaxError`. A failure's message is the API's `error`, or its `message` when there is no `error`.

## 0.8.0

### Minor Changes

- e1b192b: Browse files by folder. `client.folders(folder)` lists the folders directly inside a folder, with how many files each holds and their size, and `client.list(page, limit, { folder, subfolders: false })` lists only the files directly in it. In the CLI, `medialit folders [folder]` shows both. Folders come from the files' groups: a file in `/photos/2026` puts `2026` inside `/photos`.

### Patch Changes

- 8cc804f: Files in a folder group, one starting with `/` such as `/photos`, now always keep a unique path: an upload or a move there fails with 409 when another file in the app is at the same path, ignoring case, whether or not it asks for `uniquePath`. Groups that don't start with `/`, such as `avatars` or a domain name, are labels and work as before, so their files may share a name. A migration gives a unique path to the files already in folder groups when no other file shares their path. The web app uploads into the folder you are browsing.

## 0.7.0

### Minor Changes

- 743508f: A changes feed for keeping a copy of an app's files in sync: `POST /media/changes` and `medialit.changes()` return sealed files created, changed and deleted since a cursor, in the order the changes happened, optionally for one folder. A cursor older than 30 days gets `410` (`CursorExpiredError` in the SDK), and the client syncs again from the start. Each file in the feed carries an `updatedAt` that changes whenever a field the feed returns does.
- b273134: Conditional writes. Every file has a `version` that starts at 1 and goes up each time it is replaced, moved, renamed or re-captioned. It is in media responses, lists, the changes feed and `media.updated` webhooks, and `POST /media/get/{mediaId}` sends it as an `ETag`. `PATCH /media/{mediaId}` and `DELETE /media/delete/{mediaId}` take `If-Match: "<version>"` (or `*`), and replacement uploads take `replacesVersion` (a form field or tus metadata, checked at upload and at seal): when the file has changed since, the write fails with `412` and the body carries the current `version`, or `null` when the file is gone. A move or re-caption fails with `409` while a replacement or a conditional delete holds the file. A `409` for a taken unique path now names the file there in `existing` (`mediaId`, `version`, `sha256`). The Node SDK takes `ifVersion` on `update()`, `delete()` and `replace()` and `replacesVersion` on `upload()`, and throws `PreconditionFailedError`; `@medialit/uploader` takes `replacesVersion`; the MCP `update_media`, `delete_media` and `upload_media` tools take `ifVersion` or `replacesVersion` and return a `conflict` with reason `version_mismatch`; the CLI takes `--if-version <n>` on `upload --replace`, `update` and `rm`.
- c0513ec: Uploads can ask for a unique path with `uniquePath`: the file's group is its folder, such as `/photos/2026`, and its file name its name. The folder and name are checked and normalized, and the upload fails with 409 when a sealed file in the app is already at that path, ignoring case. Files with no group count as being at the root `/`. Set it with the `uniquePath` form field or tus metadata, the SDK and uploader `uniquePath` option, the MCP `upload_media` input, or the CLI's `--path` and `--dir`. Uploads without it work as before. Media responses carry `uniquePath`, and `POST /media/get`, `medialit.list()`, `list_media` and `medialit ls --dir` take a `folder` filter that lists a folder and the folders below it. The uploader no longer retries a 409 from the request that creates an upload.
- 96d1cdc: Media responses carry `sha256`, the SHA-256 of the file's bytes. Uploads are hashed as they stream (form-data, tus and MCP), WebP conversion at seal records the WebP's hash, and a background job hashes existing media and any upload that couldn't be hashed inline; `sha256` is `null` until then. `POST /media/get`, `medialit.list()` and the `list_media` MCP tool filter by `sha256`, so a client can check whether a file is already uploaded.
- 96424be: Trash. Deleting a sealed file now moves it to the app's trash instead of removing it. It disappears from lists, counts and `get` at once, frees its unique path, its public URL stops serving (a CDN may keep a cached copy until it expires), and the changes feed reports a `delete`. It still counts toward storage. `POST /media/trash/restore/{mediaId}` brings it back with the same ID, URLs, group and name, with its `version` up by one, and the feed reports an `upsert`; a file whose unique path another file holds now gets `409` with `existing`. `POST /media/trash` lists the trash, `DELETE /media/trash/delete/{mediaId}` permanently deletes one file, and `DELETE /media/trash` empties it. Files are permanently deleted after `MEDIA_TRASH_RETENTION_DAYS` (30 by default) by the hourly `media.trash_purge` job. Uploads that were never sealed, and the files of a deleted app, are still permanently deleted at once. The Node SDK adds `listTrash()`, `restore()`, `deleteFromTrash()` and `emptyTrash()`; the MCP server adds `list_trash`, `restore_media`, `delete_from_trash` and `empty_trash`; the CLI adds `medialit trash`, `trash restore`, `trash rm` and `trash empty --yes`; and the dashboard adds a Trash page.
- b131678: Sealed files can be updated in place, keeping their `mediaId` and URLs. An upload with `replaces` set to a file's `mediaId` (a form field, tus metadata, `medialit.replace()`, the uploader's `replaces` option, the MCP `upload_media` input, or `medialit upload --replace`) gives that file new content when it is sealed: a new thumbnail, size and SHA-256, fresh processing, and its old derivatives removed. The file keeps its path, caption and access, the new file must have the same extension (400 otherwise), and sealing fails with 409 while the file is still processing or another replacement of it is being sealed. `PATCH /media/{mediaId}`, `medialit.update()`, the MCP `update_media` tool and `medialit update` move, rename and re-caption a file, keeping unique paths unique. Upload signatures can replace a file only when created with `replaces` for it. A new opt-in `media.updated` webhook event reports replacements, moves and caption changes. Files are now stored with `Cache-Control: max-age=300` (`MEDIA_CACHE_MAX_AGE`), and with `CLOUDFRONT_DISTRIBUTION_ID` set, a replaced file is invalidated in CloudFront.
- 865289f: A seal can keep an image exactly as uploaded. Seal with `processing: { useWebP: false }` and a JPEG or PNG keeps its bytes, `sha256`, `mimeType` and `size` even when the app converts images to WebP; it still gets a thumbnail. Only the original is stored. `processing: { useWebP: true }` converts one image in an app that has conversion off. The Node SDK's `seal()` and `replace()`, the MCP `seal_media` tool and the CLI's `upload` and `seal` (`--webp <on|off>`) accept it.

## 0.6.0

### Minor Changes

- 4819104: Captions are made. With `generateCaptions` on, sealed videos and audio files get a `captions` derivative: WebVTT captions (`url`, also `files.vtt`), a plain transcript (`files.text`) and a JSON transcript with timed segments (`files.json`), plus the spoken `language`. They are transcribed by the transcription worker, count the file's length in processing minutes, and fail with `no_audio_stream` for a file with no audio. `MediaLitVideo` shows them as a `<track>` and now forwards a `ref` to its `<video>` element. The dashboard's file details show the captions and link the files, and `medialit get` notes them on stderr. A new alert, `captions_volume`, emails at most once a day when more than `CAPTIONS_DAILY_MINUTES_ALERT` minutes are captioned in 24 hours.
- 6dd28df: A new media setting, `generateCaptions` (off by default), in the REST API, the MCP server, the SDK, `medialit settings set --captions` and a **Captions** card in the dashboard. Settings report `captionsAvailable`, false when no transcription worker is running. Seals can override it per upload (`processing.generateCaptions`, `--captions` on `upload` and `seal`). Captions never hold up a file's processing status: they report through a new opt-in webhook, `media.captions.ready`, sent only to endpoints that list it. Workers gain a `transcribe` job class, served only when `WORKER_CLASSES` lists it (`WORKER_CONCURRENCY_TRANSCRIBE`, default 1).
- b4bb02c: Sealing can override the app's processing settings for one upload: `POST /media/seal/{mediaId}` takes an optional `processing: { videoStreaming }`, and so do MCP's `seal_media`, the SDK's `seal(mediaId, { processing })` and the CLI's `upload` and `seal` (`--video-streaming`). A field left out uses the app's setting, and sealing again ignores it. Use it to process some users' videos and not others, for example to skip HLS for trial accounts.

## 0.5.0

### Minor Changes

- 450be9d: Thumbnail sizes are no longer a setting. Every app gets the standard thumbnails: 16:9 and at most 480 pixels tall for images, 720 pixels tall for videos. `thumbnailWidth` and `thumbnailHeight` are gone from the media settings in the REST API, the MCP server and the SDK's types; the API ignores them if a client still sends them. WebP quality now defaults to 80, so an app that turns WebP on without a quality no longer gets quality 0, and a quality must be from 1 to 100. App settings in the dashboard is now split into tabs (General, API keys, Media and Webhooks). The Media tab has the Image optimization and Video streaming settings.
- 022aaca: Media responses gain `metadata`: duration, size as displayed, rotation, frame rate, codecs, bitrate, sample rate, channels and format, read when the media is sealed (ffprobe for audio and video, the header for images). It is `null` before seal, or when the file can't be read; seal never fails because of it and waits at most 2 seconds for it. When seal runs out of time for a video, for example a phone recording whose index is at the end of the file, the video's poster job reads the metadata and fills it in. Logs no longer include presigned URLs from failed thumbnails or metadata reads.
- 4643c6c: Video processing. Two new media settings, `videoStreaming` (`off`, `hls` or `mp4`) and `hlsRenditions`, are in the REST API, the MCP server, the SDK (`getSettings` and `updateSettings`), the new `medialit settings` command and the dashboard's Media tab. Each app chooses for itself, and every app starts `off`. Storage stats everywhere now include the month's video processing minutes. `MCP_RATE_LIMIT_PER_MINUTE` sets the MCP server's per-client limit (60 by default).

    - **Posters.** Sealed videos get a poster from about 10% in (at most 10 seconds), skipping dark frames, published over the video's `thumb.webp`, so saved thumbnail URLs show it. A sealed video is `processing` until its derivatives settle, then a `media.processing.ready` webhook fires. A failed poster keeps the upload thumbnail and still settles the media `ready`.
    - **MP4** (`videoStreaming: "mp4"`): the `mp4` derivative, H.264 and AAC with the index at the front. Web-ready sources are remuxed in seconds and cost no minutes; others are re-encoded at most at 1080p, never upscaled.
    - **HLS** (`videoStreaming: "hls"`): the `hls` derivative, the renditions in `hlsRenditions` that aren't larger than the video, in 6-second fMP4 segments. `derivatives.hls.url` is the master playlist: a storage URL for public videos, and a signed API URL (`/media/:mediaId/hls/:token/master.m3u8`) for private ones.
    - **Player.** `@medialit/react` gains `MediaLitVideo`, which plays HLS, then the web MP4, then the original. It plays HLS with hls.js (loaded only when needed) wherever the browser has Media Source Extensions, and natively only without them, as on iPhone: desktop Chrome and Edge claim native HLS support but can fail to play it. If HLS fails either way, it switches to the web MP4 or the original. The dashboard's file preview uses it, labels what it plays, and its details show each video's streaming status: HLS or MP4 and whether it is processing, ready or failed, or that streaming is off for the video, with a link to the setting.

    Workers run a new `video` job class, and a `video_queue_lag` alert pages when a video job waits more than 6 hours. Self-hosted installs need a bigger worker and a CORS rule on storage; see the [v0.8.x to v0.9.0 upgrade guide](https://medialit.cloud/docs/upgrade-from-v0-8-x-to-v0-9-0) for the settings and limits.

## 0.4.0

### Minor Changes

- fe2b21f: Media responses gain `processing` (`pending` until seal, then `processing`, `ready` or `failed`) and `derivatives` (outputs made from the original, by name, each with a status and, once ready, a URL). Uploads record their thumbnail as the `thumbnail` derivative. Deleting media now removes everything under its folder in both buckets. The worker gains `media.publish`, which copies ready derivatives to the public bucket, and a periodic check that settles media whose processing stopped. No existing field changes.
- 24deeff: Webhooks for media processing. Apps can have up to 10 endpoints, managed with `POST /settings/webhooks/create`, `/get`, `/update` (URL, events, enabled, or rotate the secret), `/secret` (reveal the signing secret, which needs write access), `/delete` and `/test`, the matching MCP tools (`list_webhooks`, `create_webhook`, `update_webhook`, `delete_webhook`, `test_webhook`), `medialit webhooks …` in the CLI, the SDK's `listWebhooks`, `createWebhook`, `updateWebhook`, `revealWebhookSecret`, `deleteWebhook` and `testWebhook`, and a dashboard page that also lists recent deliveries. Listing endpoints returns only a `secretHint`; the full secret comes back from create, rotate and the reveal action.

    When a job finishing moves sealed media to `ready` or `failed`, the worker sends `media.processing.ready` or `media.processing.failed`, signed per Standard Webhooks, and retries for about 24 hours with the same `webhook-id`. Webhook URLs are checked when saved and before every delivery: production accepts `https` only, and private, internal and cloud-metadata addresses are refused (set `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` on self-hosted installs whose receivers are on their own network). Deleting an app now also deletes its webhook endpoints and cancels its queued and running jobs. No existing field changes.

    The REST rate limit (120 requests a minute per client by default) can now be set with `API_RATE_LIMIT_PER_MINUTE`. The integration tests wait out a rate limit instead of failing.

## 0.3.1

### Patch Changes

- 55a39d8: The `Media` type no longer has an `apikey` field. The API never returned it, and keys are now stored only as hashes.

## 0.3.0

### Minor Changes

- c3e3bd3: Add browser uploads. `@medialit/uploader` uploads files from the browser with the resumable tus protocol, `@medialit/react` adds the `MediaLitUploader` component and `useMediaLitUpload` hook, and `medialit` adds `createSignatureHandler` for the signature route they call.

    `medialit`: `upload()` now sends the file with Node's built-in `FormData`. With Node's `fetch`, it previously did not send the file. It also takes `fileName` and `mimeType` options.

    `@medialit/cli` adds the `medialit` command. `medialit login` signs in with the browser and the same app picker as the MCP server, and works with self-hosted servers.

    `medialit`: `list()` now sends paging and filters in the body, where the API reads them. They were previously ignored. The client also takes an OAuth `accessToken` instead of an API key.

    `@medialit/uploader`: uploads a Node.js file stream, and takes a `mimeType` option.

### Patch Changes

- c1b050b: `get()`, `seal()` and `delete()` now reject media IDs that aren't nanoids. Previously an ID such as `../signature/create` from a user changed which API endpoint the request reached, using your API key.

## 0.2.0

### Minor Changes

- 2e18d2b: Uploads are temporary by default

## 0.1.0

### Minor Changes

- c7d0050: API key and signature are passed via header instead of request body

## 0.0.1

### Patch Changes

- 2190697: First version of MediaLit nodejs sdk
