ALTER TABLE "media" ADD COLUMN "sha256" text;--> statement-breakpoint
CREATE INDEX "media_app_sha256_idx" ON "media" USING btree ("app_id","sha256");