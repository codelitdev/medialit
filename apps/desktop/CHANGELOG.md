# @medialit/desktop

## 0.2.2

### Patch Changes

- Updated dependencies [6798d5a]
    - @medialit/sync-core@0.1.5

## 0.2.1

### Patch Changes

- @medialit/sync-core@0.1.4

## 0.2.0

### Minor Changes

- 365d24e: Run on macOS as a menu bar app: a menu bar icon that follows light and dark mode, the same panel and menu as the Windows tray, no Dock icon, deleted files moved to the Trash without asking for Finder access, and the Mac's name as the device name.

### Patch Changes

- 5836407: An upload no longer waits forever on a connection that hangs without closing. `uploadFile` fails like a lost connection when nothing has moved for 2 minutes (the new `stallTimeoutMs` option; 0 turns it off), and the sync engine gives up on an API request after 2 minutes, so syncing reports "offline" and tries again instead of stalling until the app restarts.
    - @medialit/sync-core@0.1.3

## 0.1.4

### Patch Changes

- f025187: Signing in goes to MediaLit (api.medialit.cloud) by default, not to a server saved earlier. To use your own server, choose "Use your own server" and enter its address. An empty box no longer falls back to the saved server.

## 0.1.3

### Patch Changes

- 106bbeb: The desktop app shows the signed-in email even when the sign-in didn't carry one: it asks the server once and keeps the answer. Without an email it says which server you're signed in to instead of "you".
- Updated dependencies [106bbeb]
    - @medialit/auth@0.1.1

## 0.1.2

### Patch Changes

- f66ceee: The desktop app now uses CodeLit's design system: the MediaLit accent, Hanken Grotesk and Spline Sans Mono bundled with the app, and design-system cards, buttons, tabs, switches and dialogs. Setup is three numbered steps; once syncing, settings have Sync, Folders, Preferences and Account tabs. It follows the system's light or dark theme.

## 0.1.1

### Patch Changes

- @medialit/sync-core@0.1.2
