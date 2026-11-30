-- oxy:deploy-phase=pre
-- `post_engagement_ranks.has_video`: the video lane's prefilter (#2119 follow-up).
--
-- Why: on production (2026-11-30) the video lane on the side table walked every
-- ranked post and paid a `posts` primary-key lookup and a `post_media` probe for
-- each, to keep the few percent that are videos (no language: 10,388 buffers
-- against 4,074 on `posts_engagement_rank_idx`; Finnish: a sequential scan of the
-- whole table and 269,201 buffers). With this flag the video lane reads only
-- video candidates, through a partial index `WHERE has_video`. That index is NOT
-- in this release: it is built CONCURRENTLY out of band once `MODE=video` has
-- set the flag (a partial index cannot name a column before it exists, and the
-- backfill's updates stay HOT while nothing indexes the column), then recorded
-- by its own migration (#2244's guard). The video lane does not read the side
-- table until then.
--
-- WHAT IT MEANS. `has_video` is true when the post has a `post_media` row of type
-- `video`. It is a PREFILTER: the lane still states its whole media condition
-- (duration, size, orientation, withheld) over `posts`, so the flag only has to
-- be true for every post that condition can accept. A stale `true` costs one
-- wasted candidate; a stale `false` would drop a post, which the writers below
-- prevent and `backfillPostEngagementRanks MODE=verify` checks.
--
-- WHO KEEPS IT.
--  - The `posts` triggers compute it only when they INSERT a side row (a post's
--    first engagement, or its return to the listed set). The UPDATE that every
--    like runs leaves it alone, so a like pays nothing more.
--  - The `post_media` triggers (0161) recompute it for the post whose video media
--    changed. They first take FOR SHARE on that `posts` row. A post's first
--    engagement holds that row's lock while its trigger inserts the side row, so
--    either the media writer waits and then finds the side row, or the first
--    like waits and then sees the committed media: neither can leave `false`
--    behind a video (READ COMMITTED takes a fresh snapshot per statement).
--
-- ADD COLUMN with a constant default rewrites nothing; it takes ACCESS EXCLUSIVE
-- on `post_engagement_ranks` for the catalog change, under the migrator's 3 s
-- lock_timeout. Existing rows read `false` until
-- `backfillPostEngagementRanks MODE=video` sets them; the video lane stays off
-- the side table (`ENGAGEMENT_RANK_TABLE_LANES`) until that has run and verified.
-- CREATE OR REPLACE FUNCTION takes no lock on `posts`.
ALTER TABLE "post_engagement_ranks" ADD COLUMN "has_video" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "post_engagement_ranks_sync"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  new_rank double precision;
  new_languages text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM post_engagement_ranks WHERE post_id = OLD.id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.id IS DISTINCT FROM NEW.id THEN
    DELETE FROM post_engagement_ranks WHERE post_id = OLD.id;
  END IF;
  new_rank := post_engagement_rank(
    NEW.stats_likes_count, NEW.stats_reposts_count,
    NEW.stats_federated_reposts_count, NEW.stats_comments_count);
  IF NEW.visibility = 'public' AND NEW.status = 'published' AND new_rank <> 0 THEN
    new_languages := coalesce(NEW.classification_languages, '{}') || coalesce(NEW.translated_languages, '{}');
    UPDATE post_engagement_ranks
      SET engagement_rank = new_rank, created_at = NEW.created_at,
          is_reply = NEW.is_reply, languages = new_languages
      WHERE post_id = NEW.id;
    IF NOT FOUND THEN
      INSERT INTO post_engagement_ranks (post_id, engagement_rank, created_at, is_reply, languages, has_video)
        VALUES (NEW.id, new_rank, NEW.created_at, NEW.is_reply, new_languages,
          EXISTS (SELECT 1 FROM post_media m WHERE m.post_id = NEW.id AND m.type = 'video'))
        ON CONFLICT (post_id) DO UPDATE
          SET engagement_rank = EXCLUDED.engagement_rank, created_at = EXCLUDED.created_at,
              is_reply = EXCLUDED.is_reply, languages = EXCLUDED.languages,
              has_video = post_engagement_ranks.has_video OR EXCLUDED.has_video;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    DELETE FROM post_engagement_ranks WHERE post_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "post_engagement_ranks_media_sync"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected text;
BEGIN
  FOR affected IN
    SELECT DISTINCT post_id FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN OLD.post_id END,
      CASE WHEN TG_OP <> 'DELETE' THEN NEW.post_id END
    ]) AS changed(post_id)
    WHERE post_id IS NOT NULL
  LOOP
    -- Serialise with a first engagement of this post (see the header).
    PERFORM 1 FROM posts WHERE id = affected FOR SHARE;
    UPDATE post_engagement_ranks r
      SET has_video = v.has_video
      FROM (SELECT EXISTS (
        SELECT 1 FROM post_media m WHERE m.post_id = affected AND m.type = 'video'
      ) AS has_video) v
      WHERE r.post_id = affected AND r.has_video IS DISTINCT FROM v.has_video;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "post_engagement_ranks_media_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE post_engagement_ranks SET has_video = false WHERE has_video;
  RETURN NULL;
END;
$$;
