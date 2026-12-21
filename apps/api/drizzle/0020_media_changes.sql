CREATE TABLE "media_change_counters" (
	"app_id" text PRIMARY KEY NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"pruned_seq" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_tombstones" (
	"app_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"media_id" text NOT NULL,
	"group_name" text,
	"original_file_name" text NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_tombstones_app_id_seq_pk" PRIMARY KEY("app_id","seq")
);
--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "change_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "media_change_counters" ADD CONSTRAINT "media_change_counters_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tombstones" ADD CONSTRAINT "media_tombstones_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_tombstones_deleted_at_idx" ON "media_tombstones" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "media_app_change_seq_idx" ON "media" USING btree ("app_id","change_seq","media_id") WHERE "media"."temp" = false;--> statement-breakpoint
-- The changes feed (issue #307). The next sequence number in an app's feed,
-- or null when the app is being deleted along with its media. Incrementing
-- the counter locks its row until commit, so the app's changes get numbers
-- in commit order and a reader never skips one that commits late.
CREATE FUNCTION "media_next_change_seq"(target_app_id text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
	next_seq bigint;
BEGIN
	IF NOT EXISTS (SELECT 1 FROM "apps" WHERE "id" = target_app_id) THEN
		RETURN NULL;
	END IF;
	INSERT INTO "media_change_counters" AS c ("app_id", "last_seq")
		VALUES (target_app_id, 1)
		ON CONFLICT ("app_id") DO UPDATE SET "last_seq" = c."last_seq" + 1
		RETURNING c."last_seq" INTO next_seq;
	RETURN next_seq;
END;
$$;
--> statement-breakpoint
-- Records that sealed media left a path: deleted, unsealed, or moved.
CREATE FUNCTION "media_record_tombstone"(gone "media") RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	next_seq bigint := "media_next_change_seq"(gone."app_id");
BEGIN
	IF next_seq IS NULL THEN
		RETURN;
	END IF;
	INSERT INTO "media_tombstones"
		("app_id", "seq", "media_id", "group_name", "original_file_name", "deleted_at")
		VALUES (gone."app_id", next_seq, gone."media_id", gone."group_name",
			gone."original_file_name", clock_timestamp());
END;
$$;
--> statement-breakpoint
-- Gives sealed media a new place in the feed when a field the feed returns
-- changes. Unsealed media isn't in the feed.
CREATE FUNCTION "media_record_change"() RETURNS trigger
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
			NEW."app_id", NEW."media_id")
			IS NOT DISTINCT FROM
			(OLD."file_name", OLD."original_file_name", OLD."mime_type",
			OLD."size", OLD."thumbnail_generated", OLD."access_control",
			OLD."group_name", OLD."caption", OLD."sha256", OLD."unique_path",
			OLD."app_id", OLD."media_id") THEN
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
--> statement-breakpoint
CREATE FUNCTION "media_record_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NOT OLD."temp" THEN
		PERFORM "media_record_tombstone"(OLD);
	END IF;
	RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "media_record_change" BEFORE INSERT OR UPDATE ON "media"
	FOR EACH ROW EXECUTE FUNCTION "media_record_change"();
--> statement-breakpoint
CREATE TRIGGER "media_record_delete" AFTER DELETE ON "media"
	FOR EACH ROW EXECUTE FUNCTION "media_record_delete"();
