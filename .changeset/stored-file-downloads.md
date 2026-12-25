---
"@medialit/api": minor
---

Opening the URL of an HTML, SVG or other XML file now downloads it instead of showing it as a page. An SVG still works as the `src` of an `<img>`. Files uploaded before this version keep the old behavior until they are replaced.

The dashboard API now accepts changes only from the dashboard's own origin (`WEB_ORIGIN`), the API's, and those in `AUTH_TRUSTED_ORIGINS`.

Self-hosting with Docker Compose: take the new `Caddyfile` too. It stops scripts and forms in the files it serves, including older ones. With CloudFront or another proxy, add the header yourself: see [Block scripts in uploaded files](https://medialit.cloud/docs/self-hosting#block-scripts-in-uploaded-files).
