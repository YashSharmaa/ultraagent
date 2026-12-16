-- The prompt registry's ledger at the model's door (registry batch 7b, design 3.6, PRG246): the
-- digest of each text the door hands a session no person writes into, never its words, with the
-- session's conversation, so a conversation's deletion takes it, kept 40 days. And the cool-off
-- line's one read on the quiet path (design 4, PRG245): when this conversation's last one went, by
-- a partial index of those lines alone.
CREATE TABLE "session_words" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_words_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversation_id" uuid,
	"digest" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_words_digest_check" CHECK ("session_words"."digest" ~ '^sw-[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "session_words" ADD CONSTRAINT "session_words_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_words_digest_idx" ON "session_words" USING btree ("digest");--> statement-breakpoint
CREATE INDEX "session_words_conversation_idx" ON "session_words" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "session_words_created_idx" ON "session_words" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "conversation_messages_cool_off_idx" ON "conversation_messages" USING btree ("conversation_id","created_at") WHERE "conversation_messages"."idempotency_key" LIKE 'cool-off:%';
