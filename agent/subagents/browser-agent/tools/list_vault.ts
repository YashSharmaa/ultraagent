import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { requireWorkerScope } from "@agent/subagents/browser-agent/lib/access";
import { readVaultItems } from "@db/services/vault";

export default registeredTool("tool/list-vault", {
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const items = await readVaultItems(await requireWorkerScope(ctx));
    return items.map(({ account, hasSecret, id, kind, label }) => ({
      account,
      available: hasSecret,
      handle: id,
      kind,
      label,
    }));
  },
});
