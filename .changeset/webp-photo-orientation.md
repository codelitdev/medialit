---
"@medialit/api": patch
---

Photos taken with a phone held upright stay upright when they are converted to WebP. They used to end up on their side, because the conversion dropped the EXIF tag that says how to turn them. `metadata.width` and `metadata.height` are now as displayed for these photos too, converted or not. Photos converted before this release aren't changed: upload them again to fix them.
