/**
 * A Python session that keeps its variables between calls, one per project of theirs (decision
 * HX168), on this job's own machine. Load a statement once and ask it ten questions: "now split by
 * month" works on the frame already in memory. Its state is written to the project after each
 * cell, so a lost interpreter or a new machine starts again from there. The scripts and how they
 * avoid a reference coding harness's REPL defects are in `agent/lib/compute/workspace/session.ts`.
 *
 * Like `bash`, our code writes each cell down for the judge (`execution`, HX41) and takes every
 * card number out of what it printed before the model reads it (S-INJ-2). The model reads the
 * verdict first (CH-VERDICT-FIRST, decision CJ3): whether it ran, its evidence id, its time and its
 * session, then the traceback, stderr's end, stdout with its middle cut and the last value, within
 * 31,000 characters. Each cell counts its output's length against the cut (`tool.output`), and a
 * failure that happened the same way before in this job counts how many times
 * (`tool.repeat_failure`, decision CJ4).
 */
import { createHash } from "node:crypto";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { noNetworkRunSource, refusedTheNetwork } from "@core/compute/egress";
import { cellView, shownChars } from "@core/compute/result-view";
import { projectFolderName } from "@core/compute/workspace";
import { scanForCards } from "@core/safety/card-guard";
import { toolOutputBucketOf } from "@core/telemetry/counters";
import { jobScope, outsideAJob } from "@agent/lib/compute/scope";
import {
  readSessionReply,
  scriptsMissingExit,
  sessionCommand,
  sessionLimits,
  sessionProjectSchema,
  sessionRequest,
  sessionScripts,
} from "@agent/lib/compute/workspace/session";
import type { SessionReply } from "@agent/lib/compute/workspace/session";
import { traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { noteRepeatFailure } from "../lib/repeats";
import { noNetworkNote } from "../lib/runs";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const pythonSessionWords = toolWords("tool/python-session", {
  default_seconds: sessionLimits.defaultCellSeconds,
});

const inputSchema = z.object({
  code: z
    .string()
    .min(1)
    .max(sessionLimits.maxCodeChars)
    .describe(pythonSessionWords.parameter("code")),
  project: sessionProjectSchema
    .optional()
    .describe(pythonSessionWords.parameter("project")),
  timeout_seconds: z
    .number()
    .int()
    .min(1)
    .max(sessionLimits.maxCellSeconds)
    .optional()
    .describe(pythonSessionWords.parameter("timeout_seconds")),
});

type Sandbox = Awaited<ReturnType<ToolContext["getSandbox"]>>;

async function readAll(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read in order, to its end. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return Buffer.concat(parts).toString("utf8");
}

/** One call of the session's client, with the cell on its stdin, never on a command line. */
async function ask(
  sandbox: Sandbox,
  project: string,
  request: Uint8Array,
  signal: AbortSignal
) {
  const run = await sandbox.spawn({
    command: sessionCommand(project),
    stdin: true,
    signal,
  });
  const writer = run.stdin?.getWriter();
  if (!writer) {
    await run.kill();
    return { exitCode: -1, stdout: "" };
  }
  await writer.write(request);
  await writer.close();
  const [stdout] = await Promise.all([
    readAll(run.stdout),
    readAll(run.stderr),
  ]);
  const { exitCode } = await run.wait();
  return { exitCode, stdout };
}

/** What the model reads of a stream: nothing when it is empty, and never a card number. */
function scrub(text: string | null | undefined) {
  return text === null || text === undefined || text === ""
    ? undefined
    : scanForCards(text).scrubbed;
}

/**
 * Whether a cell that failed failed for want of the network, by the machine's own error classes as
 * `bash` reads them (PPR4): the same machine, the same resolver, the same record (decision ONP4).
 */
function cellRefusedTheNetwork(reply: SessionReply) {
  return (
    !reply.ok &&
    refusedTheNetwork({
      exitCode: 1,
      stdout: reply.stdout ?? "",
      stderr: [reply.stderr ?? "", reply.error ?? ""].join("\n"),
    })
  );
}

function cellRecord(
  code: string,
  reply: SessionReply,
  project: string,
  noNetwork: boolean
) {
  const digest = createHash("sha256").update(code).digest("hex").slice(0, 12);
  const shown = code.length <= 400 ? code : `${code.slice(0, 400)}…`;
  const lines = [
    `Ran in the Python session of project ${project} on the job's own machine (cell ${digest}): ${shown}`,
    reply.ok
      ? `It finished after ${String(reply.seconds ?? 0)} s.`
      : `It stopped: ${reply.error === "timeout" ? "past its time, and was interrupted" : "with an error"}.`,
  ];
  const out = (reply.stdout ?? "").trim();
  lines.push(
    out === ""
      ? "It printed nothing."
      : `It printed (the end of it):\n${out.slice(-2000)}`
  );
  if (reply.result) lines.push(`Its last value: ${reply.result.slice(-1000)}`);
  if (!reply.ok && reply.error)
    lines.push(`[error]\n${reply.error.slice(-600)}`);
  if (noNetwork) {
    lines.push(
      "It needed the network, which this machine never has: what it printed is about the machine, not about their job."
    );
  }
  return lines.join("\n");
}

export default registeredTool("tool/python-session", {
  inputSchema,
  label: { start: () => "Run Python" },
  async execute({ code, project, timeout_seconds: seconds }, context) {
    const scope = await jobScope(context.session.auth);
    if (!scope) return { ok: false, message: outsideAJob };
    const name = project ?? projectFolderName(scope.task.label, scope.task.id);
    const sandbox = await context.getSandbox();
    const request = sessionRequest(
      code,
      seconds ?? sessionLimits.defaultCellSeconds
    );
    const started = Date.now();
    let ran = await ask(sandbox, name, request, context.abortSignal);
    if (ran.exitCode === scriptsMissingExit) {
      // Our own scripts, into the machine's scratch once: never into a project copy.
      await sandbox.writeFiles({
        files: [
          {
            path: sessionScripts.kernel.path,
            content: new TextEncoder().encode(sessionScripts.kernel.source),
          },
          {
            path: sessionScripts.client.path,
            content: new TextEncoder().encode(sessionScripts.client.source),
          },
        ],
        signal: context.abortSignal,
      });
      ran = await ask(sandbox, name, request, context.abortSignal);
    }
    const reply = readSessionReply(ran.stdout);
    const noNetwork = cellRefusedTheNetwork(reply);
    const evidenceId = await recordEvidence(context, {
      kind: "execution",
      source: noNetwork ? noNetworkRunSource : "python_session",
      text: cellRecord(code, reply, name, noNetwork),
    });
    traceMetric("tool.output", 1, {
      market: taskWorkerIdentity(context.session.auth)?.market,
      kind: "python_session",
      class: toolOutputBucketOf(
        shownChars([reply.result, reply.stdout, reply.stderr, reply.error])
      ),
    });
    if (!reply.ok)
      await noteRepeatFailure(context, "python_session", evidenceId);
    return {
      ok: reply.ok,
      project: name,
      result: scrub(reply.result),
      stdout: scrub(reply.stdout),
      stderr: scrub(reply.stderr),
      error: scrub(reply.error),
      session:
        reply.kernel === "started"
          ? reply.restored &&
            (reply.restored.values > 0 || reply.restored.definitions > 0)
            ? `started again, with ${String(reply.restored.values)} saved values and ${String(reply.restored.definitions)} cells of definitions back`
            : "started"
          : reply.kernel,
      not_kept:
        reply.not_saved && reply.not_saved.length > 0
          ? reply.not_saved.slice(0, 20)
          : undefined,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      evidence_id: evidenceId,
      // Only on a cell that failed for want of the network (ONP4).
      no_network: noNetwork ? true : undefined,
    };
  },
  toModelOutput(output) {
    if (output.message !== undefined) {
      return { type: "text", value: output.message };
    }
    const value = cellView({
      ok: output.ok,
      evidenceId: output.evidence_id,
      seconds: output.seconds,
      session: output.session,
      project: output.project,
      error: output.error,
      stderr: output.stderr,
      stdout: output.stdout,
      result: output.result,
      notKept: output.not_kept,
    });
    if (output.no_network === true) {
      return { type: "error-text", value: `${value}\n\n${noNetworkNote}` };
    }
    return output.ok ? { type: "text", value } : { type: "error-text", value };
  },
});
