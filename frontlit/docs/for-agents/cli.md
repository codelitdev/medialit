---
title: "CLI"
description: "Upload and manage files from the terminal, yourself or through a coding agent."
slug: cli
nav_order: 20
---

The MediaLit CLI works for you in a terminal and for coding agents that run commands, such as Claude Code, Codex and Cursor's agent. It logs in with your browser, like the [MCP server](/docs/mcp-server), and works with medialit.cloud and self-hosted servers.

<CodeGroup>

```bash title="npm"
npm install -g @medialit/cli
```

```bash title="pnpm"
pnpm add -g @medialit/cli
```

```bash title="yarn"
yarn global add @medialit/cli
```

```bash title="bun"
bun add -g @medialit/cli
```

</CodeGroup>

## Log in

```bash
medialit login
```

Your browser opens to sign in. If you have more than one app, you choose the app the CLI works with. Run `medialit login` again to choose a different one.

<Tabs items={["medialit.cloud", "Self-hosted"]}>
<Tab value="medialit.cloud">

```bash
medialit login
```

</Tab>
<Tab value="Self-hosted">

```bash
medialit login --endpoint https://medialit.example.com
```

Later commands use the server you last logged in to. You can be logged in to several servers and pick one with `--endpoint`.

</Tab>
</Tabs>

On a machine without a browser, add `--no-browser` and open the printed URL in a browser that can reach the machine's `127.0.0.1`, for example through an SSH tunnel.

## Upload files

```bash
medialit upload photo.jpg --public
```

The CLI prints each file's URL. Uploads are private unless you pass `--public`.

Unlike the API and the MCP server, the CLI [seals](/docs/concepts#temporary-uploads-and-sealing) each upload right away, because running the command is the decision to keep the file. Pass `--temp` to leave uploads temporary, so MediaLit deletes them after 24 hours unless you run `medialit seal <id>`. Agents should use `--temp` for scratch files.

`--video-streaming <off|hls|mp4>`, `--captions <on|off>` and `--webp <on|off>` on `upload` or `seal` override the app's [video streaming](/docs/concepts#video-streaming), [captions](/docs/concepts#captions) and [WebP](/docs/concepts#image-processing) settings for those files only. `--webp off` keeps images exactly as uploaded, for example when you compare hashes with local files. They can't be combined with `--temp`, which doesn't seal.

Large files are sent in chunks and retried if the connection drops.

`--replace <id>` replaces that file's content with the one file you upload, which must have the same extension. The file keeps its ID, URL, path, caption and access, so `--path`, `--dir`, `--group`, `--caption` and `--public` don't apply. See [Update files in place](/docs/concepts#update-files-in-place).

```bash
medialit upload photo-v2.jpg --replace <id>
medialit upload photo-v2.jpg --replace <id> --if-version 3
```

`--if-version <n>` replaces the file only if it is still at version `n`, its `version` in `medialit get <id> --json`. If someone changed it since, the command fails and the file keeps its content. `medialit update` and `medialit rm` take it too. See [Conditional writes](/docs/concepts#conditional-writes).

`--path` and `--dir` give files a [unique path](/docs/concepts#unique-paths). `--path /photos/beach.jpg` uploads one file as `beach.jpg` in the group `/photos`; to upload several into a folder, use `--dir /photos`. Uploading to a path where a file already is fails until you delete that file. Neither can be combined with `--group`.

<TypeTable
type={{
    "--public": { type: "flag", description: "Anyone with the link can open the file." },
    "--caption <text>": { type: "string", description: "Stored with every file in this upload." },
    "--group <name>": { type: "string", description: "Puts the files in a group." },
    "--path <path>": { type: "string", description: "Stores one file at this unique path, such as /photos/beach.jpg." },
    "--dir <folder>": { type: "string", description: "Stores each file at <folder>/<file name>, as unique paths." },
    "--temp": { type: "flag", description: "Don't seal the files." },
    "--replace <id>": { type: "string", description: "Replaces that file's content with the one file given." },
    "--if-version <n>": { type: "number", description: "With --replace: only if the file is still at that version." },
  }}
/>

## Manage files

```bash
medialit ls                    # newest first, 20 at a time
medialit ls --public --page 2
medialit ls --group invoices
medialit ls --dir /photos       # a folder and the folders below it
medialit folders /photos       # the folders and files directly in a folder
medialit get <id>              # prints the URL, a fresh one for private files
medialit seal <id>
medialit update <id> --path /photos/2027/beach.jpg   # move and rename
medialit update <id> --caption "At the beach"
medialit rm <id>               # moves the file to the trash
medialit trash                 # deleted files, kept for 30 days
medialit trash restore <id>    # same ID and URL as before
medialit trash rm <id>         # permanently delete
medialit trash empty --yes     # permanently delete everything in the trash
medialit whoami                # server, account, app and storage used
medialit logout
```

`medialit rm` moves a file to the [trash](/docs/concepts#trash): it disappears and its URL stops working, but `medialit trash restore <id>` brings it back for 30 days. `medialit trash rm` and `medialit trash empty --yes` permanently delete and free the storage.

`medialit update` moves, renames or re-captions a file without changing its ID or URL: `--path` sets its folder and name, `--dir` or `--group` its folder or group, `--name` its name (same extension), and `--caption` its caption (`--caption ""` clears it).

When a file has [captions](/docs/concepts#captions), `medialit get` also prints their language and URL, or their status, to stderr, so stdout is still just the file's URL. `--json` returns everything, including `derivatives.captions`.

## Manage webhooks

[Webhooks](/docs/webhooks) tell your server when processing of a sealed file finishes or fails.

```bash
medialit webhooks create https://example.com/hooks/medialit   # prints the signing secret
medialit webhooks create https://example.com/hooks --events media.processing.failed
medialit webhooks ls
medialit webhooks test <id>     # sends a signed test event
medialit webhooks update <id> --disable
medialit webhooks rotate <id>   # prints the new secret
medialit webhooks secret <id>   # prints the current secret
medialit webhooks rm <id>
```

## Change media settings

```bash
medialit settings                                    # show the app's settings
medialit settings set --video-streaming hls --hls-renditions 1080p,720p,480p
medialit settings set --webp on --webp-quality 85
```

`settings set` changes only the options you pass, and changes apply to files sealed afterwards. `--video-streaming` takes `off`, `hls` or `mp4`; apps start `off`. `--hls-renditions default` goes back to the default sizes. `--captions <on|off>` turns [captions](/docs/concepts#captions) on or off. `medialit whoami` also shows the video processing minutes used this month.

## Use it from a coding agent

Log in once yourself with `medialit login`. A coding agent running on the same machine can then run `medialit` like any other command, so you can ask it things like:

> Take a screenshot of the new settings page, upload it to MediaLit as a public file and add the link to the pull request description.

Tell the agent to add `--json` when it needs to read the result, for example the `mediaId` to delete the file later, and `--temp` for files it may not keep.

**CLI or MCP?** Use the [MCP server](/docs/mcp-server) for assistants that can't run commands, such as Claude or ChatGPT in the browser. Use the CLI for agents that can, especially for larger files: MCP uploads are limited to about 1.5 MB, while the CLI uploads files of any size your plan allows, in resumable chunks.

## Use it in scripts

Every command takes `--json`. URLs and JSON go to standard output and messages to standard error, so you can pipe the result:

```bash
url=$(medialit upload build/report.pdf --public)
medialit ls --json | jq '.[].mediaId'
```

In CI, where nobody can open a browser, set an API key instead of logging in:

```bash
export MEDIALIT_API_KEY=your_api_key
export MEDIALIT_ENDPOINT=https://medialit.example.com # only if you self-host
medialit upload dist/app.zip
```

## Where your login is stored

In `~/.config/medialit/credentials.json`, or `%APPDATA%\medialit` on Windows. Only your user can read it. Set `MEDIALIT_CONFIG_DIR` to use another folder. `medialit logout` revokes the login on the server and removes it from the file.
