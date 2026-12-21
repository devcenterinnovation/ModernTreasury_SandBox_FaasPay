CREATE TYPE "public"."account_status" AS ENUM('creating', 'pending_activation', 'active', 'suspended', 'pending_closure', 'closed');--> statement-breakpoint
CREATE TYPE "public"."kyc_status" AS ENUM('creating', 'pending', 'active', 'denied', 'suspended');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"mt_internal_account_id" text,
	"status" "account_status" DEFAULT 'creating' NOT NULL,
	"account_number_last4" text,
	"routing_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_mt_internal_account_id_unique" UNIQUE("mt_internal_account_id"),
	CONSTRAINT "accounts_customer_currency_uq" UNIQUE("customer_id","currency")
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"external_ref" text NOT NULL,
	"mt_legal_entity_id" text,
	"kyc_status" "kyc_status" DEFAULT 'creating' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_external_ref_unique" UNIQUE("external_ref"),
	CONSTRAINT "customers_mt_legal_entity_id_unique" UNIQUE("mt_legal_entity_id")
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"webhook_id" text PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"event" text NOT NULL,
	"live_mode" boolean NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_events_unprocessed_idx" ON "webhook_events" USING btree ("received_at") WHERE processed_at IS NULL;