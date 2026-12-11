---
title: "Other frameworks"
description: "Upload from the browser with Vue, Svelte or plain JavaScript."
slug: other-frameworks
nav_order: 30
---

`@medialit/uploader` uploads a file from the browser to MediaLit and has no framework dependency. [`@medialit/react`](/docs/react) is built on it.

<CodeGroup>

```bash title="npm"
npm install @medialit/uploader
```

```bash title="pnpm"
pnpm add @medialit/uploader
```

```bash title="yarn"
yarn add @medialit/uploader
```

```bash title="bun"
bun add @medialit/uploader
```

</CodeGroup>

Your server needs a route that returns `{ signature, endpoint }`. Use [`createSignatureHandler`](/docs/node-sdk#createsignaturehandler) with any server that uses the Fetch API, or see [Express](/docs/express-js#let-browsers-upload).

## Upload a file

```ts
import { uploadFile } from "@medialit/uploader";

const media = await uploadFile(file, {
    signatureEndpoint: "/api/medialit/signature",
    access: "public",
    onProgress: ({ percentage }) => console.log(`${Math.round(percentage)}%`),
});

console.log(media.mediaId, media.file);
```

`uploadFile` resolves to the [uploaded media](/docs/react#uploadedmedia) and rejects with an error whose `message` you can show to the user. Errors from MediaLit or your signature route are `MediaLitUploadError`s with the HTTP `status`. Send `media.mediaId` to your server and seal it there when the user saves.

## Cancel an upload

Pass an `AbortSignal`. Cancelling rejects with an `UploadAbortedError`.

```ts
import { isUploadAbortedError, uploadFile } from "@medialit/uploader";

const controller = new AbortController();
cancelButton.onclick = () => controller.abort();

try {
    await uploadFile(file, {
        signatureEndpoint: "/api/medialit/signature",
        signal: controller.signal,
    });
} catch (err) {
    if (!isUploadAbortedError(err)) showError(err.message);
}
```

## Examples

<Tabs items={["Plain JavaScript", "Vue", "Svelte"]}>
<Tab value="Plain JavaScript">

With a bundler such as Vite:

```html
<input type="file" id="file" />
<progress id="progress" max="100" value="0"></progress>

<script type="module">
    import { uploadFile } from "@medialit/uploader";

    document.getElementById("file").addEventListener("change", async (e) => {
        const media = await uploadFile(e.target.files[0], {
            signatureEndpoint: "/api/medialit/signature",
            onProgress: ({ percentage }) => {
                document.getElementById("progress").value = percentage;
            },
        });
        console.log(media.mediaId);
    });
</script>
```

</Tab>
<Tab value="Vue">

```vue
<script setup lang="ts">
import { ref } from "vue";
import { uploadFile } from "@medialit/uploader";

const progress = ref(0);
const error = ref("");

async function onChange(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
        const media = await uploadFile(file, {
            signatureEndpoint: "/api/medialit/signature",
            onProgress: (p) => (progress.value = p.percentage),
        });
        console.log(media.mediaId);
    } catch (err) {
        error.value = (err as Error).message;
    }
}
</script>

<template>
    <input type="file" @change="onChange" />
    <progress max="100" :value="progress" />
    <p v-if="error">{{ error }}</p>
</template>
```

</Tab>
<Tab value="Svelte">

```svelte
<script lang="ts">
    import { uploadFile } from "@medialit/uploader";

    let progress = $state(0);
    let error = $state("");

    async function onchange(e: Event) {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        try {
            const media = await uploadFile(file, {
                signatureEndpoint: "/api/medialit/signature",
                onProgress: (p) => (progress = p.percentage),
            });
            console.log(media.mediaId);
        } catch (err) {
            error = (err as Error).message;
        }
    }
</script>

<input type="file" {onchange} />
<progress max="100" value={progress}></progress>
{#if error}<p>{error}</p>{/if}
```

</Tab>
</Tabs>

## Options

<TypeTable
type={{
    signatureEndpoint: {
      type: "string",
      description: "Your route that returns { signature, endpoint }. It is called with POST and the browser's cookies.",
    },
    getSignature: {
      type: "() => Promise<{ signature: string; endpoint: string }>",
      description: "Use instead of signatureEndpoint to fetch the signature yourself.",
    },
    access: { type: '"public" | "private"', default: '"private"' },
    caption: { type: "string" },
    fileName: { type: "string", description: "Required for a Blob that is not a File." },
    uniquePath: { type: "boolean", description: "Keeps the file at a unique path: the signature's group is its folder. A taken path fails with a 409 MediaLitUploadError; see [Unique paths](/docs/concepts#unique-paths)." },
    replaces: { type: "string", description: "The mediaId of a sealed file whose content this upload replaces when it is sealed. The signature must be created with replaces set to the same ID; see [Update files in place](/docs/concepts#update-files-in-place)." },
    replacesVersion: { type: "number", description: "With replaces: replace only if the file is still at this version. Otherwise the upload fails with a 412 MediaLitUploadError; see [Conditional writes](/docs/concepts#conditional-writes)." },
    chunkSize: { type: "number", description: "Bytes per request. Defaults to 48 MiB, so big files go up in short, resumable requests." },
    retryDelays: { type: "number[]", default: "[0, 3000, 5000, 10000]", description: "Milliseconds to wait before each retry." },
    resume: { type: "boolean", default: "true", description: "Continue an interrupted upload of the same file." },
    signal: { type: "AbortSignal", description: "Cancels the upload." },
    onProgress: { type: "({ bytesUploaded, bytesTotal, percentage }) => void" },
  }}
/>
