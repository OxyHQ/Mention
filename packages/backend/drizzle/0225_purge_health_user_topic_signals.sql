-- oxy:deploy-phase=pre
-- oxy:statement-timeout=600s
-- Health is not kept against a person (services/topics/excludedUserTopics.ts), so delete what was stored
-- before the writers stopped. A stored name is excluded when, without a leading # and without spaces,
-- underscores and hyphens, it is the slug or one of the hashtag aliases that resolve to it; that is
-- topicName's resolution for every name in the list, and a test keeps the list equal to
-- excludedUserTopicNames(). Neither table here is hot; user_settings has its own file (0226).
-- Learned per-topic weights.
DELETE FROM "user_behavior_topics"
WHERE regexp_replace(normalize(lower(btrim("topic")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga']);--> statement-breakpoint
-- Topics the person hid: keep the others, in their order.
UPDATE "user_behaviors"
SET "hidden_topics" = ARRAY(
  SELECT "x"."topic"
  FROM unnest("hidden_topics") WITH ORDINALITY AS "x"("topic", "position")
  WHERE NOT COALESCE(regexp_replace(normalize(lower(btrim("x"."topic")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga']), false)
  ORDER BY "x"."position"
)
WHERE EXISTS (
  SELECT 1
  FROM unnest("hidden_topics") AS "x"("topic")
  WHERE regexp_replace(normalize(lower(btrim("x"."topic")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga'])
);--> statement-breakpoint
-- Hashtags followed. Lists are followed through the same table and are not touched.
DELETE FROM "entity_follows"
WHERE "entity_type" = 'hashtag'
  AND regexp_replace(normalize(lower(btrim("entity_id")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga']);
