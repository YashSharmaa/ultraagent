-- chats_cost_usd_check made again on the numeric column (decision GDA2; AF20's one known
-- difference). 0000 made it on a double precision `cost_usd`, 0008
-- turned the column into numeric(16, 8), and Postgres kept the check with a cast to the old type,
-- so a database the migrations built differed from one built from `db/schema` alone. The same rows
-- pass both checks: a null, or a cost of zero or more. Dropped and added in the migration's one
-- transaction, so no row is ever written without it.
ALTER TABLE "chats" DROP CONSTRAINT "chats_cost_usd_check";--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_cost_usd_check" CHECK ("chats"."cost_usd" IS NULL OR "chats"."cost_usd" >= 0);
