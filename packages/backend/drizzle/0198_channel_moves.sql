-- oxy:deploy-phase=pre
-- Where each post of a channel that moved to Allo now lives (Allo ADR 0004 §8, `db/schema/channelMoves.ts`).
-- A new, empty table: no lock on anything existing. Written and read only by
-- `scripts/moveChannelToAllo.ts` (its idempotency, what its delete pass deletes, its rollback).
CREATE TABLE "channel_moves" (
	"mention_post_id" text PRIMARY KEY NOT NULL,
	"allo_channel_handle" text NOT NULL,
	"allo_post_id" text NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL
);
