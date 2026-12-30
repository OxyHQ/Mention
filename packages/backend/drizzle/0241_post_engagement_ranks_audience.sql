-- oxy:deploy-phase=pre
-- `post_engagement_ranks.languages` follows `posts.audience_languages` (0239).
--
-- The column is what the reader-language predicate (`feedLanguage.ts`) tests,
-- so it changes with that predicate:
--  - an untargeted post (`audience_languages IS NULL`, every post before this
--    release) keeps its classification languages followed by its translated
--    ones, exactly as before;
--  - a targeted post stores its audience, and `{*}` when that audience names
--    `zxx` or `und` (shown to everyone). Its classification and translated
--    languages are deliberately left out: a targeted post is shown by its
--    audience alone, never because a machine translated it.
-- `*` is no language tag, so only the reader list `readerLanguageKeys` builds
-- (the reader's languages plus `*`) matches it.
--
-- Nothing is copied: no post has an audience yet, so every stored row already
-- holds what the new function would write. `backfillPostEngagementRanks`
-- `--mode=verify` states the same expression.
--
-- CREATE OR REPLACE FUNCTION takes no lock on `posts`. CREATE OR REPLACE TRIGGER
-- takes SHARE ROW EXCLUSIVE on `posts` for the catalog change, under the
-- migrator's 3 s lock_timeout, which is why it is alone in this file (as 0147).
-- The trigger now also fires when `audience_languages` really changes for a
-- listed post.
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
    new_languages := CASE
      WHEN NEW.audience_languages IS NULL
        THEN coalesce(NEW.classification_languages, '{}') || coalesce(NEW.translated_languages, '{}')
      WHEN NEW.audience_languages && ARRAY['zxx', 'und']::text[] THEN ARRAY['*']::text[]
      ELSE NEW.audience_languages
    END;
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
CREATE OR REPLACE TRIGGER "posts_engagement_rank_update"
AFTER UPDATE OF "id", "visibility", "status", "created_at", "is_reply", "classification_languages", "translated_languages", "audience_languages", "stats_likes_count", "stats_reposts_count", "stats_federated_reposts_count", "stats_comments_count" ON "posts"
FOR EACH ROW
WHEN (
  (OLD.id, OLD.visibility, OLD.status, OLD.created_at, OLD.is_reply,
    OLD.classification_languages, OLD.translated_languages, OLD.audience_languages,
    post_engagement_rank(OLD.stats_likes_count, OLD.stats_reposts_count,
      OLD.stats_federated_reposts_count, OLD.stats_comments_count))
  IS DISTINCT FROM
  (NEW.id, NEW.visibility, NEW.status, NEW.created_at, NEW.is_reply,
    NEW.classification_languages, NEW.translated_languages, NEW.audience_languages,
    post_engagement_rank(NEW.stats_likes_count, NEW.stats_reposts_count,
      NEW.stats_federated_reposts_count, NEW.stats_comments_count))
  AND (
    (OLD.visibility = 'public' AND OLD.status = 'published'
      AND post_engagement_rank(OLD.stats_likes_count, OLD.stats_reposts_count,
        OLD.stats_federated_reposts_count, OLD.stats_comments_count) <> 0)
    OR (NEW.visibility = 'public' AND NEW.status = 'published'
      AND post_engagement_rank(NEW.stats_likes_count, NEW.stats_reposts_count,
        NEW.stats_federated_reposts_count, NEW.stats_comments_count) <> 0)
  )
)
EXECUTE FUNCTION "post_engagement_ranks_sync"();
