---
"@medialit/api": minor
"@medialit/web": minor
"@medialit/models": minor
"@medialit/integration-tests": minor
---

API keys can be read-only. When you create a key, choose **Read and write** or **Read only**. A read-only key can list and fetch files and read webhooks and media settings. Uploads, upload signatures, edits, deletes, settings and webhook changes get `403 insufficient_scope`, and so do MCP tools that change anything. Existing keys keep full access.

The key list shows each key's access. `POST /api/apps/:appId/keys` takes `access`: `read` or `read_write`, the default.
