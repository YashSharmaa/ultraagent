-- A handle once given is never given to anyone else (AMH8): every address given out, kept for good
-- as a keyed hash of its local part under a key the database does not hold, with no user, time or
-- plain handle. And when a person last changed theirs, so the next change waits 30 days (AMH9).
CREATE TABLE "agent_mail_retired_addresses" (
	"local_part_hash" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_mail_addresses" ADD COLUMN "handle_changed_at" timestamp (3) with time zone;