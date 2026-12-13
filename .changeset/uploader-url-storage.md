---
"@medialit/uploader": minor
---

Add `urlStorage` and `fingerprint` options, so React Native apps, which have no `localStorage`, can resume an interrupted upload after a restart.

`onProgress` no longer reports more bytes than the file holds. React Native on Android counted a request resent after a dropped connection twice, so progress could pass 100%.
