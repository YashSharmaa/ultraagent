-- An errand's resolution (er-r56, plan round 5's close): one line of our own words an errand
-- closes with, never a mail's; it goes with the errand.
ALTER TABLE "errands" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_resolution_check" CHECK ("errands"."resolution" IS NULL OR char_length("errands"."resolution") between 1 and 200);
