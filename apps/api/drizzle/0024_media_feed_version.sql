-- The changes feed returns each media's version (issue #309), so a new
-- version gives the media a new place in the feed, even when a replacement
-- has the same bytes and details as before.
CREATE OR REPLACE FUNCTION "media_record_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	next_seq bigint;
BEGIN
	IF TG_OP = 'UPDATE' AND NOT OLD."temp" THEN
		IF NEW."temp" THEN
			PERFORM "media_record_tombstone"(OLD);
			RETURN NEW;
		END IF;
		IF (NEW."file_name", NEW."original_file_name", NEW."mime_type",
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
		IF (NEW."group_name", NEW."original_file_name", NEW."app_id", NEW."media_id")
			IS DISTINCT FROM
			(OLD."group_name", OLD."original_file_name", OLD."app_id", OLD."media_id") THEN
			PERFORM "media_record_tombstone"(OLD);
		END IF;
	END IF;
	IF NEW."temp" THEN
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
