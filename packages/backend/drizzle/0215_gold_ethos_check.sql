-- oxy:deploy-phase=pre
-- EXPAND phase of the Reputation -> Ethos rename for user_settings, a hot table, so alone in its
-- file. A nullable add is metadata-only. The previous release still names the old column, so the
-- trigger keeps the two equal whichever name a writer used; 0216 copies the rows written before it.
-- The schema no longer declares the old column, which stays here until a later release drops it.
ALTER TABLE "user_settings" ADD COLUMN "appearance_gold_ethos_check" boolean;--> statement-breakpoint
CREATE FUNCTION "user_settings_sync_gold_ethos_check"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.appearance_gold_ethos_check :=
      COALESCE(NEW.appearance_gold_ethos_check, NEW.appearance_gold_reputation_check);
    NEW.appearance_gold_reputation_check := NEW.appearance_gold_ethos_check;
    RETURN NEW;
  END IF;

  IF NEW.appearance_gold_ethos_check IS DISTINCT FROM OLD.appearance_gold_ethos_check THEN
    NEW.appearance_gold_reputation_check := NEW.appearance_gold_ethos_check;
  ELSIF NEW.appearance_gold_reputation_check IS DISTINCT FROM OLD.appearance_gold_reputation_check THEN
    NEW.appearance_gold_ethos_check := NEW.appearance_gold_reputation_check;
  END IF;

  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "user_settings_sync_gold_ethos_check"
BEFORE INSERT OR UPDATE OF "appearance_gold_reputation_check", "appearance_gold_ethos_check"
ON "user_settings" FOR EACH ROW EXECUTE FUNCTION "user_settings_sync_gold_ethos_check"();
