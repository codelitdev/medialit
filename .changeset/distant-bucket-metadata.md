---
"@medialit/api": patch
---

Read video and audio metadata at seal when the storage bucket is far away

Sealing allowed 2 seconds to read a file's metadata, which a bucket on another continent could not meet, so `metadata` was null in the seal response. It now allows 6 seconds. Seals with a nearby bucket are not slower.
