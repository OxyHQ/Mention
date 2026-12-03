-- oxy:deploy-phase=pre
ALTER TABLE "post_boost_contributions" ADD COLUMN "checkout_context" jsonb;