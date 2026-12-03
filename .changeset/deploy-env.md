---
"@medialit/api": patch
"@medialit/web": patch
---

Logs, errors and browser telemetry report `DEPLOY_ENV` as their environment, falling back to `NODE_ENV`, so QA and production can be told apart in PostHog.
