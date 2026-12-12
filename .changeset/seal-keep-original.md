---
"@medialit/api": minor
"medialit": minor
"@medialit/cli": minor
"@medialit/models": minor
---

A seal can keep an image exactly as uploaded. Seal with `processing: { useWebP: false }` and a JPEG or PNG keeps its bytes, `sha256`, `mimeType` and `size` even when the app converts images to WebP; it still gets a thumbnail. Only the original is stored. `processing: { useWebP: true }` converts one image in an app that has conversion off. The Node SDK's `seal()` and `replace()`, the MCP `seal_media` tool and the CLI's `upload` and `seal` (`--webp <on|off>`) accept it.
