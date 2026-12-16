-- Decision 25's check, once per connection, for an Outlook the connection service holds (OLK9): a
-- clinic's or a health plan's work inbox is read for once, on the first mail read, as an account
-- of ours is. Every row before this has not been asked, so each stays empty.
ALTER TABLE "app_connections" ADD COLUMN "work_inbox_checked_at" timestamp (3) with time zone;
--> statement-breakpoint
-- An app's first read after connecting, taken once within a day of its connecting (OLK23): one
-- that failed as not connected or refused is counted for the operators by app and market. Every
-- row before this connected more than a day ago or never read, so each stays empty.
ALTER TABLE "app_connections" ADD COLUMN "first_read_at" timestamp (3) with time zone;
--> statement-breakpoint
-- The mail desk's saved drafts and style note on an Outlook the connection service holds (OLK27):
-- each row hangs off the grant of ours it came through, or, where there is none, off that
-- account's own row, never both. `grant_provider` is the grant's key, written by the database;
-- every row before this came through a grant of ours, so each keeps its key to it as it was. The
-- note is held to its person by a key of its own too, since an account the service holds outlives
-- its person until the service has deleted it.
ALTER TABLE "work_drafts" DROP CONSTRAINT "work_drafts_connection_fk";
--> statement-breakpoint
ALTER TABLE "work_style_notes" DROP CONSTRAINT "work_style_notes_connection_fk";
--> statement-breakpoint
ALTER TABLE "work_drafts" ADD COLUMN "app_connection_id" text;
--> statement-breakpoint
ALTER TABLE "work_drafts" ADD COLUMN "grant_provider" text GENERATED ALWAYS AS (CASE WHEN "app_connection_id" IS NULL THEN "provider" END) STORED;
--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD COLUMN "app_connection_id" text;
--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD COLUMN "grant_provider" text GENERATED ALWAYS AS (CASE WHEN "app_connection_id" IS NULL THEN "provider" END) STORED;
--> statement-breakpoint
ALTER TABLE "work_drafts" ADD CONSTRAINT "work_drafts_app_connection_id_app_connections_id_fk" FOREIGN KEY ("app_connection_id") REFERENCES "public"."app_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_drafts" ADD CONSTRAINT "work_drafts_connection_fk" FOREIGN KEY ("user_id","grant_provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD CONSTRAINT "work_style_notes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD CONSTRAINT "work_style_notes_app_connection_id_app_connections_id_fk" FOREIGN KEY ("app_connection_id") REFERENCES "public"."app_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_style_notes" ADD CONSTRAINT "work_style_notes_connection_fk" FOREIGN KEY ("user_id","grant_provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;
