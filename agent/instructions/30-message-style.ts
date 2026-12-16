import { defineDynamic } from "eve/instructions";
import { resolveModeValue } from "@agent/lib/mode";
import {
  instructionsOf,
  sessionPrompts,
} from "@agent/lib/registry/definitions";

// The root prompt covers this for a person's own turns. The words are the turn's view of the
// registry (`instruction/message-style`).
export default defineDynamic(async (context) => {
  const id = resolveModeValue(context, {
    "scheduled-report": "instruction/message-style",
  } as const);
  if (id === null) return null;
  return instructionsOf((await sessionPrompts(context)).text(id));
});
