---
"@medialit/api": patch
---

Deleting an app now deletes its files. An `app.purge` background job removes every file of the deleted app from storage, with its thumbnails and other processed versions, and the app's files stop counting toward storage usage as soon as it is deleted. The `jobs purge-deleted-apps` command removes the files of apps deleted before this change.
