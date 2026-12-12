# MediaLit desktop

Keeps a folder on this computer in sync with a MediaLit app, from the tray on
Windows or the menu bar on macOS.

## How it fits together

- `sidecar/` is a Bun program, compiled into one executable, that holds the
  sign-in (tokens in the OS keychain, through `@medialit/auth`), the settings
  and the sync engine (`@medialit/sync-core`). It talks to the shell with one
  JSON message per line on stdin and stdout; `sidecar/protocol.ts` lists them.
- `src-tauri/` is the Tauri shell: the tray menu, the settings window, and
  the parts that need the OS: opening URLs and folders, the recycle bin or
  Trash, notifications and start at login. It starts the sidecar, restarts it
  if it exits, and shows the state it reports.
- `ui/` is the settings window. It renders the sidecar's state and sends it
  commands; it keeps no state of its own.

Everything that decides what to sync is shared. Only the shell's OS hooks
differ between Windows and macOS.

## Develop

Needs Bun and a Rust toolchain (and on Windows, the Visual Studio C++ build
tools).

```sh
bun --filter @medialit/desktop dev     # build the sidecar and window, run the app
bun --filter @medialit/desktop test    # sidecar protocol and window text
cd apps/desktop/src-tauri && cargo test
```

`bun run build:sidecar` names the executable for this machine's Rust target;
pass `--target <triple>` to build for another. Data lives in the app's data
folder (`%APPDATA%\dev.codelit.medialit.desktop` on Windows,
`~/Library/Application Support/dev.codelit.medialit.desktop` on macOS).
