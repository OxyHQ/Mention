-- oxy:deploy-phase=pre
-- The Peable connected account a tip's session names, kept on the tip itself now that a creator has no account row
-- of their own. Nullable: the previous image inserts tips without it, and 0248 fills the existing ones.
ALTER TABLE "tips" ADD COLUMN "peable_account_id" text;
