-- A mail of theirs taken as a message is known, for its row's day, by a keyed hash of its signed
-- Message-ID, or else of the signature that proved it (EMC17): the same mail sent on again, by
-- anyone it went to, is the one message it was, never a second turn or a second answer. The hash
-- cannot be read back to the mail's id.
ALTER TABLE "agent_mail_messages" ADD COLUMN "message_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_messages_key_uidx" ON "agent_mail_messages" USING btree ("user_id","message_key");
