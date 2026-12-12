---
"@medialit/cli": minor
---

New `medialit sync <folder>` command: keeps a folder in two-way sync with your app, or with one folder in it (`--dir /Photos`). Without `--once` it watches the folder and the server until you stop it with Ctrl+C. `--once` syncs once, prints a summary and exits; run it again and it transfers only what changed. `--ignore` skips files by pattern, and `--json` prints one JSON object per event. Files deleted in MediaLit are moved to a trash folder in the CLI's config folder, not deleted. Sync needs Node 22.13 or later (or Bun), for its built-in SQLite.
