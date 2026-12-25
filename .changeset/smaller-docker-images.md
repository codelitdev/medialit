---
"@medialit/api": patch
"@medialit/web": patch
---

Make the Docker images much smaller

The API image is about 75% smaller, and the web and transcription images about 60%. The images no longer include a package manager or the usual command line tools, only a basic shell. Commands such as `bun apps/api/scripts/jobs.ts` work as before.
