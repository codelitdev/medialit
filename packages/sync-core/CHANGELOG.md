# @medialit/sync-core

## 0.1.5

### Patch Changes

- 6798d5a: Harden uploads against process-stopping crashes and a Windows sync path escape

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

## 0.1.4

### Patch Changes

- Updated dependencies [bc5ebed]
    - @medialit/uploader@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies [5836407]
    - @medialit/uploader@0.4.2

## 0.1.2

### Patch Changes

- Updated dependencies [8cc804f]
    - @medialit/uploader@0.4.1

## 0.1.1

### Patch Changes

- Updated dependencies [b273134]
- Updated dependencies [c0513ec]
- Updated dependencies [96d1cdc]
- Updated dependencies [b131678]
    - @medialit/uploader@0.4.0
