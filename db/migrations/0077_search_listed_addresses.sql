-- The addresses a web search listed, kept beside its record as the search's own list (CBK21), so a
-- job's link preview reads them from that list and never out of the record's words, which hold the
-- query as written. One nullable column: rows kept before this have none, and preview nothing.
ALTER TABLE "task_evidence" ADD COLUMN "listed" jsonb;
