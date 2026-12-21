DROP INDEX "media_app_path_lookup_idx";--> statement-breakpoint
DROP INDEX "media_app_unique_path_idx";--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "trashed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "media_app_trashed_idx" ON "media" USING btree ("app_id","trashed_at") WHERE "media"."trashed_at" is not null;--> statement-breakpoint
CREATE INDEX "media_app_path_lookup_idx" ON "media" USING btree ("app_id",lower("group_name"),lower("original_file_name")) WHERE "media"."temp" = false and "media"."trashed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "media_app_unique_path_idx" ON "media" USING btree ("app_id",lower("group_name"),lower("original_file_name")) WHERE "media"."unique_path" = true and "media"."temp" = false and "media"."trashed_at" is null;--> statement-breakpoint
-- The changes feed (issue #320): moving media to the trash is a delete, and
-- restoring it an upsert. Trashed media never shows in the feed, so deleting
-- it for good writes no second tombstone.
CREATE OR REPLACE FUNCTION "media_record_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	next_seq bigint;
BEGIN
	IF TG_OP = 'UPDATE' AND NOT OLD."temp" THEN
		IF OLD."trashed_at" IS NOT NULL AND NEW."trashed_at" IS NOT NULL THEN
			RETURN NEW;
		END IF;
		IF NEW."temp" OR (OLD."trashed_at" IS NULL AND NEW."trashed_at" IS NOT NULL) THEN
			IF OLD."trashed_at" IS NULL THEN
				PERFORM "media_record_tombstone"(OLD);
			END IF;
			RETURN NEW;
		END IF;
		IF OLD."trashed_at" IS NULL AND (NEW."file_name", NEW."original_file_name", NEW."mime_type",
			NEW."size", NEW."thumbnail_generated", NEW."access_control",
			NEW."group_name", NEW."caption", NEW."sha256", NEW."unique_path",
			NEW."app_id", NEW."media_id", NEW."version")
			IS NOT DISTINCT FROM
			(OLD."file_name", OLD."original_file_name", OLD."mime_type",
			OLD."size", OLD."thumbnail_generated", OLD."access_control",
			OLD."group_name", OLD."caption", OLD."sha256", OLD."unique_path",
			OLD."app_id", OLD."media_id", OLD."version") THEN
			RETURN NEW;
		END IF;
		-- A feed filtered to a folder sees the media leave the old path.
		IF OLD."trashed_at" IS NULL AND (NEW."group_name", NEW."original_file_name", NEW."app_id", NEW."media_id")
			IS DISTINCT FROM
			(OLD."group_name", OLD."original_file_name", OLD."app_id", OLD."media_id") THEN
			PERFORM "media_record_tombstone"(OLD);
		END IF;
	END IF;
	IF NEW."temp" OR NEW."trashed_at" IS NOT NULL THEN
		RETURN NEW;
	END IF;
	next_seq := "media_next_change_seq"(NEW."app_id");
	IF next_seq IS NOT NULL THEN
		NEW."change_seq" := next_seq;
		IF TG_OP = 'UPDATE' THEN
			NEW."updated_at" := now();
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "media_record_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NOT OLD."temp" AND OLD."trashed_at" IS NULL THEN
		PERFORM "media_record_tombstone"(OLD);
	END IF;
	RETURN OLD;
END;
$$;
