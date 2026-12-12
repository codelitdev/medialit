# @medialit/cli

Upload and manage [MediaLit](https://medialit.cloud) files from the terminal.

```bash
npm install -g @medialit/cli
medialit login
medialit upload photo.jpg --public
```

## Log in

```bash
medialit login
```

Your browser opens to sign in. If you have more than one app, you choose the app the CLI works with. Run `medialit login` again to choose a different one.

For a self-hosted MediaLit, pass its URL once. Later commands use the server you last logged in to:

```bash
medialit login --endpoint https://medialit.example.com
```

Without a browser, for example over SSH, use `--no-browser` and open the printed URL on another device whose browser can reach this machine's `127.0.0.1`.

In CI, skip logging in and set `MEDIALIT_API_KEY` (and `MEDIALIT_ENDPOINT` if you self-host).

## Commands

| Command                       | What it does                                       |
| ----------------------------- | -------------------------------------------------- |
| `medialit upload <files…>`    | Uploads and seals files, then prints their URLs    |
| `medialit ls`                 | Lists sealed files, newest first                   |
| `medialit get <id>`           | Prints a file's URL, a fresh one for private files |
| `medialit seal <id>`          | Keeps a temporary upload                           |
| `medialit rm <id>`            | Moves a file to the trash for 30 days              |
| `medialit trash`              | Lists deleted files                                |
| `medialit trash restore <id>` | Brings a file back with the same ID and URL        |
| `medialit trash rm <id>`      | Permanently deletes a file in the trash            |
| `medialit trash empty --yes`  | Permanently deletes everything in the trash        |
| `medialit settings`           | Shows the app's media settings                     |
| `medialit settings set`       | Changes the app's media settings                   |
| `medialit sync <folder>`      | Keeps a folder in two-way sync with the app        |
| `medialit whoami`             | Shows the server, account, app and storage used    |
| `medialit logout`             | Logs out of the server                             |

Uploads are private unless you pass `--public`. Add `--caption <text>` or `--group <name>` to label them, or `--temp` to leave them unsealed so MediaLit deletes them after 24 hours. `--video-streaming <off|hls|mp4>`, `--captions <on|off>` and `--webp <on|off>` on `upload` or `seal` override the app's settings for those files only; `--webp off` keeps images exactly as uploaded. Large files are uploaded in chunks and retried if the connection drops.

`ls` takes `--public`, `--private`, `--group <name>`, `--page <n>` and `--limit <n>`.

### Folder sync

```bash
medialit sync ~/Pictures --dir /Pictures   # sync until Ctrl+C
medialit sync ./site-assets --once         # sync once and exit, such as from cron
```

`sync` uploads new and changed files, downloads files added or changed in MediaLit, and carries over moves, renames and deletes. Without `--dir` it syncs the whole app. When a file changed on both sides, it keeps both: yours gets "(conflict, …)" in its name. Files deleted in MediaLit are moved to a trash folder in the CLI's config folder (the path is printed when sync starts), and files deleted here go to MediaLit's trash for 30 days. Temporary and system files are skipped; add `--ignore <pattern>` for more, such as `--ignore '*.psd'`. `--json` prints one JSON object per event.

Sync keeps an index of what it last synced in the config folder, so a second run transfers only what changed. It needs Node 22.13 or later, or Bun, for their built-in SQLite.

### Media settings

```bash
medialit settings set --video-streaming hls --hls-renditions 1080p,720p,480p
medialit settings set --webp on --webp-quality 85
```

`settings set` changes only the options you pass; changes apply to files sealed afterwards. `--video-streaming` takes `off`, `hls` or `mp4`, and `--hls-renditions default` goes back to the default sizes. `--captions on` makes captions for sealed videos and audio files.

### Webhooks

Webhook endpoints are told when processing of sealed media finishes or fails. See [Webhooks](https://medialit.cloud/docs/webhooks).

| Command                          | What it does                                            |
| -------------------------------- | ------------------------------------------------------- |
| `medialit webhooks ls`           | Lists the app's endpoints                               |
| `medialit webhooks create <url>` | Adds an endpoint and prints its signing secret          |
| `medialit webhooks update <id>`  | Changes `--url`, `--events`, `--enable` or `--disable`  |
| `medialit webhooks rotate <id>`  | Replaces an endpoint's signing secret and prints it     |
| `medialit webhooks secret <id>`  | Prints an endpoint's signing secret                     |
| `medialit webhooks test <id>`    | Sends a signed test event and prints whether it arrived |
| `medialit webhooks rm <id>`      | Deletes an endpoint                                     |

`--events` takes a comma-separated list of `media.processing.ready` and `media.processing.failed`; endpoints get both by default.

Every command takes `--json`. URLs and JSON go to stdout and messages to stderr, so you can pipe the output:

```bash
medialit upload report.pdf --public | pbcopy
```

## Where your login is stored

In `~/.config/medialit/credentials.json` (`%APPDATA%\medialit` on Windows), readable only by you. Set `MEDIALIT_CONFIG_DIR` to use another folder.
