-- oxy:deploy-phase=pre
-- oxy:statement-timeout=600s
-- Onboarding interests, the last per-user store (0225 has the rule and the name list, which a test keeps
-- equal to excludedUserTopicNames()). user_settings is hot, so this UPDATE is alone in its file; it
-- writes only the rows that hold an excluded interest and keeps the others in their order.
UPDATE "user_settings"
SET "interest_tags" = ARRAY(
  SELECT "x"."tag"
  FROM unnest("interest_tags") WITH ORDINALITY AS "x"("tag", "position")
  WHERE NOT COALESCE(regexp_replace(normalize(lower(btrim("x"."tag")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga']), false)
  ORDER BY "x"."position"
)
WHERE EXISTS (
  SELECT 1
  FROM unnest("interest_tags") AS "x"("tag")
  WHERE regexp_replace(normalize(lower(btrim("x"."tag")), NFKC), '^#|[ _-]+', '', 'g') = ANY (ARRAY['fitness', 'health', 'meditation', 'mentalhealth', 'nutrition', 'wellness', 'workout', 'yoga'])
);
