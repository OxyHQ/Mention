-- oxy:deploy-phase=pre
-- `post_media` is hot, so these are alone in their file. They keep
-- `post_engagement_ranks.has_video` (0155) in step with a post's video media,
-- inside the writing transaction.
--
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `post_media` until commit: it waits
-- for in-flight writes and holds new ones for the few milliseconds the catalog
-- change takes, under the migrator's 3 s lock_timeout (a lost race is retried).
--
-- Only VIDEO rows fire them: a non-video row can neither make a post a video nor
-- stop it being one, so images, GIFs and their edits cost nothing here.
--  - INSERT of a video row; DELETE of one.
--  - UPDATE OF post_id or type, when one of them really changed and the row is a
--    video before or after (both posts are recomputed).
--  - TRUNCATE clears every flag.
-- The function locks the post's `posts` row FOR SHARE before it recomputes (see
-- 0155 for why), and does nothing for a post that has no side row.
CREATE TRIGGER "post_media_engagement_rank_video_insert"
AFTER INSERT ON "post_media"
FOR EACH ROW
WHEN (NEW.type = 'video')
EXECUTE FUNCTION "post_engagement_ranks_media_sync"();
--> statement-breakpoint
CREATE TRIGGER "post_media_engagement_rank_video_update"
AFTER UPDATE OF "post_id", "type" ON "post_media"
FOR EACH ROW
WHEN (
  (OLD.post_id, OLD.type) IS DISTINCT FROM (NEW.post_id, NEW.type)
  AND (OLD.type = 'video' OR NEW.type = 'video')
)
EXECUTE FUNCTION "post_engagement_ranks_media_sync"();
--> statement-breakpoint
CREATE TRIGGER "post_media_engagement_rank_video_delete"
AFTER DELETE ON "post_media"
FOR EACH ROW
WHEN (OLD.type = 'video')
EXECUTE FUNCTION "post_engagement_ranks_media_sync"();
--> statement-breakpoint
CREATE TRIGGER "post_media_engagement_rank_video_truncate"
AFTER TRUNCATE ON "post_media"
FOR EACH STATEMENT
EXECUTE FUNCTION "post_engagement_ranks_media_truncate"();
