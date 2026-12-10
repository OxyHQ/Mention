-- oxy:deploy-phase=pre
-- A story may share a post or a clip (`db/schema/stories.ts`): the kind `post`, the post it names
-- and where its card sits, five nullable columns; the kind and content CHECKs are widened to take it.
-- The previous image writes only `image`, `video` and `text` rows, each of which the widened CHECKs
-- still hold, and reads no `post` row before this image writes one.
--
-- LOCKS. Each ADD COLUMN is a catalog change (nullable, no default: no rewrite); each re-added CHECK
-- scans `stories` (a young, small table) under ACCESS EXCLUSIVE. Give up after one second, not the
-- migrator's three, and be retried.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
ALTER TABLE "stories" DROP CONSTRAINT "stories_kind_check";--> statement-breakpoint
ALTER TABLE "stories" DROP CONSTRAINT "stories_content_check";--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "shared_post_id" text;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "card_x" double precision;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "card_y" double precision;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "card_scale" double precision;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "card_rotation" double precision;--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_kind_check" CHECK ("stories"."kind" in ('image', 'video', 'text', 'post'));--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_content_check" CHECK (("stories"."kind" = 'text' and "stories"."text" is not null) or ("stories"."kind" in ('image', 'video') and "stories"."media_id" is not null) or ("stories"."kind" = 'post' and "stories"."shared_post_id" is not null));