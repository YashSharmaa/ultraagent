-- The ledger at the model's door, keyed (the fix round's cold check on batch 7b, PRG266): each
-- digest is HMAC-SHA-256 under the ledger's own key, made from SESSION_WORDS_KEY alone (its own
-- secret, required in production and refused there when weak, a constant or another key's; the
-- convergence cold check, H7), which lives outside the database, so no row holds an unkeyed hash
-- of a person's paragraph that a guess at their words could be checked against. A digest cannot be re-keyed, so every row written before
-- goes first (the ledger only counts until a soak flips it, so a text handed before this counts
-- as unknown until its session lets it go); then the keyed form is the only one the table takes.
-- One row per conversation and digest (the door wrote a recalled memory's paragraphs again each
-- turn), and `seen_at`, when the door last handed it or the gate last found it on a call: the
-- retention job takes a row 40 days after that, and a stretch's forget each one seen in it.
DELETE FROM "session_words";--> statement-breakpoint
ALTER TABLE "session_words" DROP CONSTRAINT "session_words_digest_check";--> statement-breakpoint
DROP INDEX "session_words_digest_idx";--> statement-breakpoint
DROP INDEX "session_words_conversation_idx";--> statement-breakpoint
DROP INDEX "session_words_created_idx";--> statement-breakpoint
ALTER TABLE "session_words" ADD COLUMN "seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "session_words_seen_idx" ON "session_words" USING btree ("seen_at");--> statement-breakpoint
ALTER TABLE "session_words" ADD CONSTRAINT "session_words_conversation_digest_key" UNIQUE NULLS NOT DISTINCT("conversation_id","digest");--> statement-breakpoint
ALTER TABLE "session_words" ADD CONSTRAINT "session_words_digest_check" CHECK ("session_words"."digest" ~ '^swk-[0-9a-f]{64}$');
