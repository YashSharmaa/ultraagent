import { bash } from "eve/tools/bash";
import type { BashToolInput, BashToolOutput } from "eve/tools/bash";
import { refusedTheNetwork } from "@core/compute/egress";
import { commandView, shownChars } from "@core/compute/result-view";
import { toolOutputBucketOf } from "@core/telemetry/counters";
import { traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { oneResult } from "../lib/final";
import { noteRepeatFailure } from "../lib/repeats";
import { noNetworkNote, recordRun, withoutCards } from "../lib/runs";
import { registeredTool } from "@agent/lib/registry/define";

type RunOutput = BashToolOutput & {
  readonly evidence_id?: string | undefined;
  /** It failed for want of the network, by the machine's own error (PPR4). */
  readonly no_network?: true | undefined;
};

/** What a command still running is told, in our words: one way to run long work, and checking it. */
const stillRunning =
  "It is still running on this job's machine. Check on it with bash (the tail of the files named above) before you hand anything back, and run anything longer than about 30 seconds with run_job where you have it, which wakes you when it ends.";

/**
 * eve's `bash`, on this job's own machine (decision HX40): no network, nothing of ours in its
 * environment, and gone with the job. Our code writes each run down for the judge as it comes back
 * (`execution`, HX41), and every card number in what it printed is taken out before the model reads
 * it (S-INJ-2). Its effect class is reversible only because the machine has no way out (SB3): a
 * machine with any egress open would make this irreversible, and that is not in v1.
 *
 * The model reads the verdict first (CH-VERDICT-FIRST, decision CJ3): the exit code, the evidence id
 * and the output's size on the first line, then eve's own text of the output with its middle cut to
 * fit 31,000 characters, so the shared bound never cuts the exit code or the end of the output away.
 * Each run counts its output's length against the cut (`tool.output`), and a failure that happened
 * the same way before in this job counts how many times (`tool.repeat_failure`).
 */
export default registeredTool<BashToolInput, RunOutput>("tool/bash", {
  inputSchema: bash.inputSchema,
  label: bash.label,
  async execute(input, context) {
    const startedAt = Date.now();
    const result = withoutCards(await oneResult(bash.execute(input, context)));
    const noNetwork =
      result.status === "completed" && refusedTheNetwork(result);
    const evidenceId = await recordRun(
      context,
      input.command,
      result,
      Date.now() - startedAt,
      noNetwork
    );
    traceMetric("tool.output", 1, {
      market: taskWorkerIdentity(context.session.auth)?.market,
      kind: "bash",
      class: toolOutputBucketOf(shownChars([result.stdout, result.stderr])),
    });
    if (result.status === "completed" && result.exitCode !== 0) {
      await noteRepeatFailure(context, "bash", evidenceId);
    }
    return {
      ...result,
      evidence_id: evidenceId,
      no_network: noNetwork ? true : undefined,
    };
  },
  async toModelOutput(output) {
    const {
      evidence_id: evidenceId,
      no_network: noNetwork,
      ...result
    } = output;
    // eve's own text of a result that is only eve's: stdout's tail, `[stderr]`, `[exit code: N]`.
    const shown = await bash.toModelOutput?.(result);
    const eveText =
      shown?.type === "text" || shown?.type === "error-text"
        ? shown.value
        : JSON.stringify(result);
    const running = result.status === "running";
    const body =
      running && eveText.endsWith(result.message)
        ? eveText.slice(0, -result.message.length)
        : eveText;
    const value = commandView({
      status: result.status,
      exitCode: running ? undefined : result.exitCode,
      evidenceId,
      stdoutChars: result.stdout.length,
      stderrChars: result.stderr.length,
      body,
      notes: running
        ? [result.message, stillRunning]
        : noNetwork === true
          ? [noNetworkNote]
          : [],
    });
    return !running && result.exitCode !== 0
      ? { type: "error-text", value }
      : { type: "text", value };
  },
});
