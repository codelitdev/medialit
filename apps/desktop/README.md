# MediaLit desktop

Keeps a folder on this computer in sync with a MediaLit app, from the tray on
Windows or the menu bar on macOS.

## How it fits together

- `sidecar/` is a Bun program, compiled into one executable, that holds the
  sign-in (tokens in the OS keychain, through `@medialit/auth`), the settings
  and the sync engine (`@medialit/sync-core`). It talks to the shell with one
  JSON message per line on stdin and stdout; `sidecar/protocol.ts` lists them.
- `src-tauri/` is the Tauri shell: the tray icon and its panel, the settings
  window, and the parts that need the OS: opening URLs and folders, the
  recycle bin or Trash, notifications and start at login. It starts the
  sidecar, restarts it if it exits, and shows the state it reports.
- Clicking the tray (or menu bar) icon opens a small panel beside it with the
  sync status, the files synced most recently and quick actions; right-click
  for the menu. `src-tauri/src/panel.rs` places it and hides it when it loses
  focus; `ui/panel.ts` draws it.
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

## Install, update and uninstall

Installers are published as GitHub releases named `desktop-v<version>`. On
Windows, `MediaLit_<version>_x64-setup.exe` installs for the current user
into `%LOCALAPPDATA%\MediaLit`, with no administrator rights.

Installed copies look for a new version a minute after they start and then
every six hours, at the `latest.json` on the `desktop-latest` release. They
download it in the background and offer "Restart to update" in the tray menu
and under About in the settings window; the installer then restarts the app.
Updates are signed, and the app installs only those that match the public key
in `src-tauri/tauri.conf.json`. Development builds do not update themselves.

Uninstalling removes the app and its start-at-login entry. It never touches
the synced folder, and it removes the app's settings and sync index only if
you tick "Delete the application data".

## Release

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json` and
   `src-tauri/Cargo.toml`, and merge.
2. Tag that commit `desktop-v<version>` and push the tag.

`.github/workflows/desktop-release.yml` checks that the tag matches all three
versions, builds and signs the installer, publishes the release, and only then
updates `latest.json`, so installed copies update. It needs these secrets:

- `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` sign
  the updates. Keep a copy of the key somewhere safe: without it, installed
  copies can never update again.
- To sign the Windows binaries and installer with Azure Trusted Signing, so
  SmartScreen does not warn, add the `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
  and `AZURE_TENANT_ID` secrets and the `TRUSTED_SIGNING_ENDPOINT`,
  `TRUSTED_SIGNING_ACCOUNT` and `TRUSTED_SIGNING_PROFILE` repository
  variables. Without them the installer is built unsigned.

The app icon comes from the official MediaLit logo in
`@codelitdev/design-system`: `bun scripts/make-icon.ts icon-source.png`, then
`bun x tauri icon icon-source.png -o src-tauri/icons` (delete the `android`
and `ios` folders it adds).
