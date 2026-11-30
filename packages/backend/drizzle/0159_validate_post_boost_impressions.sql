-- oxy:deploy-phase=pre
ALTER TABLE "post_boost_impressions" VALIDATE CONSTRAINT "post_boost_impressions_post_id_posts_id_fk";
