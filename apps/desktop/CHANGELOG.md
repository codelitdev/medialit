# @medialit/desktop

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
