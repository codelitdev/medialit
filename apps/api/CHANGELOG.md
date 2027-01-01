# @medialit/api

## 0.12.1

### Patch Changes

- bbc32ac: Thumbnails, video posters and converted WebP images are written to storage again when the connection drops. Before, one dropped connection could leave an upload without its thumbnail.

## 0.12.0

### Minor Changes

- 2c9d8b8: Opening the URL of an HTML, SVG or other XML file now downloads it instead of showing it as a page. An SVG still works as the `src` of an `<img>`. Files uploaded before this version keep the old behavior until they are replaced.

    The dashboard API now accepts changes only from the dashboard's own origin (`WEB_ORIGIN`), the API's, and those in `AUTH_TRUSTED_ORIGINS`.

    Self-hosting with Docker Compose: take the new `Caddyfile` too. It stops scripts and forms in the files it serves, including older ones. With CloudFront or another proxy, add the header yourself: see [Block scripts in uploaded files](https://medialit.cloud/docs/self-hosting#block-scripts-in-uploaded-files).

### Patch Changes

- def5cac: Read video and audio metadata at seal when the storage bucket is far away

    Sealing allowed 2 seconds to read a file's metadata, which a bucket on another continent could not meet, so `metadata` was null in the seal response. It now allows 6 seconds. Seals with a nearby bucket are not slower.

- 6798d5a: Harden uploads against process-stopping crashes and a Windows sync path escape

    - The upload auth middleware now routes rejected signature/API-key promises and
      async storage-check errors to Express, and rejects a malformed signature
      (e.g. one with a NUL byte) before it reaches the database, so an
      unauthenticated `POST /media/create?signature=%00` can no longer stop the API.
    - The multipart file stream and the tus hashing transform get their own error
      listeners, so a form without its closing boundary or a failed resumable write
      no longer surfaces as an uncaught exception.
    - `@medialit/sync-core` rejects a backslash in a remote file name and verifies a
      resolved path stays under the sync root, closing a Windows arbitrary-file-write
      via a `..\` file name.

- 71a1ceb: Use much less memory when making a video's poster: frames are now shrunk before ffmpeg compares them, not after
- 13655e1: Signing out of the dashboard now ends the session. Before, you stayed signed in when the dashboard and the API were on different subdomains.
- fbc5c6b: Make the Docker images much smaller

    The API image is about 75% smaller, and the web and transcription images about 60%. The images no longer include a package manager or the usual command line tools, only a basic shell. Commands such as `bun apps/api/scripts/jobs.ts` work as before.

## 0.11.0

### Minor Changes

- 5c0d643: The transcription image no longer contains the Whisper model. The captions worker downloads it on its first start, pinned to a commit, into `/var/lib/medialit/models`, so mount a persistent volume there. The image is about 1.5 GB smaller. Set `TRANSCRIBE_MODEL_DIR` to use a model you provide instead.

## 0.11.0

### Minor Changes

- 37dc9a5: API keys can be read-only. When you create a key, choose **Read and write** or **Read only**. A read-only key can list and fetch files and read webhooks and media settings. Uploads, upload signatures, edits, deletes, settings and webhook changes get `403 insufficient_scope`, and so do MCP tools that change anything. Existing keys keep full access.

    The key list shows each key's access. `POST /api/apps/:appId/keys` takes `access`: `read` or `read_write`, the default.

### Patch Changes

- Updated dependencies [37dc9a5]
    - @medialit/models@0.5.0

## 0.12.0

### Minor Changes

- 15b6961: Preview more file types in the dashboard. Plain text, JSON, YAML, logs, config and source code files open in a text viewer with line numbers (JSON is indented), and CSV and TSV files open as a table. Text viewers show the file's contents as text and never run them. Files over 2 MB, and table rows past the first 1,000, aren't shown in the preview.

## 0.11.0

### Minor Changes

- 8cc804f: Files in a folder group, one starting with `/` such as `/photos`, now always keep a unique path: an upload or a move there fails with 409 when another file in the app is at the same path, ignoring case, whether or not it asks for `uniquePath`. Groups that don't start with `/`, such as `avatars` or a domain name, are labels and work as before, so their files may share a name. A migration gives a unique path to the files already in folder groups when no other file shares their path. The web app uploads into the folder you are browsing.

## 0.10.0

### Minor Changes

- 743508f: A changes feed for keeping a copy of an app's files in sync: `POST /media/changes` and `medialit.changes()` return sealed files created, changed and deleted since a cursor, in the order the changes happened, optionally for one folder. A cursor older than 30 days gets `410` (`CursorExpiredError` in the SDK), and the client syncs again from the start. Each file in the feed carries an `updatedAt` that changes whenever a field the feed returns does.
- b273134: Conditional writes. Every file has a `version` that starts at 1 and goes up each time it is replaced, moved, renamed or re-captioned. It is in media responses, lists, the changes feed and `media.updated` webhooks, and `POST /media/get/{mediaId}` sends it as an `ETag`. `PATCH /media/{mediaId}` and `DELETE /media/delete/{mediaId}` take `If-Match: "<version>"` (or `*`), and replacement uploads take `replacesVersion` (a form field or tus metadata, checked at upload and at seal): when the file has changed since, the write fails with `412` and the body carries the current `version`, or `null` when the file is gone. A move or re-caption fails with `409` while a replacement or a conditional delete holds the file. A `409` for a taken unique path now names the file there in `existing` (`mediaId`, `version`, `sha256`). The Node SDK takes `ifVersion` on `update()`, `delete()` and `replace()` and `replacesVersion` on `upload()`, and throws `PreconditionFailedError`; `@medialit/uploader` takes `replacesVersion`; the MCP `update_media`, `delete_media` and `upload_media` tools take `ifVersion` or `replacesVersion` and return a `conflict` with reason `version_mismatch`; the CLI takes `--if-version <n>` on `upload --replace`, `update` and `rm`.
- c0513ec: Uploads can ask for a unique path with `uniquePath`: the file's group is its folder, such as `/photos/2026`, and its file name its name. The folder and name are checked and normalized, and the upload fails with 409 when a sealed file in the app is already at that path, ignoring case. Files with no group count as being at the root `/`. Set it with the `uniquePath` form field or tus metadata, the SDK and uploader `uniquePath` option, the MCP `upload_media` input, or the CLI's `--path` and `--dir`. Uploads without it work as before. Media responses carry `uniquePath`, and `POST /media/get`, `medialit.list()`, `list_media` and `medialit ls --dir` take a `folder` filter that lists a folder and the folders below it. The uploader no longer retries a 409 from the request that creates an upload.
- 96d1cdc: Media responses carry `sha256`, the SHA-256 of the file's bytes. Uploads are hashed as they stream (form-data, tus and MCP), WebP conversion at seal records the WebP's hash, and a background job hashes existing media and any upload that couldn't be hashed inline; `sha256` is `null` until then. `POST /media/get`, `medialit.list()` and the `list_media` MCP tool filter by `sha256`, so a client can check whether a file is already uploaded.
- 96424be: Trash. Deleting a sealed file now moves it to the app's trash instead of removing it. It disappears from lists, counts and `get` at once, frees its unique path, its public URL stops serving (a CDN may keep a cached copy until it expires), and the changes feed reports a `delete`. It still counts toward storage. `POST /media/trash/restore/{mediaId}` brings it back with the same ID, URLs, group and name, with its `version` up by one, and the feed reports an `upsert`; a file whose unique path another file holds now gets `409` with `existing`. `POST /media/trash` lists the trash, `DELETE /media/trash/delete/{mediaId}` permanently deletes one file, and `DELETE /media/trash` empties it. Files are permanently deleted after `MEDIA_TRASH_RETENTION_DAYS` (30 by default) by the hourly `media.trash_purge` job. Uploads that were never sealed, and the files of a deleted app, are still permanently deleted at once. The Node SDK adds `listTrash()`, `restore()`, `deleteFromTrash()` and `emptyTrash()`; the MCP server adds `list_trash`, `restore_media`, `delete_from_trash` and `empty_trash`; the CLI adds `medialit trash`, `trash restore`, `trash rm` and `trash empty --yes`; and the dashboard adds a Trash page.
- b131678: Sealed files can be updated in place, keeping their `mediaId` and URLs. An upload with `replaces` set to a file's `mediaId` (a form field, tus metadata, `medialit.replace()`, the uploader's `replaces` option, the MCP `upload_media` input, or `medialit upload --replace`) gives that file new content when it is sealed: a new thumbnail, size and SHA-256, fresh processing, and its old derivatives removed. The file keeps its path, caption and access, the new file must have the same extension (400 otherwise), and sealing fails with 409 while the file is still processing or another replacement of it is being sealed. `PATCH /media/{mediaId}`, `medialit.update()`, the MCP `update_media` tool and `medialit update` move, rename and re-caption a file, keeping unique paths unique. Upload signatures can replace a file only when created with `replaces` for it. A new opt-in `media.updated` webhook event reports replacements, moves and caption changes. Files are now stored with `Cache-Control: max-age=300` (`MEDIA_CACHE_MAX_AGE`), and with `CLOUDFRONT_DISTRIBUTION_ID` set, a replaced file is invalidated in CloudFront.
- 865289f: A seal can keep an image exactly as uploaded. Seal with `processing: { useWebP: false }` and a JPEG or PNG keeps its bytes, `sha256`, `mimeType` and `size` even when the app converts images to WebP; it still gets a thumbnail. Only the original is stored. `processing: { useWebP: true }` converts one image in an app that has conversion off. The Node SDK's `seal()` and `replace()`, the MCP `seal_media` tool and the CLI's `upload` and `seal` (`--webp <on|off>`) accept it.

### Patch Changes

- a0bc53a: Deleting an app now deletes its files. An `app.purge` background job removes every file of the deleted app from storage, with its thumbnails and other processed versions, and the app's files stop counting toward storage usage as soon as it is deleted. The `jobs purge-deleted-apps` command removes the files of apps deleted before this change.
- 7bf69d7: Logs, errors and browser telemetry report `DEPLOY_ENV` as their environment, falling back to `NODE_ENV`, so QA and production can be told apart in PostHog.
- Updated dependencies [b273134]
- Updated dependencies [c0513ec]
- Updated dependencies [96d1cdc]
- Updated dependencies [b131678]
- Updated dependencies [865289f]
    - @medialit/models@0.4.0

## 0.10.0

### Minor Changes

- 4819104: Captions are made. With `generateCaptions` on, sealed videos and audio files get a `captions` derivative: WebVTT captions (`url`, also `files.vtt`), a plain transcript (`files.text`) and a JSON transcript with timed segments (`files.json`), plus the spoken `language`. They are transcribed by the transcription worker, count the file's length in processing minutes, and fail with `no_audio_stream` for a file with no audio. `MediaLitVideo` shows them as a `<track>` and now forwards a `ref` to its `<video>` element. The dashboard's file details show the captions and link the files, and `medialit get` notes them on stderr. A new alert, `captions_volume`, emails at most once a day when more than `CAPTIONS_DAILY_MINUTES_ALERT` minutes are captioned in 24 hours.
- 6dd28df: A new media setting, `generateCaptions` (off by default), in the REST API, the MCP server, the SDK, `medialit settings set --captions` and a **Captions** card in the dashboard. Settings report `captionsAvailable`, false when no transcription worker is running. Seals can override it per upload (`processing.generateCaptions`, `--captions` on `upload` and `seal`). Captions never hold up a file's processing status: they report through a new opt-in webhook, `media.captions.ready`, sent only to endpoints that list it. Workers gain a `transcribe` job class, served only when `WORKER_CLASSES` lists it (`WORKER_CONCURRENCY_TRANSCRIBE`, default 1).
- b4bb02c: Sealing can override the app's processing settings for one upload: `POST /media/seal/{mediaId}` takes an optional `processing: { videoStreaming }`, and so do MCP's `seal_media`, the SDK's `seal(mediaId, { processing })` and the CLI's `upload` and `seal` (`--video-streaming`). A field left out uses the app's setting, and sealing again ignores it. Use it to process some users' videos and not others, for example to skip HLS for trial accounts.
- 996c15f: A new image, `codelit/medialit-transcribe`, for the transcription worker: the API image plus faster-whisper and the `large-v3-turbo` model (int8, pinned), running the worker for the `transcribe` job class. `docker-compose.yml` runs it behind the `captions` profile (`docker compose --profile captions up -d`). See Self-hosting › Run the transcription worker.

### Patch Changes

- Updated dependencies [4819104]
    - @medialit/models@0.3.0

## 0.8.0

### Minor Changes

- 450be9d: Thumbnail sizes are no longer a setting. Every app gets the standard thumbnails: 16:9 and at most 480 pixels tall for images, 720 pixels tall for videos. `thumbnailWidth` and `thumbnailHeight` are gone from the media settings in the REST API, the MCP server and the SDK's types; the API ignores them if a client still sends them. WebP quality now defaults to 80, so an app that turns WebP on without a quality no longer gets quality 0, and a quality must be from 1 to 100. App settings in the dashboard is now split into tabs (General, API keys, Media and Webhooks). The Media tab has the Image optimization and Video streaming settings.
- 022aaca: Media responses gain `metadata`: duration, size as displayed, rotation, frame rate, codecs, bitrate, sample rate, channels and format, read when the media is sealed (ffprobe for audio and video, the header for images). It is `null` before seal, or when the file can't be read; seal never fails because of it and waits at most 2 seconds for it. When seal runs out of time for a video, for example a phone recording whose index is at the end of the file, the video's poster job reads the metadata and fills it in. Logs no longer include presigned URLs from failed thumbnails or metadata reads.
- 4643c6c: Video processing. Two new media settings, `videoStreaming` (`off`, `hls` or `mp4`) and `hlsRenditions`, are in the REST API, the MCP server, the SDK (`getSettings` and `updateSettings`), the new `medialit settings` command and the dashboard's Media tab. Each app chooses for itself, and every app starts `off`. Storage stats everywhere now include the month's video processing minutes. `MCP_RATE_LIMIT_PER_MINUTE` sets the MCP server's per-client limit (60 by default).

    - **Posters.** Sealed videos get a poster from about 10% in (at most 10 seconds), skipping dark frames, published over the video's `thumb.webp`, so saved thumbnail URLs show it. A sealed video is `processing` until its derivatives settle, then a `media.processing.ready` webhook fires. A failed poster keeps the upload thumbnail and still settles the media `ready`.
    - **MP4** (`videoStreaming: "mp4"`): the `mp4` derivative, H.264 and AAC with the index at the front. Web-ready sources are remuxed in seconds and cost no minutes; others are re-encoded at most at 1080p, never upscaled.
    - **HLS** (`videoStreaming: "hls"`): the `hls` derivative, the renditions in `hlsRenditions` that aren't larger than the video, in 6-second fMP4 segments. `derivatives.hls.url` is the master playlist: a storage URL for public videos, and a signed API URL (`/media/:mediaId/hls/:token/master.m3u8`) for private ones.
    - **Player.** `@medialit/react` gains `MediaLitVideo`, which plays HLS, then the web MP4, then the original. It plays HLS with hls.js (loaded only when needed) wherever the browser has Media Source Extensions, and natively only without them, as on iPhone: desktop Chrome and Edge claim native HLS support but can fail to play it. If HLS fails either way, it switches to the web MP4 or the original. The dashboard's file preview uses it, labels what it plays, and its details show each video's streaming status: HLS or MP4 and whether it is processing, ready or failed, or that streaming is off for the video, with a link to the setting.

    Workers run a new `video` job class, and a `video_queue_lag` alert pages when a video job waits more than 6 hours. Self-hosted installs need a bigger worker and a CORS rule on storage; see the [v0.8.x to v0.9.0 upgrade guide](https://medialit.cloud/docs/upgrade-from-v0-8-x-to-v0-9-0) for the settings and limits.

### Patch Changes

- 407763c: Product events and log lines for the media lifecycle, through `@codelitdev/observability`: uploads, seals, processing results, deletes, webhook deliveries, webhook endpoint changes and media settings changes. Events carry only IDs, kinds, counts, sizes and durations, never file names, URLs or secrets. The dashboard identifies the signed-in user by ID so its events join the API's. The Codelit platform packages move to 0.15.0.

## 0.7.1

### Patch Changes

- ef88146: The sign-in and app-picker pages show the MediaLit logo and favicon again. A stale `public/icon.svg` from 2024 was shadowing the current logo at `/icon.svg`. The app picker also fits phone screens.
- 486a684: The API reference groups the media settings routes under "Media processing", which names what they control (WebP conversion and thumbnail sizes), not "Settings".
- 561593b: Update the Codelit platform packages to 0.14.1 and Better Auth to 1.7.22, which carries Better Auth security fixes. On the sign-in page, "Continue with email" now waits for the security check, and the page fits phone screens. Sessions use hardened cookie settings without renaming the cookie when `AUTH_COOKIE_DOMAIN` is set, so nobody is signed out. A new `TRUST_PROXY` setting lists the proxies to trust for the client address; `ENABLE_TRUST_PROXY` keeps working.
- ad8729d: Update the Codelit platform packages to 0.15.0: dialog header spacing in the dashboard and PostHog ingestion fixes for logs and errors.

## 0.7.0

### Minor Changes

- fe2b21f: Media responses gain `processing` (`pending` until seal, then `processing`, `ready` or `failed`) and `derivatives` (outputs made from the original, by name, each with a status and, once ready, a URL). Uploads record their thumbnail as the `thumbnail` derivative. Deleting media now removes everything under its folder in both buckets. The worker gains `media.publish`, which copies ready derivatives to the public bucket, and a periodic check that settles media whose processing stopped. No existing field changes.
- 24deeff: Webhooks for media processing. Apps can have up to 10 endpoints, managed with `POST /settings/webhooks/create`, `/get`, `/update` (URL, events, enabled, or rotate the secret), `/secret` (reveal the signing secret, which needs write access), `/delete` and `/test`, the matching MCP tools (`list_webhooks`, `create_webhook`, `update_webhook`, `delete_webhook`, `test_webhook`), `medialit webhooks …` in the CLI, the SDK's `listWebhooks`, `createWebhook`, `updateWebhook`, `revealWebhookSecret`, `deleteWebhook` and `testWebhook`, and a dashboard page that also lists recent deliveries. Listing endpoints returns only a `secretHint`; the full secret comes back from create, rotate and the reveal action.

    When a job finishing moves sealed media to `ready` or `failed`, the worker sends `media.processing.ready` or `media.processing.failed`, signed per Standard Webhooks, and retries for about 24 hours with the same `webhook-id`. Webhook URLs are checked when saved and before every delivery: production accepts `https` only, and private, internal and cloud-metadata addresses are refused (set `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` on self-hosted installs whose receivers are on their own network). Deleting an app now also deletes its webhook endpoints and cancels its queued and running jobs. No existing field changes.

    The REST rate limit (120 requests a minute per client by default) can now be set with `API_RATE_LIMIT_PER_MINUTE`. The integration tests wait out a rate limit instead of failing.

- 12f9910: WebP conversion moves from upload to seal. For apps with WebP on, the upload response now reports the original file, its MIME type and its uploaded size; the seal response reports the WebP. Temporary uploads that are never sealed are not converted, and a failed or skipped conversion keeps the original instead of failing the request (`processing.status` is `failed` for a failed conversion, and `processing.error` gives the reason in both cases). Concurrent seals of the same media convert it once; a second seal waits up to `SEAL_WAIT_MS` and then answers 503 with `Retry-After`.

    Conversion is bounded by `WEBP_MAX_INPUT_BYTES`, `WEBP_MAX_PIXELS` (read from the header without decoding), `WEBP_MAX_MEMORY_MB` (`prlimit --as`), `WEBP_TIMEOUT_MS` (kills the whole process group) and `WEBP_CONCURRENCY`/`WEBP_QUEUE_WAIT_MS`. These limits live in `@medialit/images`, which replaces `convertToWebp(path, quality)` with a limited `convertToWebp(input, output, options)` and adds `readImageInfo`, `checkImageFile`, `runLimited` and `Slots`.

    Image and video thumbnails follow the app's `thumbnailWidth` × `thumbnailHeight` (resized and cropped) when the app has set them; apps that never set them keep today's thumbnails (images cropped to 16:9, at most 480 px tall; videos 720 px tall), and 1-pixel-tall images now get a thumbnail too. `@medialit/thumbnail`'s `forImage` and `forVideo` take an optional size as a third argument, and the `generate-thumbnail` script is removed.

### Patch Changes

- Updated dependencies [fe2b21f]
- Updated dependencies [24deeff]
- Updated dependencies [12f9910]
    - @medialit/models@0.2.0
    - @medialit/images@0.1.0
    - @medialit/thumbnail@0.1.0

## 0.6.0

### Minor Changes

- 5ff2d16: Add operations for the job queue: logs and errors from the API and the worker go to PostHog when `POSTHOG_API_KEY` is set, alerts for a missing worker, a slow queue and failing jobs are emailed to `OPERATOR_ALERT_EMAIL`, and a `jobs` command shows, retries and cancels jobs.
- fdcbf61: Background jobs now run in a separate worker process, started from the same image with `bun apps/api/src/worker.ts`. Cleanup of expired and unfinished uploads moves from the API to the worker and runs once per installation. Self-hosted installs must add the worker service before upgrading; see the upgrade guide.

## 0.5.1

### Patch Changes

- 210e4c9: Thumbnail generation now opens only common video and image formats, reads videos only over HTTP(S) and images only from local files, and stops ffmpeg after 60 seconds. Uploads in other formats are still stored, but get no thumbnail.

## 0.5.0

### Minor Changes

- 3f1e412: Uploads now stream straight to the bucket as S3 multipart uploads, for both regular and resumable (tus) uploads, instead of being written to the server's disk first. Resumable uploads can continue on any API instance. A rejected or abandoned upload leaves nothing in the bucket, and every upload is recorded as it starts, so the temp cleanup job also removes what a server crash leaves behind. With WebP on, only the WebP file is kept and its size is what counts toward storage. Resumable uploads must now declare their size up front. Part size and concurrency are set with `UPLOAD_PART_SIZE_BYTES` and `UPLOAD_PART_CONCURRENCY`. Requests no longer time out after five minutes; a connection is closed only after `REQUEST_IDLE_TIMEOUT_MS` with no data. Regular uploads per process are capped by `MAX_CONCURRENT_FORM_UPLOADS`, answering 503 with `Retry-After` over the cap. An upload a crash interrupts is cleaned up after `UPLOAD_STALE_MINUTES` (30) with no activity; resumable uploads stay resumable until they expire.

## 0.4.0

### Minor Changes

- 3c7ed5c: Markdown files open in a native reader in the file preview dialog. The dashboard media list and details now include `preview` (`"markdown"` or `null`), which names the native viewer for a file, and `GET /api/apps/:appId/media/:mediaId/content` returns a previewable file's text (up to 2 MB) for public and private files alike, so storage needs no CORS. On phones the preview dialog fills the screen, markdown opens straight into full-screen reading, and an expand button switches between reading and file details on any screen size. The dashboard is now an installable web app with a manifest, home-screen icons and an offline page.

## 0.0.28

### Patch Changes

- Updated dependencies [4c480c7]
    - @medialit/thumbnail@0.0.28
    - @medialit/images@0.0.26

## 0.0.27

### Patch Changes

- Updated dependencies [0ecea51]
    - @medialit/thumbnail@0.0.27

## 0.0.26

### Patch Changes

- Updated dependencies [bbb81e7]
    - @medialit/thumbnail@0.0.26

## 0.0.25

### Patch Changes

- Updated dependencies [7a07e615]
    - @medialit/thumbnail@0.0.25
    - @medialit/images@0.0.25
