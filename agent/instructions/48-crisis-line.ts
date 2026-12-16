import { defineDynamic } from "eve/instructions";
import { rawDefineInstructions as defineInstructions } from "@agent/lib/registry/definitions";
import { productionComposition } from "@compose/production";
import { crisisResourceFor } from "@core/beta/invite";
import { crisisLineFor } from "@core/turn/context";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { resolveModeValue } from "@agent/lib/mode";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Where to turn in a crisis in their market, said once in a person's own conversation, and again
 * whenever a summary has left it out: eve adds a user-role instruction back once a compaction or a
 * clear takes it from the history (context/R6a, decision CR19). It went once a session as a turn's
 * note before, so after a compaction it lived only if the summary kept it. The words are the
 * market's reviewed ones and do not change, and a market with no confirmed line says nothing.
 * The same text every time for a session, so it is never said twice while it is still there.
 */
export default defineDynamic(async (context) => {
  if (resolveModeValue(context, { interactive: true }) !== true) return null;
  const turn = turnAttributes(context.session.auth);
  if (!turn) return null;
  const resource = await context
    .memo(["crisis-line", turn.market, turn.subjectHash], async () => {
      const { plane } = await productionComposition.source.effective();
      // A person seated in the market of places alone hears their own country's line (CBA12).
      return crisisResourceFor(plane, turn.market, turn.subjectHash);
    })
    .catch((cause: unknown) => {
      logFailure("crisis line", cause);
      return null;
    });
  return resource
    ? defineInstructions({ role: "user", content: crisisLineFor(resource) })
    : null;
});
