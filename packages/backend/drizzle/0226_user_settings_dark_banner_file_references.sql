-- oxy:deploy-phase=pre
-- The dark banner (`profile_header_image_dark`, 0225) is a use of its file, as the light banner is
-- (0077): marked under the same `profile_banner` entity, the account, so a file used as both banners
-- is one pair. user_settings is a hot table, so the trigger swap is alone in its file; `CREATE OR
-- REPLACE TRIGGER` takes SHARE ROW EXCLUSIVE and never leaves the table without its trigger.
CREATE OR REPLACE FUNCTION "user_settings_file_references"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM mention_mark_file_reference(OLD.profile_header_image, 'profile_banner', OLD.oxy_user_id);
    PERFORM mention_mark_file_reference(OLD.profile_header_image_dark, 'profile_banner', OLD.oxy_user_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM mention_mark_file_reference(NEW.profile_header_image, 'profile_banner', NEW.oxy_user_id);
    PERFORM mention_mark_file_reference(NEW.profile_header_image_dark, 'profile_banner', NEW.oxy_user_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "user_settings_file_references_update"
AFTER UPDATE OF "profile_header_image", "profile_header_image_dark", "oxy_user_id" ON "user_settings"
FOR EACH ROW
WHEN ((OLD.profile_header_image, OLD.profile_header_image_dark, OLD.oxy_user_id) IS DISTINCT FROM (NEW.profile_header_image, NEW.profile_header_image_dark, NEW.oxy_user_id))
EXECUTE FUNCTION "user_settings_file_references"();
