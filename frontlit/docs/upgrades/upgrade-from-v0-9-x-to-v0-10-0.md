---
title: "Upgrade from v0.9.x to v0.10.0"
description: "Sync folders with the desktop app and the CLI, and keep deleted files in a trash"
slug: upgrade-from-v0-9-x-to-v0-10-0
nav_order: 10
---

MediaLit v0.10.0 adds what sync clients need: the desktop app for Windows and Mac, and `medialit sync` in the CLI, can keep a folder in sync with your server. Two things also change for the apps you already run: deleted files go to a trash and keep using storage for 30 days, and two files can no longer be uploaded to the same path in a folder. There is no new service to run and no setting you have to add.

## What changes

- **Deleted files go to a trash.** Deleting a sealed file from the dashboard, the API, the SDK, the CLI or MCP moves it to the app's trash for 30 days. Your storage stops serving its public URL at once, but a CDN or browser can keep serving a copy it cached until that copy expires: five minutes by default for files stored by v0.10.0, and your CDN's own default for older files. Signed links to private files that were already handed out keep working until they expire. The file still counts toward storage and stays in your bucket until it is permanently deleted. See [Trash](/docs/concepts#trash).
- **Files in folders have unique paths.** A folder is a group that starts with `/`, such as `/photos`. Uploading `beach.jpg` to `/photos` when that folder already has one, ignoring case, now fails with `409`. v0.9.x stored both. Groups that don't start with `/`, such as `avatars`, work as before. See [Unique paths](/docs/concepts#unique-paths).
- **Files can be replaced, moved and renamed** without changing their `mediaId` or URL. See [Update files in place](/docs/concepts#update-files-in-place).
- **Files are stored with `Cache-Control: max-age=300`,** so a replaced file shows its new content within five minutes. Browsers and CDNs ask for files more often than before if yours used a longer default. Files already in your buckets don't change.
- **Every file gets a `sha256`.** The worker reads each existing file from your bucket once to compute it. See [Content hashes](/docs/concepts#content-hashes).
- **Deleting an app deletes its files.** Earlier versions left them in your buckets; step 5 removes those.
- **New API features for sync clients**: a [changes feed](/docs/concepts#changes-feed), [conditional writes](/docs/concepts#conditional-writes) and listing by folder.

## 1. Check for uploads that reuse a name

Skip this if none of your apps upload to a group that starts with `/`.

List the paths that more than one file shares. With the bundled PostgreSQL service:

```sh
docker compose exec -T postgres psql -U medialit medialit <<'SQL'
SELECT app_id, lower(group_name) AS folder, lower(original_file_name) AS name, count(*) AS files
FROM media
WHERE temp = false AND group_name LIKE '/%'
GROUP BY 1, 2, 3
HAVING count(*) > 1
ORDER BY files DESC;
SQL
```

The upgrade keeps these files, and they keep sharing their path. But if the query finds any, the app that uploaded them reuses names, and its next upload to such a path fails with `409`. Before you upgrade, change that app to use unique file names, or a group without the leading `/`. After you upgrade, it can also [replace the existing file](/docs/concepts#update-files-in-place) instead.

## 2. Back up the database

With the bundled PostgreSQL service:

```sh
docker compose exec -T postgres pg_dump -U medialit medialit > medialit-before-0.10.0.sql
```

With your own PostgreSQL, use a `pg_dump` at least as new as the server:

```sh
pg_dump "$DATABASE_URL" -Fc -f medialit-before-0.10.0.dump
```

Your own PostgreSQL must also be version 13 or later with a `UTF8` database, because one of the migrations uses Unicode normalization.

## 3. Choose the new settings

All three are optional. To use them with Docker Compose, first update `docker-compose.yml` from the repository, because the v0.9.x file doesn't pass them to the containers. Then set them in `.env`. Without Docker Compose, set them on both the API and the worker.

| Variable                     | Default | What it does                                                                                                                                                                                  |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEDIA_TRASH_RETENTION_DAYS` | `30`    | Days a deleted file stays in the trash. Lower it if storage is tight                                                                                                                          |
| `MEDIA_CACHE_MAX_AGE`        | `300`   | Seconds browsers and CDNs may cache a file. Raise it if you never replace files                                                                                                               |
| `CLOUDFRONT_DISTRIBUTION_ID` | none    | Clears a replaced file from CloudFront at once. Your storage credentials need the `cloudfront:CreateInvalidation` permission; see [Add CloudFront CDN](/docs/self-hosting#add-cloudfront-cdn) |

## 4. Upgrade

```sh
docker compose pull
docker compose up -d
```

The `init` service runs the migrations before the API and the worker start. If you run the image without Docker Compose, run `bun apps/api/src/db/migrate.ts` with the new image first, then start the worker and the API. The migrations add indexes to the `media` table and update its rows, so with a very large library, upgrade at a quiet time: requests can wait until they finish.

The worker then starts computing hashes, at most 500 files every 5 minutes. If your storage charges for downloads, expect to pay for reading every file once. Hashing many large files can keep a job waiting for more than 10 minutes and send the `jobs_queue_lag` [alert](/docs/self-hosting#alerts). That is harmless while this query's count keeps going down:

```sh
docker compose exec postgres psql -U medialit medialit -c "SELECT count(*) FROM media WHERE uploaded AND sha256 IS NULL"
```

The count stops at the number of files that can't be read, so it may not reach 0. A `media.hash` job that fails with `NoSuchKey` means the file was already missing from your storage before the upgrade. Nothing else is affected, and you can leave it. Many missing files can also send the `jobs_failure_spike` alert. To see whether any jobs failed, and why:

```sh
docker compose exec medialit-worker bun apps/api/scripts/jobs.ts list --status failed --type media.hash
```

## 5. Remove the files of deleted apps

List the apps you deleted on earlier versions that still have files:

```sh
docker compose exec medialit-worker bun apps/api/scripts/jobs.ts purge-deleted-apps
```

If you don't need those files, add `--yes` to delete them. This can't be undone, and they don't go to the trash.

## 6. Check it worked

1. `docker compose exec medialit-worker bun apps/api/scripts/jobs.ts workers` lists a live worker.
2. Upload a file in the dashboard and delete it. It appears on the app's **Trash** page. **Restore** brings it back with the same link.

## 7. Connect the sync clients

They need v0.10.0 on the server and work with any address your browser can reach over `https://`.

- **Desktop app:** download it for Windows or Mac from the app's **Connect** tab in your dashboard. On the sign-in screen, choose **Use your own server** and enter the address of your API, such as `https://medialit.example.com`.
- **CLI:** update to `@medialit/cli` 0.7 or later, on Node.js 22.13 or later. Then run:

    ```sh
    medialit login --endpoint https://medialit.example.com
    medialit sync ./my-folder
    ```

    This syncs the whole app both ways, so a file deleted on one side is deleted on the other. Add `--dir /photos` to sync one folder of the app.

- **Phone app:** the server is ready for it, but the app for iOS and Android isn't in the app stores yet. To try it, [build it from source](https://github.com/codelitdev/medialit/tree/main/apps/mobile) and choose **Use a self-hosted server** when you sign in.

## Roll back

<Callout type="warning" title="v0.9.x doesn't know about the trash">
    After a rollback, files still in the trash show up in lists again as if nobody had deleted them. Private ones can be opened, and public ones have broken links.
</Callout>

v0.9.x works with the upgraded database, so you don't need to restore the backup. Before you go back:

1. Quit the desktop app and stop `medialit sync` on every computer. They can't sync with v0.9.x.
2. On each app's **Trash** page, restore the files you want to keep, then choose **Empty trash**. This query lists the apps that still have files there:

    ```sh
    docker compose exec postgres psql -U medialit medialit -c "SELECT app_id, count(*) FROM media WHERE trashed_at IS NOT NULL GROUP BY app_id"
    ```

Then run the v0.9.x image for the API, the worker and the dashboard, and cancel the jobs that a v0.9.x worker can't run. Otherwise they wait forever and set off the `jobs_queue_lag` alert:

```sh
for type in media.hash media.hash_backfill media.changes_prune media.trash_files media.trash_purge app.purge; do
    docker compose exec medialit-worker bun apps/api/scripts/jobs.ts cancel --type $type --yes
done
```

If you deleted an app just before rolling back, its files may stay in your buckets. Run step 5 again after your next upgrade to remove them.
