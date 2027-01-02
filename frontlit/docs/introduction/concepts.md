---
title: "How MediaLit works"
description: "Apps, temporary uploads, access, groups and upload signatures."
slug: concepts
nav_order: 40
---

## Apps and API keys

An app is a separate space for files, like a bucket. Each app has its own files, image settings and [API keys](/docs/api-keys). Create one app per project or environment, for example `blog-production` and `blog-staging`.

A request made with one of an app's API keys only sees that app's files. When an agent connects to the [MCP server](/docs/mcp-server) or you log in with the [CLI](/docs/cli), you choose an app in the browser, and everything it does happens in that app. If you have only one app, it is chosen for you.

## Temporary uploads and sealing

Every upload to the API starts out **temporary**. A temporary file:

- has a working URL, so you can show a preview right away
- does not appear in listings, counts, storage totals or the dashboard
- is deleted automatically after 24 hours

**Sealing** keeps a file. Call seal when the file is actually used, for example when the user saves the form the file was uploaded from, or when an agent decides its output is worth keeping.

This handles a problem plain object storage leaves to you. When a user uploads an avatar and then closes the tab without saving, the file would otherwise stay in your bucket forever. With MediaLit, you only seal files your app actually uses, and anything else is deleted for you.

### Who seals

| You upload with                                                                                                                         | The upload is     | To keep it                                         |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------- |
| [REST API](/docs/api/upload-media), [Node.js SDK](/docs/node-sdk), [React](/docs/react), [`@medialit/uploader`](/docs/other-frameworks) | Temporary         | Seal it from your server                           |
| [MCP server](/docs/mcp-server)                                                                                                          | Temporary         | The agent calls `seal_media`                       |
| [CLI](/docs/cli)                                                                                                                        | Sealed right away | Nothing to do. Pass `--temp` to leave it temporary |

The CLI seals for you because running `medialit upload` is already the decision to keep the file; there is no later step, like saving a form, to seal at. An agent using the CLI for scratch files should pass `--temp`, so they are cleaned up like MCP uploads.

<Callout>
  Sealing a public file moves it to permanent public storage, so its `file` URL changes. Store the URL returned by the seal call, or store the `mediaId` and look up the URL when you need it.
</Callout>

## Public and private files

Choose `access` when you upload. It defaults to `private`.

- **Public** files get a permanent URL that anyone can open, served through a CDN when one is configured. Use them for images on public pages, avatars and downloads you want to share.
- **Private** files get a signed URL that expires. Look the file up again with `get` when you need a fresh URL. Use them for documents, paid content and anything per-user.

Until a file is sealed, its URL is a signed URL even if it is public.

HTML, SVG and other XML files download when someone opens their URL, instead of showing as a page. An SVG still works as the `src` of an `<img>`.

## Groups

A group is a label for organising files inside an app, such as `avatars` or a customer ID. You can filter listings by group. A group written like a folder, such as `/photos/2026`, works as one: see [Unique paths](#unique-paths).

When your server creates an upload signature with a group, every file uploaded with that signature goes into the group.

## Unique paths

A file in a folder keeps a path that no other file in the app has, for example to mirror a folder tree. A folder is a group that starts with `/`. The file's group is its folder and its file name is its name, so `group: "/photos/2026"` and `beach.jpg` give the path `/photos/2026/beach.jpg`.

- Every upload into a folder gets a unique path. Uploads with no group or with a group that doesn't start with `/` can ask for one with **`uniquePath`**.
- To ask for one: the `uniquePath` form field set to `true` on `POST /media/create`, `uniquePath` metadata on a [resumable upload](#resumable-uploads), the `uniquePath` option in the Node SDK and `@medialit/uploader`, the `uniquePath` input of the MCP `upload_media` tool, or `--path` and `--dir` in the CLI. Media responses say whether a file has one in `uniquePath`.
- Paths ignore case: `/Photos/Beach.jpg` and `/photos/beach.jpg` are the same path. MediaLit keeps the case you sent. Uploading to a path where a sealed file already is fails with `409 Conflict`; delete that file first or pick another name. The `409` body names the file at that path in `existing`, with its `mediaId`, `version` and `sha256`, so you can [replace](#update-files-in-place) it instead, or skip the upload when the hash is the same. Temporary uploads don't hold a path, so when two drafts share one, the second to be sealed gets the `409` and stays temporary.
- MediaLit tidies the group into a folder: `\` becomes `/`, repeated slashes collapse, a leading `/` is added and a trailing one removed, and no group means `/`. It rejects with `400` a folder or file name with `.` or `..` parts, control characters or any of `< > : " | ? *`, a part ending in a space or dot, or a path longer than 1024 characters.
- With an [upload signature](#upload-signatures) that has a group, the file's folder is the signature's group, so a browser can only take paths inside it.
- Files in a group that isn't a folder, such as `avatars`, and files with no group may share a name, unless they were uploaded with `uniquePath`.
- Moving or renaming a file in a folder gives it a unique path too, and fails with `409` when another file is at the new path. Files that were already in a folder before every upload there got a unique path keep their name; two that share one keep sharing it until one is renamed, moved or deleted.
- Files without a group are at the root. A file uploaded with no group as `beach.jpg` holds the path `/beach.jpg`. A group that doesn't start with `/`, such as `avatars`, is a label, not a folder, so its files hold no path.
- To list a folder, filter by `folder`, for example `/photos`. It includes the folders below, such as `/photos/2026`, ignores case and, unlike `group`, doesn't match `/photos-old`. `folder: "/"` lists every file at the root or in a folder, including files with no group.
- To browse one level at a time, list the folders in a folder with `POST /media/folders` and `{ "folder": "/photos" }`, `medialit.folders("/photos")` in the Node SDK, `list_folders` over MCP or `medialit folders /photos` in the CLI. Each folder comes with its `name`, `path`, and the `files` and `size` in it and below it. Then list the files directly in the folder with `subfolders: false`. A group that doesn't start with `/`, such as `avatars`, shows up as the folder `/avatars` when you browse.

## Update files in place

A sealed file can be moved, renamed, re-captioned or given new content without a new `mediaId`, so links and stored IDs keep working.

- To **replace the content**, upload the new file with `replaces` set to the file's `mediaId`: a form field on `POST /media/create`, metadata on a [resumable upload](#resumable-uploads), `medialit.replace()` in the Node SDK, the `replaces` option of `@medialit/uploader`, the `replaces` input of the MCP `upload_media` tool, or `medialit upload <file> --replace <id>` in the CLI. The upload is temporary like any other. Sealing it gives the file the new content and returns the file. If the replacement is never sealed, the file keeps its old content.
- The file keeps its `mediaId`, URLs, path, caption and access. A replacement's own `access`, `group`, `caption` and `uniquePath` are ignored. The new file must have the same extension as the file it replaces, otherwise the upload fails with `400`.
- Sealing a replacement makes a new thumbnail, runs [processing](#image-processing) for the new content and removes the old derivatives, such as video renditions and captions. While the file is still processing, or while another replacement of it is being sealed, a replacement can't be sealed: it fails with `409` and stays temporary, so seal it again once that is done.
- Files are served with `Cache-Control: max-age=300`, so browsers and CDNs show the new content within five minutes. A self-hosted server with CloudFront can clear the CDN's copy at once; see [Self-hosting](/docs/self-hosting#add-cloudfront-cdn).
- To **move, rename or re-caption** a file, send `PATCH /media/{mediaId}` with `group`, `name` or `caption`. In the Node SDK, call `medialit.update()`; over MCP, `update_media`; in the CLI, `medialit update`. A file with a [unique path](#unique-paths) keeps it unique: a move to a path another file has fails with `409`. A new name must keep the extension.
- An [upload signature](#upload-signatures) can replace a file only if it was created with `replaces` set to that file's `mediaId`. It can then replace only that file.
- The [changes feed](#changes-feed) reports a replaced file as an `upsert` with its new `sha256`, and a moved file as a `delete` at the old path followed by an `upsert`. Endpoints that subscribe to the `media.updated` [webhook](/docs/webhooks#events) hear about both.
- To make sure nobody else changed the file since you last read it, send its version with the change; see [Conditional writes](#conditional-writes).

## Conditional writes

Every file has a `version`, a number that starts at `1` and goes up by one each time the file is replaced, moved, renamed or re-captioned. Media responses, `list` and the [changes feed](#changes-feed) include it, and `POST /media/get/{mediaId}` also sends it as an `ETag` header, such as `"3"`.

Send the version you last saw with a change, and MediaLit makes the change only if the file is still at that version. Two people or devices editing the same file then can't overwrite each other's work without noticing. A write without a version works as before.

- To **move, rename, re-caption or delete** a file only at a version, send `If-Match: "3"` with `PATCH /media/{mediaId}` or `DELETE /media/delete/{mediaId}`. `If-Match: *` only checks that the file still exists. In the Node SDK, pass `{ ifVersion: 3 }` to `update()` or `delete()`; over MCP, the `ifVersion` input of `update_media` and `delete_media`; in the CLI, `--if-version 3`.
- To **replace** a file only at a version, send `replacesVersion` with `replaces`: a form field on `POST /media/create` or metadata on a [resumable upload](#resumable-uploads). In the Node SDK, pass `ifVersion` to `replace()`; with `@medialit/uploader`, `replacesVersion`; over MCP, the `replacesVersion` input of `upload_media`; in the CLI, `medialit upload <file> --replace <id> --if-version 3`. MediaLit checks the version when the upload starts and again when it is sealed.
- When the file has changed, the write fails with `412 Precondition Failed`, and the body has the file's current `version`, or `null` if it was deleted: `{ "error": "…", "version": 4 }`. Fetch the file again, then decide: retry the change, keep both copies, or ask the person. The SDK throws a `PreconditionFailedError` with `version`; MCP tools return a `conflict` with the reason `version_mismatch`.
- A move, rename or re-caption fails with `409` while a replacement of the file is being sealed, or while a delete or restore moves its files. Try again once it is done.

## Trash

Deleting a sealed file moves it to the app's trash instead of removing it, so a mistaken delete, from your app, a sync client or an agent, can be undone for 30 days.

- A file in the trash is gone from lists, counts and `POST /media/get/{mediaId}`, its path is free for another file, and the [changes feed](#changes-feed) reports a `delete`.
- Its public URL stops serving at once. A CDN in front of MediaLit can keep serving a copy it cached until the copy expires, 5 minutes by default. Private files get no new signed URLs.
- It still counts toward your storage until it is permanently deleted.
- `POST /media/trash/restore/{mediaId}` brings it back with the same `mediaId`, URLs, group and name, and its `version` goes up by one. The changes feed reports an `upsert`. If the file had a [unique path](#unique-paths) and another file is there now, the restore fails with `409`, naming that file in `existing`.
- `POST /media/trash` lists the trash, most recently deleted first, with `trashedAt` and `deleteAt` for each file, and the trash's `total` and `size`.
- `DELETE /media/trash/delete/{mediaId}` permanently deletes one file, and `DELETE /media/trash` empties the trash. Both free the storage and can't be undone.
- 30 days after it was deleted, MediaLit permanently deletes a file in the trash.

Uploads that were never sealed are permanently deleted straight away, as before. In the Node SDK, use `listTrash()`, `restore()`, `deleteFromTrash()` and `emptyTrash()`; over MCP, `list_trash`, `restore_media`, `delete_from_trash` and `empty_trash`; in the CLI, `medialit trash`. The dashboard has a **Trash** page.

## Upload signatures

Browsers must never see your API key. Instead, your server asks MediaLit for an upload signature and passes it to the browser, and the browser uploads directly to MediaLit with it. The file does not pass through your server.

1. The browser asks your server for a signature.
2. Your server checks that the user may upload, then creates a signature with its API key.
3. The browser uploads the file to MediaLit with the signature and gets the media back.
4. The browser saves the form with the `mediaId`, and your server seals it.

A signature expires after 24 hours, or once a file has been uploaded with it. Only give signatures to users you trust to upload, because uploads count against your storage.

[`createSignatureHandler`](/docs/node-sdk#createsignaturehandler) creates the server route for you, and [`@medialit/react`](/docs/react) handles the browser side.

## Resumable uploads

Browser uploads with [`@medialit/react`](/docs/react) or [`@medialit/uploader`](/docs/other-frameworks) use the [tus](https://tus.io) protocol. If the connection drops, the upload retries, and uploading the same file again continues from where it stopped.

The REST endpoint `POST /media/create` uploads a file in a single request instead. It is simpler for server-to-server uploads.

## Image processing

MediaLit processes files with the app's settings:

- **Thumbnails** are made for images and videos when they are uploaded, and returned as `thumbnail`. Image thumbnails are cropped to 16:9 from the center and are at most 480 pixels tall. Video thumbnails are 720 pixels tall.
- **Video posters** replace a video's thumbnail after it is sealed. The upload thumbnail is the first frame, which is often black; the poster is picked from about 10% into the video (at most 10 seconds in), skipping dark frames. It is published at the same URL, so a saved `thumbnail` URL shows the poster once it is ready. A CDN may keep serving the first frame until its cache expires. If the poster fails, the upload thumbnail stays.
- **WebP conversion**, when turned on, converts JPEG and PNG images to WebP when they are [sealed](#temporary-uploads-and-sealing), at the app's `webpOutputQuality` (1 to 100, 80 by default). The upload response describes the original file; the seal response describes the WebP, with its own `file`, `mimeType` and `size`, and the original is not kept. The WebP has no EXIF data, so a photo that relied on it to show upright is turned before it is converted. Save the URL from the seal response. Temporary uploads that are never sealed are never converted.
- **To keep one image as uploaded**, seal it with `processing: { useWebP: false }`. Its bytes, `sha256`, `mimeType` and `size` stay those of the upload, and it still gets a thumbnail. Sync clients need this: a file whose hash changes at seal looks like a new file to them. Only the original is stored, so the file doesn't get WebP's saving. `processing: { useWebP: true }` converts one image in an app that has conversion off.

If a conversion fails, the seal still succeeds and keeps the original. `processing.status` is then `failed` and `processing.error` says why. Very large images (over 25 MB or 50 megapixels by default) and images sealed while the server is busy converting others also keep the original; their status is `ready` and `processing.error` gives the reason.

Change these settings in the dashboard under **App settings** > **Media**, or with the [Node.js SDK](/docs/node-sdk#getsettings-and-updatesettings), the [CLI](/docs/cli#change-media-settings), the [REST API](/docs/api/upload-media) or the [MCP server](/docs/mcp-server).

### Video streaming

The `videoStreaming` setting decides what is made from sealed videos:

- **`hls`** makes HLS streams with adaptive bitrate, the `hls` derivative: renditions from the app's `hlsRenditions` (`1080p`, `720p`, `480p` and `360p`; `1080p`, `720p` and `480p` by default), skipping any larger than the video, in 6-second segments. Players switch between them as the connection changes. `derivatives.hls.url` is the master playlist. For public videos it is a storage URL; for private videos it is a link to the MediaLit API that lasts for the video's length plus an hour and signs each segment for as long, so playback works however long the video is. Play it with [`MediaLitVideo`](/docs/react#medialitvideo) or any HLS player; see [Playing videos](#playing-videos).
- **`mp4`** makes an MP4 optimized for the web, the `mp4` derivative: H.264 video and AAC audio with the index at the front, so playback starts before the whole file loads. A video that is already H.264/AAC in MP4 or MOV, at most 1080p and 8 Mbps, is only rewritten (seconds, no quality lost, no processing minutes). Anything else is re-encoded, at most 1080p and never larger than the original.
- **`off`** makes only the poster.

Every app starts with `off`, and each app has its own setting: choose `hls` or `mp4` for the apps whose videos you want processed.

**For one upload,** the seal call can override the app's setting with `processing: { videoStreaming }`. Use it when some of your users' videos should be processed and others shouldn't, for example to skip processing for trial accounts: seal their uploads with `{ processing: { videoStreaming: "off" } }`, or the reverse in an app that has it `off`. A field you leave out uses the app's setting. Sealing again ignores `processing`, and the override is only accepted from your server, since a browser can't seal.

The original is always kept. Videos up to 1 GB and 2 hours are processed; larger or longer ones keep their original and poster, and their `mp4` or `hls` derivative fails with `source_too_large` or `source_too_long` while the file stays `ready`.

### Captions

With `generateCaptions` on, MediaLit transcribes sealed videos and audio files and makes captions (WebVTT) and a transcript, in the language that is spoken. Every app starts with it off. Like video streaming, a [seal can override it](#video-streaming) for one upload with `processing: { generateCaptions }`.

Captions don't hold up the file: a video is `ready` once its poster and its MP4 or HLS are done, and captions follow. The [`media.captions.ready` webhook](/docs/webhooks#events) tells you when they are done, or failed. A failure never makes the file `failed`.

The media settings report `captionsAvailable`: `false` means the server has no transcription worker running, so captions wait until one starts. On a self-hosted server, see [Self-hosting](/docs/self-hosting).

Once they are made, `derivatives.captions` has three files, with URLs that follow the file's access like `file`:

- **`url`**, also `files.vtt`: WebVTT captions, for a `<track>` element or any player. Each caption is at most two lines of 42 characters and 7 seconds.
- **`files.text`**: the plain transcript, one paragraph per pause of 2 seconds or more.
- **`files.json`**: the transcript with times, for building on: `{ version, language, durationSeconds, model, segments: [{ id, start, end, text }] }`. Times are seconds from the start of the file. Segments are in order and don't overlap, and `id` is the segment's index, so you can anchor notes or corrections to a segment. A transcript beside the video that highlights the line being spoken and seeks when a line is clicked needs only this file and the video's `currentTime`. `version` changes only when the format changes in a way that breaks readers.
- **`language`**: the spoken language, as an ISO 639-1 code such as `en` or `hi`.

The captions and the transcripts come from the same segments, so they always agree. MediaLit never edits them: to correct them, keep your own copy.

Files up to 1 GB and 2 hours are captioned. A file with no audio gets no captions: a video that seal found to be silent gets no `captions` derivative, and one where the audio can't be read fails with `no_audio_stream`. Captions use [processing minutes](#processing-minutes).

### Processing minutes

Video processing is measured in minutes of video, rounded up per video. Re-encoding counts; rewriting an MP4 that is already web-ready and making posters don't. Captions count the file's whole length once, silence included, so a 10-minute video with captions and an MP4 re-encode uses 20 minutes. When the minutes run out, captions fail with `out_of_processing_minutes` and the file stays `ready`. Each account has a monthly allowance (calendar month, UTC): 5 minutes on the free plan and 300 on the paid plan. Self-hosted servers in OSS mode (`MEDIALIT_DEPLOYMENT_MODE=oss`, the Docker Compose default) have no limit. The stats from `getStats`, `GET /media/get/size`, the dashboard and `medialit whoami` show the minutes used this month.

### Processing status and derivatives

Every media response has three more fields:

- **`processing`** says where background processing of the file stands: `{ "status": "pending" }` until the file is sealed, then `processing` while work runs, and `ready` or `failed` when it ends. A failed step never makes the original unavailable, and `processing.error` says what went wrong.
- **`metadata`** describes the file: `kind` (`video`, `audio` or `image`), and where they apply `durationSeconds`, `width` and `height` (as displayed, after rotation), `rotation`, `frameRate`, `videoCodec`, `audioCodec`, `bitrate`, `sampleRate`, `channels` and `format`. It is read when the file is sealed, so it is `null` for temporary uploads, and stays `null` if the file can't be read; the seal still succeeds. If a video takes too long to read at seal, its poster job reads it and fills it in shortly after.
- **`derivatives`** lists what MediaLit made from the original, by name, with a status for each. A derivative has a `url` once it is `ready`, and the URL follows the file's access, like `file`. `thumbnail` is the same image as the `thumbnail` field. Sealed videos also get `mp4` or `hls`, as the app's [`videoStreaming`](#video-streaming) asks, and videos and audio files get `captions` when [captions](#captions) are on. A derivative is `queued` until it is made.

A sealed video is `processing` until its poster and its MP4 or HLS are done, then `ready`. A failed poster, or video processing refused by a limit (out of processing minutes, too large or too long), leaves the file usable: the derivative is `failed` with its reason, `processing.error` says why, and the file's status is still `ready`.

```json
{
    "processing": { "status": "ready" },
    "derivatives": {
        "thumbnail": {
            "status": "ready",
            "url": "https://…/thumb.webp",
            "mimeType": "image/webp",
            "size": 2048
        }
    }
}
```

Derivatives other than thumbnails count toward your storage.

### Playing videos

[`MediaLitVideo`](/docs/react#medialitvideo) handles all of this for React apps. Any other player works too, because everything it needs is in the media response:

- **Pick a source.** Play `derivatives.hls.url` when `derivatives.hls.status` is `ready`, else `derivatives.mp4.url` when that is `ready`, else `file`. A `<video>` element plays the MP4 and the original as they are.
- **Play HLS** with hls.js, Video.js, Shaka Player or another player built on Media Source Extensions in browsers, and with the built-in player on iPhone (Safari) and in native apps (AVPlayer, ExoPlayer). Desktop Chrome and Edge report built-in HLS support, but it can fail without an error, so prefer a Media Source Extensions player there.
- **Don't store private URLs.** The playlist link of a private video expires (the video's length plus an hour), like `file`. Fetch the media again when you need to play it.
- **Show captions** with `<track kind="captions" src={derivatives.captions.url} srclang={derivatives.captions.language} label="…">` inside the `<video>`, whatever it plays: hls.js and Video.js play through the same `<video>` element, so its tracks still show. The captions file is on storage's address, so the `<video>` needs `crossorigin="anonymous"`, and storage needs CORS.
- **Self-hosted:** browser players built on Media Source Extensions, and captions tracks, need [CORS on your storage](/docs/self-hosting#allow-players-to-read-video-segments). Native players without captions don't.

With hls.js:

```js
import Hls from "hls.js";

const video = document.querySelector("video");
const hls = media.derivatives?.hls;
const fallback =
    media.derivatives?.mp4?.status === "ready"
        ? media.derivatives.mp4.url
        : media.file;

if (hls?.status === "ready" && Hls.isSupported()) {
    const player = new Hls();
    player.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
            player.destroy();
            video.src = fallback;
        }
    });
    player.loadSource(hls.url);
    player.attachMedia(video);
} else if (
    hls?.status === "ready" &&
    video.canPlayType("application/vnd.apple.mpegurl")
) {
    video.src = hls.url; // iPhone
} else {
    video.src = fallback;
}
```

## Content hashes

Every media response has a **`sha256`**: the SHA-256 of the file's bytes, as lowercase hex. Compare it with a hash of a local file to tell whether the file changed, or with a hash of a download to check it arrived intact.

- MediaLit hashes the file as it is uploaded, through form-data, resumable (tus) and MCP uploads alike. When it can't, for example when a resumable upload continues on another server, it hashes the stored file shortly after, and `sha256` is `null` until then. Files uploaded before MediaLit kept hashes get theirs the same way.
- The hash always describes the file that `file` serves. When the app converts images to [WebP](#image-processing), sealing replaces the hash of the original with the hash of the WebP, unless the seal keeps the original with `processing: { useWebP: false }`.
- To check whether a file is already uploaded, list media with the `sha256` filter: `POST /media/get` with `{ "sha256": "…" }`, `medialit.list(1, 10, { sha256 })` in the Node SDK, or `list_media` over MCP. Only sealed files are listed.

## Changes feed

To keep a copy of an app's files in sync, for example in a desktop or mobile app, ask the **changes feed** what changed since you last looked, instead of listing every file again. Call `POST /media/changes`, or `medialit.changes()` in the Node SDK.

- The first call, without a cursor, returns every sealed file. Each response has a `cursor`. Store it and send it next time to get only what changed after it. While `hasMore` is `true`, call again at once with the new cursor.
- Each change is an `upsert` or a `delete`. An `upsert` carries the file as it is now: its group, name, size, `sha256`, type and `updatedAt`. Fetch the file itself with `POST /media/get/{mediaId}`. A `delete` carries the `mediaId`, plus the group and name the file had.
- Changes come in the order they happened, and each comes once. A file sealed, changed and deleted between two calls comes once, as its latest state, or as its delete.
- A file moved to another path comes as a `delete` at the old path, then an `upsert` at the new one.
- Pass `folder`, such as `/photos`, to follow only that folder and the folders below it. It matches like the [folder filter](#unique-paths). Temporary uploads aren't in the feed until they are sealed.
- MediaLit keeps deletes for 30 days. A cursor older than that gets `410 Gone` with `cursor_expired`, and the Node SDK throws `CursorExpiredError`. Sync again from the start, without a cursor, and compare with your local copy.
- A replaced file comes as an `upsert` with its new size and `sha256`; see [Update files in place](#update-files-in-place).
- Processing, captions and other derivatives don't add changes. A file's `thumbnail` does, as does a new `sha256` when MediaLit hashes an older file.

## Limits

Your plan sets the largest file you can upload and your total storage. Uploads that would go over either limit are refused with a message you can show to the user. When you [self-host](/docs/self-hosting), you set the limits yourself.
