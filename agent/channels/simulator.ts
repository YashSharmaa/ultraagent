import { GET } from "eve/channels";
import { db } from "@db";
import { readConversationTurn } from "@db/services/messaging";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { createMessagingChannel } from "@agent/lib/messaging/channel";

/**
 * A local stand-in for a messaging app, for `pnpm chat` and `pnpm test:e2e-sim`. The
 * extra route reads one turn's stage times, which hold no content, and it is behind
 * the same door: production refuses all of this through the control plane.
 */
export default createMessagingChannel({
  channel: "simulator",
  path: "/webhooks/simulator",
  extraRoutes: [
    GET("/webhooks/simulator/turns/:turnKey", async (_request, { params }) => {
      const door = await openDoor(productionComposition, "simulator");
      if (!door) return new Response(null, { status: 404 });
      const turn = await readConversationTurn(db, params.turnKey ?? "");
      if (!turn) return new Response(null, { status: 404 });
      return Response.json({
        turnKey: turn.turnKey,
        market: turn.market,
        stages: turn.stages,
        tags: turn.tags,
        outcome: turn.outcome,
        errorCode: turn.errorCode,
      });
    }),
  ],
});
