import { slotFromWorkspace } from "@core/control-plane/registry/slot-text";
import { z } from "zod";
import { resultsPath } from "@core/compute/figures";
import { checkResults } from "../lib/results";
import { registeredTool } from "@agent/lib/registry/define";

/**
 * Our check of the figures a job reports (decisions HX20 and HX41). The code agent writes every
 * figure it will state to the results file, each with how it was worked out from a table, and this
 * reads the file back off the machine, works each money and health figure out again with our own
 * code, and puts every figure on the record for the judge. A claim cites a figure's evidence id; a
 * money or health figure that did not come out the same is never said. Its checks on the tables
 * (CH-BALANCE-ANCHORED) prove the reading as well as the sum: a figure from a table that does not
 * add up is held however it came out.
 */
export default registeredTool(
  "tool/check-results",
  {
    inputSchema: z.object({}),
    async execute(_input, context) {
      return checkResults(context);
    },
  },
  { results_path: slotFromWorkspace(resultsPath) }
);
