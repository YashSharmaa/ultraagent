-- What a person goes by follows their identity's key as it already followed its deletion (REL18-7):
-- WhatsApp gives someone a new id with a new number and `rekeyChannelIdentity` moves the key, and
-- since SMS7 every newcomer has a profile row, so the move was refused while the row held the old key.
ALTER TABLE "channel_profiles" DROP CONSTRAINT "channel_profiles_channel_external_id_channel_identities_channel_external_id_fk";
--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD CONSTRAINT "channel_profiles_channel_external_id_channel_identities_channel_external_id_fk" FOREIGN KEY ("channel","external_id") REFERENCES "public"."channel_identities"("channel","external_id") ON DELETE cascade ON UPDATE cascade;
