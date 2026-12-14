This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

This app lives in the MediaLit Bun monorepo: see the repository's own `AGENTS.md` first. Run Bun's tools as `bun x`.

```bash
bun x expo install <package>       # ALWAYS use instead of bun add — resolves SDK-compatible versions
bun --filter @medialit/mobile start
bun --filter @medialit/mobile test
bun --filter @medialit/mobile typecheck
bun x expo-doctor                  # diagnose dependency and config issues
```

Run the tests and typecheck before declaring any task done. `README.md` explains how to test sign-in and uploads against a local API, including in a browser.

## Navigation & Routing

Screens are **Expo Router** routes in `src/app/` on a native stack (`src/app/_layout.tsx`); other code lives in `src/`. Use the platform's own controls: native headers, `Stack.Toolbar` buttons and menus (SF Symbols on iOS, Feather icons drawn as images on Android, see `src/icons.ts`), sheets, alerts and pull to refresh. Give them MediaLit's colours and type from `src/tokens.ts`; don't draw custom headers, bars or menus. Docs: https://docs.expo.dev/router/introduction.md

## MediaLit rules

- The API owns behaviour: this app browses, previews and trashes through the REST API, and uploads with a signature, tus through `@medialit/uploader`, and seal. Don't reimplement server rules here.
- It is a general MediaLit app, like the web app's Files page: no copy, naming or folder tied to one kind of file or workflow.
- Use the official logos from `@codelitdev/design-system` (`bun run icons`). Never draw a product logo.
- Keep pure logic (`src/naming.ts`, `src/uploads.ts`, `src/format.ts`) free of React Native imports, so `bun test` covers it.

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
