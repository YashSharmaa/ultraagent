import { z } from "zod";
import { registeredTool } from "@agent/lib/registry/define";

/**
 * The rest of a tool result that was cut at the bound (`core/turn/tool-results.ts`). The model
 * wrapper puts the slice asked for in place of this tool's own answer on the next call, cut from
 * the result the session still holds, so nothing is stored or fetched again here.
 */
export default registeredTool("tool/read-parked", {
  inputSchema: z.object({
    ref: z.string().trim().min(1).max(200),
    from: z.number().int().min(0).max(10_000_000),
  }),
  execute({ ref, from }) {
    return Promise.resolve({ ref, from });
  },
});
