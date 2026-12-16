-- The one offer of iMessage on Telegram (IMO2, IMO5). The kind of device a sign-up came from goes
-- onto the profile as the visit binds, with the name and the language it already carried, and is
-- read only by that offer: every profile made before this has none, so nobody is offered it on a
-- guess. A yes to the offer links another chat of theirs, the one new thing a yes can do.
ALTER TABLE "offers" DROP CONSTRAINT "offers_action_check";--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD COLUMN "device" text;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_action_check" CHECK ("offers"."action" IN ('checkout', 'flight', 'restart', 'keep_going', 'tool', 'chain', 'link'));--> statement-breakpoint
ALTER TABLE "channel_profiles" ADD CONSTRAINT "channel_profiles_device_check" CHECK ("channel_profiles"."device" IS NULL OR "channel_profiles"."device" IN ('ios', 'android', 'mac', 'windows', 'linux', 'other'));
