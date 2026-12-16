-- An errand's case card (er-r4, EC1): a living message of its own kind, one per errand watch,
-- drawn from the watch's row and holding none of its words.
ALTER TABLE "living_messages" DROP CONSTRAINT "living_messages_kind_check";--> statement-breakpoint
ALTER TABLE "living_messages" ADD CONSTRAINT "living_messages_kind_check" CHECK ("living_messages"."kind" IN ('job', 'board', 'screen', 'checklist', 'work', 'automation', 'trip', 'correspondence'));
