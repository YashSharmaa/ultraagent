import { defineDynamic } from "eve";
import { registeredAgent } from "@agent/lib/registry/definitions";
import { pastCodeTokenLimit } from "@core/compute/budget";
import { codeAgentModel } from "../../lib/model";

/**
 * One item of a fan-out, on the code agent's own machine (SR16, decision HX181): a fresh model
 * context that sees one item and the task every item gets, so the hundredth is read as closely as
 * the first. Only the code agent's `fan_out` reaches it (`tool: false`); it shares its parent's
 * machine and claims none of its own (`sandbox.ts`), reads and never writes, and answers in a typed
 * reply our code checks against the item before anything of it counts. Its calls spend from the
 * same job's money and land on the same ledger, through the code agent's own model binding. Its
 * description is its seed's as deployed (`agent/item.description`).
 */
export default registeredAgent("agent/item.description", {
  tool: false,
  defaultTools: false,
  model: defineDynamic(codeAgentModel),
  limits: {
    sessionUsage: ({ window }) => pastCodeTokenLimit(window),
  },
});
