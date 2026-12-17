---
title: "Move from the bundled MinIO to RustFS"
description: "Copy your files from the MinIO that docker-compose.yml used to bundle into RustFS"
slug: move-from-minio-to-rustfs
nav_order: 5
---

The Docker Compose setup used to store files in a bundled MinIO. MinIO no longer publishes images, so `docker-compose.yml` now bundles [RustFS](https://rustfs.com), an S3-compatible storage server, at a pinned version that MediaLit's integration tests run against. Read this if you run MediaLit with an older copy of `docker-compose.yml`.

Nothing moves on its own. Your files stay in the `medialit-minio-data` volume until you copy them, and the new setup starts with empty buckets in a new volume, `medialit-storage-data`. If you start the new `docker-compose.yml` without copying, the dashboard lists your files but their links fail.

This guide is only for the bundled storage. If `docker-compose.yml` points MediaLit at AWS S3, Cloudflare R2 or a storage server you run yourself, nothing changes for you: take the new file and keep your storage settings.

## What changes

- **The storage service is `storage`**, from the `rustfs/rustfs` image. A one-off `storage-init` service creates the `medialit` and `medialit-public` buckets, makes the public one readable by anyone, and sets a CORS rule on both so that HLS plays in every browser.
- **The credentials are `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY`** in `.env`, in place of `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD`.
- **Files live in the `medialit-storage-data` volume.**
- **`AUTH_COOKIE_DOMAIN` is required** in `.env`, and the dashboard now gets `WEB_ORIGIN`, so signing in to the dashboard works.
- **Caddy forwards `S3_SITE_ADDRESS` to `storage`.** File links keep their addresses, so links you saved keep working once the files are copied.

## 1. Back up the database

```sh
docker compose exec -T postgres pg_dump -U medialit medialit > medialit-before-rustfs.sql
```

## 2. Stop MediaLit

With your current `docker-compose.yml`:

```sh
docker compose down
```

This keeps the volumes, your files included. Do not add `-v`.

## 3. Take the new files

Replace `docker-compose.yml` and `Caddyfile` with the ones from the [MediaLit repository](https://github.com/codelitdev/medialit). Copy any changes you made to the old files, such as removing `mailpit` or `https://` storage URLs.

In `.env`, add `AUTH_COOKIE_DOMAIN`, the domain your API and dashboard hostnames share, for example `medialit.example.com`. Older copies of `docker-compose.yml` didn't pass it, so signing in to the dashboard went back to the sign-in page.

Then rename `MINIO_ROOT_USER` to `STORAGE_ACCESS_KEY` and `MINIO_ROOT_PASSWORD` to `STORAGE_SECRET_KEY`. Keeping the values is fine. The copy in step 5 needs both pairs in the shell:

```sh
export OLD_USER='the old MINIO_ROOT_USER'
export OLD_PASSWORD='the old MINIO_ROOT_PASSWORD'
export STORAGE_ACCESS_KEY='the STORAGE_ACCESS_KEY from .env'
export STORAGE_SECRET_KEY='the STORAGE_SECRET_KEY from .env'
```

## 4. Start RustFS

```sh
docker compose up -d --wait storage
docker compose run --rm storage-init
```

## 5. Copy the files

Start the old MinIO again on its volume, next to RustFS. Volume and network names start with the Compose project name, which is the directory's name unless you set `COMPOSE_PROJECT_NAME`:

```sh
project=$(docker compose config | sed -n 's/^name: //p')

docker run -d --name medialit-old-minio \
  --network "${project}_default" \
  -v "${project}_medialit-minio-data:/data" \
  -e MINIO_ROOT_USER="$OLD_USER" -e MINIO_ROOT_PASSWORD="$OLD_PASSWORD" \
  cgr.dev/chainguard/minio:latest server /data
```

Copy both buckets with `mc mirror --preserve`, which keeps each file's content type, cache settings and tags:

```sh
docker run --rm --network "${project}_default" \
  -e OLD_USER -e OLD_PASSWORD -e STORAGE_ACCESS_KEY -e STORAGE_SECRET_KEY \
  --entrypoint /bin/sh cgr.dev/chainguard/minio:latest -ec '
    mc alias set old http://medialit-old-minio:9000 "$OLD_USER" "$OLD_PASSWORD"
    until mc ready old; do sleep 1; done
    mc alias set new http://storage:9000 "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY"
    for bucket in medialit medialit-public; do
      mc mirror --preserve "old/$bucket" "new/$bucket"
    done
    mc du old/medialit old/medialit-public new/medialit new/medialit-public'
```

The last command prints the size and object count of each bucket. The counts and sizes of `new/` should match `old/`. If the copy stops, run the command again: it copies only what is missing.

Then stop the old MinIO:

```sh
docker rm -f medialit-old-minio
```

## 6. Start MediaLit

```sh
docker compose up -d
```

Open a few files from the dashboard, including private ones, and play a video. Keep the `${project}_medialit-minio-data` volume until you're sure nothing is missing, then remove it with `docker volume rm`.

## Stay on MinIO for now

To keep MinIO, keep your old `docker-compose.yml`, `Caddyfile` and `.env`. Newer MediaLit images work with it: the API and worker talk plain S3 to whatever `CLOUD_ENDPOINT` points at.
