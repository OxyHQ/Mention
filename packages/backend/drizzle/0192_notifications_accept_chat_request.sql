-- oxy:deploy-phase=pre
-- notifications is hot, so alone in its file: its type CHECK learns `chat_request` (someone sent the
-- recipient an Allo chat message before they had a chat device), NOT VALID, validated in 0193. No
-- running image writes it.
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('like', 'reply', 'mention', 'private_mention', 'follow', 'boost', 'repost', 'quote', 'welcome', 'post', 'poke', 'collab_invite', 'collab_accepted', 'collab_declined', 'event_updated', 'event_cancelled', 'story_reply', 'story_like', 'story_reaction', 'story_mention', 'story_countdown', 'story_answer', 'story_add_yours', 'chat_request')) NOT VALID;