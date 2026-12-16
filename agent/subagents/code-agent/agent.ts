import { defineDynamic } from "eve";
import { registeredAgent } from "@agent/lib/registry/definitions";
import { pastCodeTokenLimit } from "@core/compute/budget";
import { codeAgentModel } from "./lib/model";

/**
 * The one agent whose sandbox is a machine (decisions HX1 and HX40, AD1): eve's own loop with its
 * hands at the sandbox seam, reached only by `run_code` from a code job's worker. No model sees it
 * as a tool. It holds eve's file and shell tools and ours, and nothing the framework adds on its
 * own (`defaultTools: false`, which only a static definition may say), so no `web_fetch` or
 * `web_search` reaches a machine that has no network. Its money is checked before every call it
 * makes (`lib/model.ts`), and its tokens by eve's own limit, which fails the run rather than asking
 * anyone, since nobody is in a code job's session to ask. Its description is its seed's as deployed
 * (`agent/code.description`).
 */
export default registeredAgent("agent/code.description", {
  tool: false,
  defaultTools: false,
  model: defineDynamic(codeAgentModel),
  limits: {
    sessionUsage: ({ window }) => pastCodeTokenLimit(window),
  },
  // A long job's earlier tool results are summarised well before the window fills; its files on
  // the machine are the truth, and it can read any of them again.
  compaction: {
    threshold: 0.05,
  },
});
