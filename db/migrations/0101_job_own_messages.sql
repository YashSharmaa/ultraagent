-- Which of their messages a job answers, by our ids, fixed by code as it starts (SXS2-P1-1): the
-- asked line on what it makes, its files and the other-turn guard read these. A job started before
-- this has none, and reads as answering no one message: its label is its asked line. Beside them,
-- what its request holds from before those, its context (SXS2-P1-11): the guard counts it as the
-- job's own words, and a code job is told its files.
ALTER TABLE "background_tasks" ADD COLUMN "own_message_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "background_tasks" ADD COLUMN "context_message_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
