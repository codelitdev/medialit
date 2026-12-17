# MediaLit for iOS and Android

The MediaLit app for phones, built with Expo (React Native). Like the web app's Files page, it browses an app's folders and files, previews them, and uploads into the folder you're in.

Tracked in [#368](https://github.com/codelitdev/medialit/issues/368).

## What it does

- **Native controls:** Expo Router on a native stack, so headers, the back button and gesture, menus and sheets are the platform's own (UIKit on iOS, Material on Android), in MediaLit's colours and Hanken Grotesk. The header holds **Upload** (a menu: take a photo or video, photos and videos, files) and, on All files, **Account** (email, server, Sign out).
- **Self-hosted servers:** Sign in goes to MediaLit Cloud (`api.medialit.cloud`). **Use a self-hosted server** on the sign-in screen takes another server's address, checks that it is a MediaLit server that lets apps sign in (OAuth discovery and dynamic client registration), then signs in there. The app then talks to the account's server, which the Account screen shows. HTTPS is required, except on a local network.
- **Browse:** one folder at a time, its folders (`POST /media/folders`) and then its files (`POST /media/get` with `subfolders: false`), 30 at a time, with thumbnails. Each folder is its own screen, so back goes up a folder; pull down to refresh.
- **Preview:** images, videos and audio, and like the web app, Markdown, CSV and TSV, and plain text, data and source files (up to 2 MB), open in the app (`POST /media/get/:id` gives the file's URL, temporary for a private file). Other files open in the browser. It opens as a sheet that shows the file's details, shares its link, and moves it to the Trash (`DELETE /media/delete/:id`).
- **Upload:** the Upload button takes a photo or video, chooses photos and videos from the library, or chooses any files. Uploads go into the open folder, on the account that chose them: they run and are listed only while that account is signed in, and signing out stops the running one until it signs in again.

Search, filters, sorting, renaming and moving files are not in the app yet.

## How it works

- **Sign-in:** the same OAuth flow as the desktop app and the CLI (`@medialit/auth`): discovery, dynamic client registration as a `native` client, and the authorization code flow with PKCE. A build of the app returns to `medialit://oauth/callback`; Expo Go returns to its own `exp://<dev server>/--/oauth/callback`. Tokens are kept in the Keychain (iOS) or Keystore (Android) with `expo-secure-store`.
- **Uploads:** one file at a time. Each upload asks for a signature for its folder (`POST /media/signature/create`), sends the file with tus in 8 MiB chunks through `@medialit/uploader`, then seals it (`POST /media/seal/:id`).
- **Resuming:** the upload list and each unfinished tus upload are saved on the phone (`expo-sqlite/kv-store`). An upload that stops (the app was closed, or the phone lost signal) continues from its last chunk when the app opens again or the user taps Retry. It reuses the same signature, which lasts a day. One exception on Android: a file chosen with **Files** is read in place (a copy would double the space a large video takes), through a permission that ends when the app is closed, so after a restart that upload asks for the file to be chosen again. Photos, videos and camera shots are copies, so they resume.
- **Names:** a file keeps its name. Characters the API refuses become `-`, and a file with no name (a new camera photo, say) is named from when it was taken, such as `Photo 2026-12-13 14.22.33.jpg`. When the name is already taken in the folder (409), the upload starts again as `name (2).ext`, then `(3)` and so on.

## Limits

- **iOS:** keep the app open until a large file finishes. iOS pauses a tus upload once the app is in the background. Uploads that finish in the background need [#311](https://github.com/codelitdev/medialit/issues/311).
- **Android:** the same for now. Android can run tus from a background job, but the app doesn't use one yet.

## Develop

```sh
bun install                    # from the repository root
bun --filter @medialit/mobile start
```

`start`, `web`, `ios` and `android` build `@medialit/uploader` first, because Metro reads its `dist` folder.

To develop against QA, tap **Use a self-hosted server** and enter `api.medialit.clqa.site`, then sign in with the QA test account. The app remembers the address. A local API on your network works the same way, such as `http://192.168.1.20:8000`. To make another server the one **Sign in** goes to, set `EXPO_PUBLIC_MEDIALIT_API_URL`:

```sh
EXPO_PUBLIC_MEDIALIT_API_URL=http://192.168.1.20:8000 bun --filter @medialit/mobile start
```

- **Expo Go** runs the app as it is (every module it uses ships with Expo Go). Expo Go reports itself as a bare build, so the app checks for it with `isRunningInExpoGo()` to pick its `exp://` sign-in address.
- **A development build** (`bun x eas-cli build --profile development`, or `bun x expo run:ios|android` on a machine with Xcode or Android Studio) is needed to test the `medialit://` redirect, as in a release.
- **The web build** (`bun --filter @medialit/mobile web`) is for testing sign-in and uploads in a desktop browser. It signs in with a full-page redirect instead of a popup, and keeps tokens in `localStorage`. The API answers browser CORS checks only on `/media/create`, so against a real API the web build's calls to `/media/signature/create` and `/media/seal` are blocked. To test in a browser, put a proxy that adds CORS headers in front of the API. Phones don't enforce CORS, so on a phone the app talks to the API directly.

On Windows, Bun can fail to install `react-native` when the repository path is long. Its deepest files pass the 260-character path limit. Enable long paths in Windows, or install from a short path, for example `subst M: <repo>` then `bun install --linker hoisted` from `M:\`. Run Expo from the real path, not the drive letter.

## Icons

`bun run icons` renders `assets/` from the official MediaLit logo in `@codelitdev/design-system`, the same way the desktop app's icon is made. Don't draw the logo by hand.

## Test

```sh
bun --filter @medialit/mobile test        # naming, upload list, formatting
bun --filter @medialit/mobile typecheck
```
