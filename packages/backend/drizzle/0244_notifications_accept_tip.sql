-- oxy:deploy-phase=pre
-- notifications is hot, so alone in its file: its type CHECK learns `tip` (someone tipped the recipient in
-- FairCoin) and its entity CHECK learns `tip` (the tip's id), NOT VALID, validated in 0245.
-- No running image writes either.
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_entity_type_check";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('like', 'reply', 'mention', 'private_mention', 'follow', 'boost', 'repost', 'quote', 'welcome', 'post', 'poke', 'collab_invite', 'collab_accepted', 'collab_declined', 'event_updated', 'event_cancelled', 'story_reply', 'story_like', 'story_reaction', 'story_mention', 'story_countdown', 'story_answer', 'story_add_yours', 'chat_request', 'moderation', 'tip')) NOT VALID;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_entity_type_check" CHECK ("notifications"."entity_type" in ('post', 'reply', 'profile', 'story', 'statement', 'tip')) NOT VALID;
