-- A place held from a chat keeps that chat (C3A1, the founders' answer F13), so the notice can go
-- where it was asked for and a stop said there finds the row. Each column is NULL on a row kept
-- before this migration, and NULL means "joined on the page, or held from a chat whose address was
-- never kept": reachable only by a text to the number, which nothing sends. `pnpm ctl waitlist
-- notify` counts such a row as "no way to reach yet", and never sends to it or deletes it.
-- `notice_claimed_at` NULL means the command has not taken the row; no old row is ever sent to on
-- that alone, because its `channel` is NULL too.
ALTER TABLE "waitlist_entries" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "sealed_address" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "chat_hash" text;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD COLUMN "notice_claimed_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "waitlist_entries_chat_idx" ON "waitlist_entries" USING btree ("chat_hash");--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_channel_check" CHECK ("waitlist_entries"."channel" IS NULL OR "waitlist_entries"."channel" IN ('telegram', 'imessage'));--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_address_check" CHECK ("waitlist_entries"."channel" IS NULL OR "waitlist_entries"."sealed_address" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_chat_check" CHECK ("waitlist_entries"."channel" IS NULL OR "waitlist_entries"."chat_hash" IS NOT NULL);--> statement-breakpoint
-- A reply to mail the agent sent keeps what its sender wrote only until it has been passed on in
-- the chat, and never past 2 days (C3A3, the founders' answer F20, ruling R2). From here on the
-- write that marks a reply told strips its words, and the sweep strips any left untold at 2 days.
-- This strips, once, the words of replies kept under the old rule: every one already told, and
-- every one older than 2 days. Only `kind = 'reply'` rows change, and only their `words`; who
-- wrote, the subject and the title stay. An untold reply from the last 2 days keeps its words, and
-- the sweep tells it whole after the deploy. No other kind of filing is touched.
-- First (C3V3): a reply whose old line already went out under `proactive:filed:<id>` but was never
-- marked told (a crash between the send and the mark) is marked told now, so the new key cannot
-- send it a second time; its words then go as a told reply's do. A line that failed is no line.
UPDATE "filed_items" SET "notified_at" = now() WHERE "kind" = 'reply' AND "notified_at" IS NULL AND EXISTS (SELECT 1 FROM "conversation_messages" WHERE "conversation_messages"."idempotency_key" = 'proactive:filed:' || "filed_items"."id"::text AND "conversation_messages"."status" IN ('sent', 'sending', 'deferred'));--> statement-breakpoint
UPDATE "filed_items" SET "facts" = "facts" - 'words' WHERE "kind" = 'reply' AND "facts" ? 'words' AND ("notified_at" IS NOT NULL OR "created_at" < now() - interval '2 days');
