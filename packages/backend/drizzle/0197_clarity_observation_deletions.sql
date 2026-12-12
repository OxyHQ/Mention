-- oxy:deploy-phase=pre
-- The Clarity observations Mention no longer holds (a federated card whose post was deleted, or one an edit replaced),
-- queued in the transaction that removed the card and drained by ClarityObservationDeletionJob. A new, empty table
-- the previous image never names.
CREATE TABLE "clarity_observation_deletions" (
	"observation_id" text PRIMARY KEY NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
