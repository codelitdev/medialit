ALTER TABLE "media" ADD COLUMN "replaces_media_id" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "signatures" ADD COLUMN "replaces_media_id" text;