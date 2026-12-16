import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { toolStartedStage } from "@agent/lib/messaging/inbound";
import { recordStage } from "@agent/lib/messaging/trace";

/**
 * When a tool or an agent of a person's own turn starts, on the turn's own row: only that one did
 * and when, never which or what it was asked. A danger reading that lands after it says so, which
 * is the count the founders' H1 decision waits on (`noteLateDanger`, decision CR18). A call whose
 * kind cannot be told counts as a tool, so the count leans towards holding tools, never away.
 */
export default defineHook({
  events: {
    "call.started"(event, ctx) {
      if (ctx.session.parent) return;
      const turn = turnAttributes(ctx.session.auth);
      if (!turn) return;
      const kind = call(ctx.view, event.data.callId)?.kind;
      if (kind === "control" || kind === "skill") return;
      recordStage(turn.turnKey, toolStartedStage);
    },
  },
});
