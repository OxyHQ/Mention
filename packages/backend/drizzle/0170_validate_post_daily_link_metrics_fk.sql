-- oxy:deploy-phase=pre
ALTER TABLE "post_daily_link_metrics" VALIDATE CONSTRAINT "post_daily_link_metrics_post_id_posts_id_fk";
