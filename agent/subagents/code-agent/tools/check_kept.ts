/**
 * What of their own Word, Excel or PowerPoint file survived the code agent's edit, checked by our
 * code (`agent/lib/compute/kept.ts`, decision HX122) and put on the job's record, so a deck fixed
 * "in their template" shows only the slides asked about changed, and a workbook shows its pivots,
 * charts, drop-downs, rules and hidden sheets kept, or says what was lost.
 */
import { z } from "zod";
import { keptOf } from "@agent/lib/compute/kept";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const checkKeptWords = toolWords("tool/check-kept");

const inputSchema = z.object({
  theirs: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(checkKeptWords.parameter("theirs")),
  edited: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(checkKeptWords.parameter("edited")),
});

export default registeredTool("tool/check-kept", {
  inputSchema,
  label: { start: () => "Check what of their file was kept" },
  async execute({ theirs, edited }, context) {
    const kept = await keptOf({
      sandbox: await context.getSandbox(),
      theirs,
      edited,
      signal: context.abortSignal,
    });
    if (!kept.compared) {
      return {
        checked: false,
        note: `Not compared: ${kept.why}. Check what survived another way before saying anything was kept.`,
      };
    }
    const evidenceId = await recordEvidence(context, {
      kind: "file_readback",
      source: "check_kept",
      text: kept.words,
    });
    return {
      checked: true,
      format: kept.format,
      kept_everything: kept.keptEverything,
      lost: kept.lost,
      changed_parts: kept.changed,
      removed_parts: kept.removed,
      added_parts: kept.added,
      unchanged_parts: kept.same,
      evidence_id: evidenceId,
      note: kept.keptEverything
        ? "Everything in their file is still in yours."
        : "Their file had more than yours: put what was lost back, or tell them plainly what is gone and why.",
    };
  },
});
