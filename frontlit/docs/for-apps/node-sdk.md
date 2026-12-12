---
title: "Node.js SDK"
description: "Reference for the medialit server SDK."
slug: node-sdk
nav_order: 50
---

The `medialit` package calls the MediaLit API with your app's API key. It runs on the server only and refuses to start in a browser.

<CodeGroup>

```bash title="npm"
npm install medialit
```

```bash title="pnpm"
pnpm add medialit
```

```bash title="yarn"
yarn add medialit
```

```bash title="bun"
bun add medialit
```

</CodeGroup>

Node.js 18 or later is required.

## new MediaLit()

```ts
import { MediaLit } from "medialit";

const medialit = new MediaLit({
    apiKey: process.env.MEDIALIT_API_KEY,
    endpoint: process.env.MEDIALIT_ENDPOINT,
});
```

<TypeTable
type={{
    apiKey: { type: "string", default: "MEDIALIT_API_KEY", description: "Your app's API key. Read from the environment when you leave it out." },
    accessToken: { type: "string", description: "An OAuth access token to use instead of an API key, for tools that log users in." },
    endpoint: { type: "string", default: "MEDIALIT_ENDPOINT or https://api.medialit.cloud", description: "Set this when you self-host MediaLit." },
  }}
/>

Every method throws an `Error` with MediaLit's message when a request fails.

## upload

```ts
const media = await medialit.upload("./photo.jpg", {
    access: "public",
    caption: "Team photo",
});
```

Uploads a file path, a `Buffer` or a readable stream in one request. The file is [temporary until you seal it](/docs/concepts#temporary-uploads-and-sealing).

<TypeTable
type={{
    access: { type: '"public" | "private"', default: '"private"' },
    caption: { type: "string" },
    group: { type: "string", description: "Puts the file in a group." },
    uniquePath: { type: "boolean", description: "Keeps the file at a unique path: group is its folder and fileName its name. See [Unique paths](/docs/concepts#unique-paths)." },
    fileName: { type: "string", description: 'Name to store. Defaults to the file name for a path, otherwise "file". Its extension sets the type.' },
    mimeType: { type: "string", description: "Overrides the type found from the file name." },
    replaces: { type: "string", description: "The mediaId of a sealed file whose content this upload replaces when it is sealed. Prefer replace, which also seals." },
    replacesVersion: { type: "number", description: "With replaces: replace only if the file is still at this version. See [Conditional writes](/docs/concepts#conditional-writes)." },
  }}
/>

## seal

```ts
const media = await medialit.seal(mediaId);
// Override the app's processing settings for this upload only:
const trial = await medialit.seal(mediaId, {
    processing: { videoStreaming: "off" },
});
// Keep an image exactly as uploaded, even when the app converts to WebP:
const photo = await medialit.seal(mediaId, {
    processing: { useWebP: false },
});
```

Keeps a temporary upload. Returns the media with its final `file` URL, which changes for public files. Sealing a file that is already sealed returns it unchanged and ignores `processing`.

`processing.videoStreaming` (`"off"`, `"hls"` or `"mp4"`) replaces the app's [video streaming](/docs/concepts#video-streaming) setting for this file, `processing.generateCaptions` its [captions](/docs/concepts#captions) setting, and `processing.useWebP` its [WebP conversion](/docs/concepts#image-processing) setting. Fields you leave out use the app's settings.

## replace

```ts
const media = await medialit.replace(mediaId, "./photo-v2.jpg");
```

Replaces a sealed file's content: it uploads the new file and seals it. The file keeps its `mediaId`, URLs, path, caption and access, and gets a new thumbnail, `size` and `sha256`. The new file must have the same extension. It fails with `409` while the file is still processing or another replacement of it is being sealed. The options are `fileName`, `mimeType`, `processing` and `ifVersion`. See [Update files in place](/docs/concepts#update-files-in-place).

With `ifVersion`, the file is replaced only if it is still at that version; otherwise `replace` throws a `PreconditionFailedError`. See [Conditional writes](#conditional-writes).

## update

```ts
const media = await medialit.update(mediaId, {
    group: "/photos/2027",
    name: "beach.jpg",
    caption: "At the beach",
});
```

Moves, renames or re-captions a sealed file. Its `mediaId`, URLs and content stay. Fields you leave out stay as they are; an empty or `null` `caption` clears it. A file with a [unique path](/docs/concepts#unique-paths) keeps it unique, so moving it where another file is fails with `409`. A new name must keep the extension. Pass `{ ifVersion }` as the third argument to change the file only if it is still at that version.

## get

```ts
const media = await medialit.get(mediaId);
```

Returns one file, including temporary ones. Private files come with a new signed URL each time.

## list

```ts
const media = await medialit.list(1, 20, {
    access: "public",
    group: "avatars",
});
```

Returns a page of sealed files, newest first. The arguments are the page number, the page size and optional `access`, `group`, `folder` and `sha256` filters. `folder` lists a folder and the folders below it, such as `/photos`; see [Unique paths](/docs/concepts#unique-paths). Filter by `sha256` to check whether a file is already uploaded; see [Content hashes](/docs/concepts#content-hashes). Pass `subfolders: false` with `folder` to leave out the folders below it.

## folders

```ts
const { folders } = await medialit.folders("/photos");
const files = await medialit.list(1, 20, {
    folder: "/photos",
    subfolders: false,
});
```

Returns the folders directly in a folder (`/` by default), each with its `name`, `path`, and the `files` and `size` in it and below it. See [Unique paths](/docs/concepts#unique-paths).

## changes

```ts
import { CursorExpiredError } from "medialit";

let cursor = await loadCursor(); // undefined on the first sync
for (;;) {
    let page;
    try {
        page = await medialit.changes({ cursor, folder: "/photos" });
    } catch (err) {
        if (!(err instanceof CursorExpiredError)) throw err;
        cursor = undefined; // too old: sync again from the start
        continue;
    }
    for (const change of page.changes) {
        if (change.type === "upsert") await saveLocally(change.media);
        else await removeLocally(change.mediaId);
    }
    cursor = page.cursor;
    await storeCursor(cursor);
    if (!page.hasMore) break;
}
```

Returns what changed in the app since `cursor`, oldest first: files sealed or changed (`upsert`), and files deleted (`delete`). Without a cursor, it starts with every sealed file. The options are `cursor`, `limit` (1 to 1000, 100 by default) and `folder`. See [Changes feed](/docs/concepts#changes-feed).

## delete

```ts
await medialit.delete(mediaId);
```

Moves a sealed file to the [trash](/docs/concepts#trash), where it can be restored for 30 days; an upload never sealed is permanently deleted. Pass `{ ifVersion }` to delete it only if it is still at that version.

## Trash

```ts
const { items, total, size } = await medialit.listTrash(1, 20);
const media = await medialit.restore(mediaId);
await medialit.deleteFromTrash(mediaId);
const { deleted, failed } = await medialit.emptyTrash();
```

`listTrash(page, limit)` returns the files in the trash, most recently deleted first, each with `trashedAt` and `deleteAt`, plus how many files (`total`) and bytes (`size`) the trash holds. `restore()` brings a file back with the same ID and URLs and returns it; it fails when the file had a unique path and another file is there now. `deleteFromTrash()` and `emptyTrash()` delete permanently. See [Trash](/docs/concepts#trash).

## Conditional writes

```ts
import { PreconditionFailedError } from "medialit";

const media = await medialit.get(mediaId);
try {
    await medialit.update(
        mediaId,
        { caption: "At the beach" },
        { ifVersion: media.version },
    );
} catch (err) {
    if (!(err instanceof PreconditionFailedError)) throw err;
    // Someone changed the file since. err.version is its version now,
    // or null if it was deleted. Fetch it again and decide.
}
```

Every file has a `version` that goes up each time it is replaced, moved, renamed or re-captioned. `update()`, `delete()` and `replace()` take `ifVersion`, and `upload()` takes `replacesVersion` with `replaces`: the write happens only if the file is still at that version. `ifVersion: "*"` on `update()` and `delete()` only checks that the file exists. See [Conditional writes](/docs/concepts#conditional-writes).

## getCount and getStats

```ts
const count = await medialit.getCount(); // sealed files
const { storage, maxStorage, processingMinutes } = await medialit.getStats();
```

`storage` and `maxStorage` are in bytes. `processingMinutes` is `{ used, allowed }`, the video processing minutes your account used this calendar month (UTC); `allowed` is `null` when there is no limit, as on self-hosted servers.

## getSettings and updateSettings

```ts
await medialit.updateSettings({ useWebP: true, webpOutputQuality: 80 });
await medialit.updateSettings({
    videoStreaming: "hls",
    hlsRenditions: ["1080p", "720p", "480p"],
});
const settings = await medialit.getSettings();
```

Media processing settings for the app. `updateSettings` changes only the fields you pass, and changes apply to files sealed afterwards.

- `useWebP` converts JPEG and PNG images to WebP when they are sealed, at a `webpOutputQuality` from 1 to 100. It is 80 when you haven't set it, which suits most images.
- `videoStreaming` is how sealed videos are prepared for playback: `"hls"` (adaptive streaming), `"mp4"` (one file optimized for the web) or `"off"`. Every app starts with `"off"`.
- `hlsRenditions` lists the HLS sizes to make, from `"1080p"`, `"720p"`, `"480p"` and `"360p"`. Sizes larger than the video are skipped. Pass `null` for the default, `["1080p", "720p", "480p"]`.
- `generateCaptions` makes [captions](/docs/concepts#captions) and a transcript for sealed videos and audio files. Every app starts with `false`. `getSettings` also returns `captionsAvailable`, which is `false` when the server has no transcription worker.

Video processing counts toward your monthly [processing minutes](/docs/concepts#processing-minutes).

## getSignature

```ts
const signature = await medialit.getSignature({ group: "avatars" });
```

Creates an [upload signature](/docs/concepts#upload-signatures) for a browser. Pass it to the browser together with `medialit.endpoint`. Files uploaded with it go into `group` when you pass one.

To let a browser replace a file's content, pass `replaces` with that file's `mediaId`. The signature can then replace only that file. A signature without `replaces` can't replace files.

```ts
const signature = await medialit.getSignature({ replaces: mediaId });
```

## createSignatureHandler

Creates a `POST` route that returns `{ signature, endpoint }` for [`@medialit/react`](/docs/react) and [`@medialit/uploader`](/docs/other-frameworks). It works with any framework that uses the Fetch API's `Request` and `Response`, such as Next.js, Hono, Remix and Bun. For Express, see [Let browsers upload](/docs/express-js#let-browsers-upload).

```ts title="app/api/medialit/signature/route.ts"
import { createSignatureHandler } from "medialit";

export const POST = createSignatureHandler({
    authorize: async (request) => {
        const user = await getUser(request); // your app's authentication
        return user ? { group: user.id } : false;
    },
});
```

<TypeTable
type={{
    authorize: {
      type: "(request: Request) => boolean | { group?: string } | null | Promise<...>",
      required: true,
      description: "Return false or null to refuse with 401, true to allow, or { group } to allow and put the uploads in a group. Anyone who passes this check can upload to your MediaLit app.",
    },
    apiKey: { type: "string", description: "Same as the constructor. Read when the first request arrives." },
    endpoint: { type: "string", description: "Same as the constructor." },
    client: { type: "MediaLit", description: "An existing client to use instead of apiKey and endpoint." },
    publicEndpoint: { type: "string", description: "The MediaLit URL for the browser when it differs from the one your server uses, for example inside Docker." },
  }}
/>

If MediaLit refuses to create a signature, the route responds with 500 and `{ error }`.
