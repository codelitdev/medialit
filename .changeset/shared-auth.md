---
"@medialit/cli": patch
---

Move login, token refresh and logout into a shared sign-in package that the desktop client will also use. `medialit login`, `logout` and `whoami` work as before, and logins saved by earlier versions keep working.
