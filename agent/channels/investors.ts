/**
 * The investor desk's own minute, for a host with no schedule runner and for a test that cannot
 * wait for the cron (8G): every deal flow run still reading taken up again, and each open
 * portfolio chase looked at for the updates still to come, as `agent/schedules/investors.ts` does.
 * It takes the deployment's internal secret, and says only counts.
 */
import { defineChannel, POST } from "eve/channels";
import { holdsInternalSecret } from "@agent/lib/internal-secret";
import { resumeDealFlows } from "@agent/lib/investors/deals";
import { watchChases } from "@agent/lib/investors/portfolio";

export default defineChannel({
  routes: [
    POST("/internal/investors/sweep", async (request) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      const [runs, arrived] = await Promise.all([
        resumeDealFlows(),
        // Every open chase now, whenever it last looked: this is asked for, not on a clock.
        watchChases(Date.now(), 0),
      ]);
      return Response.json({ runs, arrived });
    }),
  ],
});
