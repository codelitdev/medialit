---
"@medialit/api": minor
"medialit": minor
"@medialit/cli": minor
"@medialit/web": minor
---

Trash. Deleting a sealed file now moves it to the app's trash instead of removing it. It disappears from lists, counts and `get` at once, frees its unique path, its public URL stops serving (a CDN may keep a cached copy until it expires), and the changes feed reports a `delete`. It still counts toward storage. `POST /media/trash/restore/{mediaId}` brings it back with the same ID, URLs, group and name, with its `version` up by one, and the feed reports an `upsert`; a file whose unique path another file holds now gets `409` with `existing`. `POST /media/trash` lists the trash, `DELETE /media/trash/delete/{mediaId}` permanently deletes one file, and `DELETE /media/trash` empties it. Files are permanently deleted after `MEDIA_TRASH_RETENTION_DAYS` (30 by default) by the hourly `media.trash_purge` job. Uploads that were never sealed, and the files of a deleted app, are still permanently deleted at once. The Node SDK adds `listTrash()`, `restore()`, `deleteFromTrash()` and `emptyTrash()`; the MCP server adds `list_trash`, `restore_media`, `delete_from_trash` and `empty_trash`; the CLI adds `medialit trash`, `trash restore`, `trash rm` and `trash empty --yes`; and the dashboard adds a Trash page.
