---
"medialit": minor
---

The Node SDK throws a `MediaLitRequestError` when the API answers with an error, with the response's HTTP `status`, so a caller can tell a missing file (`404`) from a server failure without matching messages. Every method now throws it, `PreconditionFailedError` and `CursorExpiredError` extend it, and a failed response whose body isn't JSON no longer throws a `SyntaxError`. A failure's message is the API's `error`, or its `message` when there is no `error`.
