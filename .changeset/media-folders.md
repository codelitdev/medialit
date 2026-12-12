---
"medialit": minor
"@medialit/cli": minor
---

Browse files by folder. `client.folders(folder)` lists the folders directly inside a folder, with how many files each holds and their size, and `client.list(page, limit, { folder, subfolders: false })` lists only the files directly in it. In the CLI, `medialit folders [folder]` shows both. Folders come from the files' groups: a file in `/photos/2026` puts `2026` inside `/photos`.
