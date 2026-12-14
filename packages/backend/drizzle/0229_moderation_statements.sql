-- oxy:deploy-phase=pre
-- Statements of reasons (DSA art. 17): the tables Mention keeps them in until Oxy has them, the outbox's
-- `statement.deliver` kind and its `payload_statement_id` (the FK NOT VALID, validated in 0231), and the
-- report vocabulary's `copyright` (a legal route of its own; no jury reviews it). `reports` and
-- `moderation_outbox` are small; `notifications` is hot and changes alone in 0230.
CREATE TABLE "moderation_statement_events" (
	"id" text PRIMARY KEY NOT NULL,
	"statement_id" text NOT NULL,
	"type" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"sequence" bigint GENERATED ALWAYS AS IDENTITY (sequence name "moderation_statement_events_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "moderation_statement_events_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "moderation_statement_events_type_check" CHECK ("moderation_statement_events"."type" in ('contest_opened', 'contest_decided', 'restriction_lifted'))
);
--> statement-breakpoint
CREATE TABLE "moderation_statements" (
	"id" text PRIMARY KEY NOT NULL,
	"idempotency_key" text NOT NULL,
	"subject_oxy_user_id" text NOT NULL,
	"restriction_type" text NOT NULL,
	"action" text NOT NULL,
	"decision_id" text NOT NULL,
	"decision_revision" integer NOT NULL,
	"case_id" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"enforcement_id" text,
	"request" jsonb NOT NULL,
	"oxy_statement_id" text,
	"oxy_reference" text,
	"delivered_at" timestamp with time zone,
	"delivery_error" text,
	"lifted_at" timestamp with time zone,
	"appeal_status" text,
	"appeal_id" text,
	"appeal_opened_revision" integer,
	"appeal_filed_at" timestamp with time zone,
	"appeal_decided_at" timestamp with time zone,
	"appeal_outcome" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "moderation_statements_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "moderation_statements_oxy_statement_id_key" UNIQUE("oxy_statement_id"),
	CONSTRAINT "moderation_statements_restriction_type_check" CHECK ("moderation_statements"."restriction_type" in ('content_disabled', 'content_demoted')),
	CONSTRAINT "moderation_statements_action_check" CHECK ("moderation_statements"."action" in ('restrict', 'label_sensitive')),
	CONSTRAINT "moderation_statements_appeal_status_check" CHECK ("moderation_statements"."appeal_status" is null or "moderation_statements"."appeal_status" in ('open', 'decided')),
	CONSTRAINT "moderation_statements_appeal_outcome_check" CHECK ("moderation_statements"."appeal_outcome" is null or "moderation_statements"."appeal_outcome" in ('upheld', 'overturned', 'inconclusive')),
	CONSTRAINT "moderation_statements_appeal_decided_check" CHECK (("moderation_statements"."appeal_status" = 'decided') = ("moderation_statements"."appeal_outcome" is not null and "moderation_statements"."appeal_decided_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "moderation_outbox" DROP CONSTRAINT "moderation_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_categories_check";--> statement-breakpoint
ALTER TABLE "moderation_outbox" ADD COLUMN "payload_statement_id" text;--> statement-breakpoint
ALTER TABLE "moderation_statement_events" ADD CONSTRAINT "moderation_statement_events_statement_id_moderation_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."moderation_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_statements" ADD CONSTRAINT "moderation_statements_enforcement_id_moderation_enforcements_id_fk" FOREIGN KEY ("enforcement_id") REFERENCES "public"."moderation_enforcements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "moderation_statement_events_statement_idx" ON "moderation_statement_events" USING btree ("statement_id","created_at");--> statement-breakpoint
CREATE INDEX "moderation_statements_case_idx" ON "moderation_statements" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "moderation_statements_subject_idx" ON "moderation_statements" USING btree ("subject_type","subject_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "moderation_statements_user_idx" ON "moderation_statements" USING btree ("subject_oxy_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "moderation_outbox" ADD CONSTRAINT "moderation_outbox_payload_statement_id_moderation_statements_id_fk" FOREIGN KEY ("payload_statement_id") REFERENCES "public"."moderation_statements"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "moderation_outbox" ADD CONSTRAINT "moderation_outbox_kind_check" CHECK ("moderation_outbox"."kind" in ('report.submit', 'decision.apply', 'report.refer', 'statement.deliver'));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_categories_check" CHECK (array_length("reports"."categories", 1) >= 1
        and "reports"."categories" <@ array['spam', 'hate_speech', 'harassment', 'misinformation', 'explicit_content', 'child_safety', 'scam', 'discriminatory', 'impersonation', 'already_filled', 'duplicate', 'copyright', 'other']::text[]);
