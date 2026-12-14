# @medialit/uploader

## 0.5.0

### Minor Changes

- bc5ebed: Add `urlStorage` and `fingerprint` options, so React Native apps, which have no `localStorage`, can resume an interrupted upload after a restart.

    `onProgress` no longer reports more bytes than the file holds. React Native on Android counted a request resent after a dropped connection twice, so progress could pass 100%.

## 0.4.2

### Patch Changes

- 5836407: An upload no longer waits forever on a connection that hangs without closing. `uploadFile` fails like a lost connection when nothing has moved for 2 minutes (the new `stallTimeoutMs` option; 0 turns it off), and the sync engine gives up on an API request after 2 minutes, so syncing reports "offline" and tries again instead of stalling until the app restarts.

## 0.4.1

### Patch Changes

- 8cc804f: Files in a folder group, one starting with `/` such as `/photos`, now always keep a unique path: an upload or a move there fails with 409 when another file in the app is at the same path, ignoring case, whether or not it asks for `uniquePath`. Groups that don't start with `/`, such as `avatars` or a domain name, are labels and work as before, so their files may share a name. A migration gives a unique path to the files already in folder groups when no other file shares their path. The web app uploads into the folder you are browsing.

## 0.4.0

### Minor Changes

- b273134: Conditional writes. Every file has a `version` that starts at 1 and goes up each time it is replaced, moved, renamed or re-captioned. It is in media responses, lists, the changes feed and `media.updated` webhooks, and `POST /media/get/{mediaId}` sends it as an `ETag`. `PATCH /media/{mediaId}` and `DELETE /media/delete/{mediaId}` take `If-Match: "<version>"` (or `*`), and replacement uploads take `replacesVersion` (a form field or tus metadata, checked at upload and at seal): when the file has changed since, the write fails with `412` and the body carries the current `version`, or `null` when the file is gone. A move or re-caption fails with `409` while a replacement or a conditional delete holds the file. A `409` for a taken unique path now names the file there in `existing` (`mediaId`, `version`, `sha256`). The Node SDK takes `ifVersion` on `update()`, `delete()` and `replace()` and `replacesVersion` on `upload()`, and throws `PreconditionFailedError`; `@medialit/uploader` takes `replacesVersion`; the MCP `update_media`, `delete_media` and `upload_media` tools take `ifVersion` or `replacesVersion` and return a `conflict` with reason `version_mismatch`; the CLI takes `--if-version <n>` on `upload --replace`, `update` and `rm`.
- c0513ec: Uploads can ask for a unique path with `uniquePath`: the file's group is its folder, such as `/photos/2026`, and its file name its name. The folder and name are checked and normalized, and the upload fails with 409 when a sealed file in the app is already at that path, ignoring case. Files with no group count as being at the root `/`. Set it with the `uniquePath` form field or tus metadata, the SDK and uploader `uniquePath` option, the MCP `upload_media` input, or the CLI's `--path` and `--dir`. Uploads without it work as before. Media responses carry `uniquePath`, and `POST /media/get`, `medialit.list()`, `list_media` and `medialit ls --dir` take a `folder` filter that lists a folder and the folders below it. The uploader no longer retries a 409 from the request that creates an upload.
- 96d1cdc: Media responses carry `sha256`, the SHA-256 of the file's bytes. Uploads are hashed as they stream (form-data, tus and MCP), WebP conversion at seal records the WebP's hash, and a background job hashes existing media and any upload that couldn't be hashed inline; `sha256` is `null` until then. `POST /media/get`, `medialit.list()` and the `list_media` MCP tool filter by `sha256`, so a client can check whether a file is already uploaded.
- b131678: Sealed files can be updated in place, keeping their `mediaId` and URLs. An upload with `replaces` set to a file's `mediaId` (a form field, tus metadata, `medialit.replace()`, the uploader's `replaces` option, the MCP `upload_media` input, or `medialit upload --replace`) gives that file new content when it is sealed: a new thumbnail, size and SHA-256, fresh processing, and its old derivatives removed. The file keeps its path, caption and access, the new file must have the same extension (400 otherwise), and sealing fails with 409 while the file is still processing or another replacement of it is being sealed. `PATCH /media/{mediaId}`, `medialit.update()`, the MCP `update_media` tool and `medialit update` move, rename and re-caption a file, keeping unique paths unique. Upload signatures can replace a file only when created with `replaces` for it. A new opt-in `media.updated` webhook event reports replacements, moves and caption changes. Files are now stored with `Cache-Control: max-age=300` (`MEDIA_CACHE_MAX_AGE`), and with `CLOUDFRONT_DISTRIBUTION_ID` set, a replaced file is invalidated in CloudFront.

## 0.3.0

### Minor Changes

- aeefee3: Files now upload in 48 MiB chunks by default instead of one request, so big uploads survive proxy and server timeouts and resume from the last chunk after a dropped connection. Pass `chunkSize` to change it. Uploads also retry when the server answers 408 (request timeout) or 429 (rate limited).

## 0.2.0

### Minor Changes

- c3e3bd3: Add browser uploads. `@medialit/uploader` uploads files from the browser with the resumable tus protocol, `@medialit/react` adds the `MediaLitUploader` component and `useMediaLitUpload` hook, and `medialit` adds `createSignatureHandler` for the signature route they call.

    `medialit`: `upload()` now sends the file with Node's built-in `FormData`. With Node's `fetch`, it previously did not send the file. It also takes `fileName` and `mimeType` options.

    `@medialit/cli` adds the `medialit` command. `medialit login` signs in with the browser and the same app picker as the MCP server, and works with self-hosted servers.

    `medialit`: `list()` now sends paging and filters in the body, where the API reads them. They were previously ignored. The client also takes an OAuth `accessToken` instead of an API key.

    `@medialit/uploader`: uploads a Node.js file stream, and takes a `mimeType` option.
