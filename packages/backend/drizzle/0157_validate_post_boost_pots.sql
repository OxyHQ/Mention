-- oxy:deploy-phase=pre
ALTER TABLE "post_boost_contributions" VALIDATE CONSTRAINT "post_boost_contributions_post_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "post_boost_pots" VALIDATE CONSTRAINT "post_boost_pots_post_id_posts_id_fk";
