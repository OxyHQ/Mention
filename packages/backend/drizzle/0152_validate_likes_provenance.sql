-- oxy:deploy-phase=pre
-- Validates the check 0151 added NOT VALID, alone in its file: SHARE UPDATE
-- EXCLUSIVE, so reads and writes of `likes` keep going while it scans the table.
-- oxy:statement-timeout=600s
ALTER TABLE "likes" VALIDATE CONSTRAINT "likes_provenance_check";
