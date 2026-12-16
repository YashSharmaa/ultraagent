import { defineSchedule } from "eve/schedules";
import { consolidateMemories } from "@agent/lib/memory/consolidate";

/** What is remembered, tidied once a night. See `core/memory/consolidate.ts`. */
export default defineSchedule({
  cron: "17 4 * * *",
  run({ waitUntil }) {
    waitUntil(consolidateMemories());
  },
});
