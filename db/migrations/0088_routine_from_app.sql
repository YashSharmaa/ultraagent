-- Which app handed a routine over through our MCP server, by its host (AGB-p3-4): set only when the
-- routine is made. Every routine kept before this is the person's own, so each stays empty.
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "from_app" text;
