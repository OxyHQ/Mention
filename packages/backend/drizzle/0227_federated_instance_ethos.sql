-- oxy:deploy-phase=pre
-- A new table: additive, so it is safe while the previous image serves. Nothing reads it before the job writes it.
CREATE TABLE "federated_instance_ethos" (
	"domain" text PRIMARY KEY NOT NULL,
	"sample_posts" integer NOT NULL,
	"ruled_posts" integer NOT NULL,
	"weight" double precision NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "federated_instance_ethos_counts_check" CHECK ("federated_instance_ethos"."sample_posts" > 0 and "federated_instance_ethos"."ruled_posts" >= 0),
	CONSTRAINT "federated_instance_ethos_weight_check" CHECK ("federated_instance_ethos"."weight" > 0 and "federated_instance_ethos"."weight" <= 1)
);
