-- One history read feeds every mail consumer (round 7, R7-3 to R7-6): while a look holds its mailbox
-- (one in flight), when a look last read it through, from when help's bill finder owes a read of
-- its own, and the counter as of the last look that handed new mail out (round 7's cold check).
-- Times and a counter only: no message, no id, no word. Every watch kept before this owes help that
-- one read, as a new watch does, and its first look reads as before.
ALTER TABLE "mail_push_watches" ADD COLUMN "handed_through" text;
--> statement-breakpoint
ALTER TABLE "mail_push_watches" ADD COLUMN "looking_until" timestamp (3) with time zone;
--> statement-breakpoint
ALTER TABLE "mail_push_watches" ADD COLUMN "read_at" timestamp (3) with time zone;
--> statement-breakpoint
ALTER TABLE "mail_push_watches" ADD COLUMN "help_owed_at" timestamp (3) with time zone;
--> statement-breakpoint
UPDATE "mail_push_watches" SET "help_owed_at" = now();
