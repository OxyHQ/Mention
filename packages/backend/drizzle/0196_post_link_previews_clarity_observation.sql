-- oxy:deploy-phase=pre
-- The Clarity reference of each federated link card (`POST /v1/documents/observations`): written beside `title` and
-- `description` while both are kept, then the only thing kept once reads move to Clarity. NULL until Clarity has
-- answered for the card. A nullable add with no default is metadata-only, and the previous image never names the column.
ALTER TABLE "post_link_previews" ADD COLUMN "clarity_observation_id" text;
