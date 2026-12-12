-- From now on, a file in a folder group (one starting with /, such as
-- /photos) always holds a unique path. This gives one to the sealed files
-- already in folder groups that were uploaded without uniquePath, when no
-- other sealed file in the app shares their path, ignoring case, and their
-- folder and name are ones a unique path accepts (media-path.ts). Files that
-- share a path keep sharing it until one is renamed, moved or deleted.
UPDATE "media" AS m
SET "unique_path" = true
FROM (
	SELECT "id",
		count(*) OVER (
			PARTITION BY "app_id", lower("group_name"), lower("original_file_name")
		) AS "sharing"
	FROM "media"
	WHERE "temp" = false AND "trashed_at" IS NULL
) AS c
WHERE c."id" = m."id"
	AND c."sharing" = 1
	AND m."unique_path" = false
	AND m."temp" = false
	AND m."trashed_at" IS NULL
	AND m."uploaded" = true
	-- A tidy folder: a leading slash, no trailing or repeated one, no backslash.
	AND m."group_name" ~ '^/'
	AND (m."group_name" = '/' OR m."group_name" !~ '(//|/$|\\)')
	-- Folders and names every client can write.
	AND m."group_name" !~ '[<>:"|?*\x01-\x1f\x7f]'
	AND m."group_name" !~ '(^|/)\.{1,2}(/|$)'
	AND m."group_name" !~ '[ .](/|$)'
	AND m."group_name" !~ '[^/]{255}[^/]'
	AND m."original_file_name" <> ''
	AND m."original_file_name" !~ '[/\\<>:"|?*\x01-\x1f\x7f]'
	AND m."original_file_name" !~ '[ .]$'
	AND char_length(m."original_file_name") <= 255
	AND m."group_name" IS NFC NORMALIZED
	AND m."original_file_name" IS NFC NORMALIZED
	AND char_length(m."group_name") + 1 + char_length(m."original_file_name") <= 1024;
