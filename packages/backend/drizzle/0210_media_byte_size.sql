-- oxy:deploy-phase=pre
-- A film's original passes 2 GiB and size_bytes is 32-bit, so the whole media write failed. post_media has millions of
-- rows: changing its type would rewrite it under an exclusive lock, so the size moves to a new nullable byte_size
-- (metadata-only; checks NOT VALID, validated in 0211; backfillMediaByteSize copies the old values).
-- The report-evidence table holds a handful of rows and is widened in place.
ALTER TABLE "moderation_report_evidence_files" ALTER COLUMN "size_bytes" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "post_media" ADD COLUMN "byte_size" bigint;--> statement-breakpoint
ALTER TABLE "post_variant_media" ADD COLUMN "byte_size" bigint;--> statement-breakpoint
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_byte_size_check" CHECK ("post_media"."byte_size" is null or "post_media"."byte_size" > 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "post_variant_media" ADD CONSTRAINT "post_variant_media_byte_size_check" CHECK ("post_variant_media"."byte_size" is null or "post_variant_media"."byte_size" > 0) NOT VALID;
