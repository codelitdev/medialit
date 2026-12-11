---
"@medialit/api": minor
"medialit": minor
---

A changes feed for keeping a copy of an app's files in sync: `POST /media/changes` and `medialit.changes()` return sealed files created, changed and deleted since a cursor, in the order the changes happened, optionally for one folder. A cursor older than 30 days gets `410` (`CursorExpiredError` in the SDK), and the client syncs again from the start. Each file in the feed carries an `updatedAt` that changes whenever a field the feed returns does.
