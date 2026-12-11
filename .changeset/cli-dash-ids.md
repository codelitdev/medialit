---
"@medialit/cli": patch
---

The CLI accepts file IDs that start with `-`, for example `medialit get -P4v…` and `medialit upload new.png --replace -P4v…`. Before, it read such an ID as an option and failed with "Unknown option" or "argument is ambiguous".
