---
"medialit": minor
---

`MediaLitRequestError` carries `retryAfterSeconds`, read from the response's `Retry-After` header (seconds or an HTTP date), or `null` when there is none. MediaLit sends it with `429` when an API key is rate limited and with some `503`s, so a caller can wait as long as the server asks before retrying.
