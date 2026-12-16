-- Our reading of what they asked, never their words (OWN7): the goal, the answer's form, its depth,
-- its window and sources, up to three assumptions and a little context, kept beside the request and
-- cleared wherever the assignment is. A job started before this has none, and is told as before.
ALTER TABLE "background_tasks" ADD COLUMN "brief" jsonb;
