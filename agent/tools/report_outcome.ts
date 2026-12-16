import { defineDynamic } from "eve/tools";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import { reportOutcomeSchema } from "@core/orchestration/routine";
import { keepRunState } from "@db/services/scheduled-agent-run-reads";
import { registeredTool } from "@agent/lib/registry/define";

/**
 * How a routine's run ends (decision NL10): typed, so that "nothing changed" is silence in code and
 * not a sentence somebody has to decide not to send. What it says is judged against what the run
 * read before anyone sees it (`agent/hooks/scheduled-run-completion.ts`), and `state` is what the
 * next run compares against.
 */
const reportOutcome = registeredTool("tool/report-outcome", {
  inputSchema: reportOutcomeSchema,
  endsTurn: ({ received }: { readonly received: boolean }) => received,
  async execute(input, context) {
    const run = scheduledRunIdentity(context.session.auth);
    if (!run) return { received: false };
    if (input.outcome !== "no_update" && input.message.trim() === "") {
      return {
        received: false,
        note: "An update needs its message: what they should read. Call report_outcome again with it, or with outcome no_update.",
      };
    }
    // Kept with whether this run read something, so the next run starts as this one ends (FC3).
    if (input.state !== undefined) await keepRunState(run.runId, input.state);
    return { received: true };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    "scheduled-worker": { report_outcome: reportOutcome },
  })
);
