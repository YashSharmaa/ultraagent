import { defineSchedule } from "eve/schedules";
import { sweepFollowedOrders } from "@agent/lib/commerce/after-sale-looks";

/**
 * Followed orders' looks (field round 2, C3; decision AST4). Every 15 minutes, which is half the
 * shortest a look may wait (`followedOrders.lookFloorMinutes`), so an out-for-delivery parcel is
 * looked at within the hour its stage asks for. Each order's own next look decides whether this
 * run touches it. See `agent/lib/commerce/after-sale-looks.ts`.
 */
export default defineSchedule({
  cron: "*/15 * * * *",
  run({ waitUntil }) {
    waitUntil(sweepFollowedOrders());
  },
});
