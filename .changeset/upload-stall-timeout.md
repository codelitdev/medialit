---
"@medialit/uploader": patch
"@medialit/desktop": patch
"@medialit/cli": patch
---

An upload no longer waits forever on a connection that hangs without closing. `uploadFile` fails like a lost connection when nothing has moved for 2 minutes (the new `stallTimeoutMs` option; 0 turns it off), and the sync engine gives up on an API request after 2 minutes, so syncing reports "offline" and tries again instead of stalling until the app restarts.
