---
"@medialit/api": minor
"medialit": patch
"@medialit/uploader": patch
---

Files in a folder group, one starting with `/` such as `/photos`, now always keep a unique path: an upload or a move there fails with 409 when another file in the app is at the same path, ignoring case, whether or not it asks for `uniquePath`. Groups that don't start with `/`, such as `avatars` or a domain name, are labels and work as before, so their files may share a name. A migration gives a unique path to the files already in folder groups when no other file shares their path. The web app uploads into the folder you are browsing.
