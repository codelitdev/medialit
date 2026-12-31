# @medialit/integration-tests

## 0.4.1

### Patch Changes

- 0a1ef99: Wait for the video poster to be published before checking its URL

    The video suite failed on servers with a distant bucket, where publishing takes about a second after processing settles.

## 0.4.0

### Minor Changes

- 37dc9a5: API keys can be read-only. When you create a key, choose **Read and write** or **Read only**. A read-only key can list and fetch files and read webhooks and media settings. Uploads, upload signatures, edits, deletes, settings and webhook changes get `403 insufficient_scope`, and so do MCP tools that change anything. Existing keys keep full access.

    The key list shows each key's access. `POST /api/apps/:appId/keys` takes `access`: `read` or `read_write`, the default.

## 0.3.0

### Minor Changes

- 24deeff: Webhooks for media processing. Apps can have up to 10 endpoints, managed with `POST /settings/webhooks/create`, `/get`, `/update` (URL, events, enabled, or rotate the secret), `/secret` (reveal the signing secret, which needs write access), `/delete` and `/test`, the matching MCP tools (`list_webhooks`, `create_webhook`, `update_webhook`, `delete_webhook`, `test_webhook`), `medialit webhooks …` in the CLI, the SDK's `listWebhooks`, `createWebhook`, `updateWebhook`, `revealWebhookSecret`, `deleteWebhook` and `testWebhook`, and a dashboard page that also lists recent deliveries. Listing endpoints returns only a `secretHint`; the full secret comes back from create, rotate and the reveal action.

    When a job finishing moves sealed media to `ready` or `failed`, the worker sends `media.processing.ready` or `media.processing.failed`, signed per Standard Webhooks, and retries for about 24 hours with the same `webhook-id`. Webhook URLs are checked when saved and before every delivery: production accepts `https` only, and private, internal and cloud-metadata addresses are refused (set `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` on self-hosted installs whose receivers are on their own network). Deleting an app now also deletes its webhook endpoints and cancels its queued and running jobs. No existing field changes.

    The REST rate limit (120 requests a minute per client by default) can now be set with `API_RATE_LIMIT_PER_MINUTE`. The integration tests wait out a rate limit instead of failing.

## 0.2.0

### Minor Changes

- 439c225: The MCP suite checks that `get_total_storage` and `whoami` report the storage limit set in `MEDIALIT_EXPECTED_MAX_STORAGE`, when it is set.
- 6823164: Publish the REST, MCP and CLI integration tests as `@medialit/integration-tests`, with a `synthetic` command that checks a MediaLit server end to end and can ping a heartbeat monitor.
