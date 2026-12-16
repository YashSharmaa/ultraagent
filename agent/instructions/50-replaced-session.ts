import { defineDynamic } from "eve/instructions";
import { rawDefineInstructions as defineInstructions } from "@agent/lib/registry/definitions";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { replacedSessionNote } from "@agent/lib/messaging/replaced";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * A session the framework started in place of one it could no longer run, after a change of its
 * own version, begins with no history at all (decision NL6, async audit A12). It is given our own
 * record of the conversation instead, once, as historical data and never as instructions, the way
 * a session we start over ourselves is. A session that replaced nothing hears nothing from here.
 * Where those lines could carry what the old session read, this turn is labelled before they go,
 * and if that cannot be written they do not go (SEC-KEEP-LABEL (c), decision LA4).
 */
export default defineDynamic(async (context) => {
  const predecessor = context.session.predecessor;
  if (predecessor === undefined) return null;
  const turn = turnAttributes(context.session.auth);
  // Where a market runs without personal memory, nothing old reaches a model, as before.
  if (!turn || turn.personaOff) return null;
  const content = await context.memo(["replaced", predecessor.sessionId], () =>
    replacedSessionNote(turn).catch((cause: unknown) => {
      logFailure("replaced session", cause);
      return null;
    })
  );
  return content ? defineInstructions({ content, role: "user" }) : null;
});
