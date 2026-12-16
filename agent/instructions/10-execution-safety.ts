import { defineDynamic } from "eve/instructions";
import { resolveModeValue } from "@agent/lib/mode";
import {
  instructionsOf,
  sessionPrompts,
} from "@agent/lib/registry/definitions";

// The root prompt covers this for a person's own turns. The words are the turn's view of the
// registry (`instruction/execution-safety`, safety class: a row only sends it back to its seed).
export default defineDynamic(async (context) => {
  const id = resolveModeValue(context, {
    "scheduled-worker": "instruction/execution-safety",
    "task-worker": "instruction/execution-safety",
  } as const);
  if (id === null) return null;
  return instructionsOf((await sessionPrompts(context)).text(id));
});
