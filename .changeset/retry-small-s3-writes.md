---
"@medialit/api": patch
---

Thumbnails, video posters and converted WebP images are written to storage again when the connection drops. Before, one dropped connection could leave an upload without its thumbnail.
