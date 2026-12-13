---
"@medialit/desktop": patch
"@medialit/auth": patch
---

The desktop app shows the signed-in email even when the sign-in didn't carry one: it asks the server once and keeps the answer. Without an email it says which server you're signed in to instead of "you".
