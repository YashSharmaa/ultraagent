-- A routine that only looks something up and reports back (RV-2, ruling R6): its runs are offered
-- read tools alone, and the decision layer refuses any other call in them. Every routine kept
-- before this reads false, the default, and runs exactly as before: nothing is set to true here,
-- and no other column or row changes. A missing or false value never lets anything through.
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "only_reads" boolean DEFAULT false NOT NULL;
