---
"@medialit/api": patch
"@medialit/sync-core": patch
---

Harden uploads against process-stopping crashes and a Windows sync path escape

- The upload auth middleware now routes rejected signature/API-key promises and
  async storage-check errors to Express, and rejects a malformed signature
  (e.g. one with a NUL byte) before it reaches the database, so an
  unauthenticated `POST /media/create?signature=%00` can no longer stop the API.
- The multipart file stream and the tus hashing transform get their own error
  listeners, so a form without its closing boundary or a failed resumable write
  no longer surfaces as an uncaught exception.
- `@medialit/sync-core` rejects a backslash in a remote file name and verifies a
  resolved path stays under the sync root, closing a Windows arbitrary-file-write
  via a `..\` file name.
