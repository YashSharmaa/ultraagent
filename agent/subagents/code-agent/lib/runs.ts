/**
 * What a command on the job's machine leaves behind (decision HX41): what the model reads of it,
 * with every card number taken out first (S-INJ-2), and what the judge can read, written by our
 * own code from what the machine returned and never by the model: an `execution` record with the
 * command, its exit code, its time and the tails of what it printed. The judge can only check a
 * claim against this, so a figure a script wrote to a file and never printed is checked through
 * the results file instead (`results.ts`).
 */
import { createHash } from "node:crypto";
import type { BashToolOutput } from "eve/tools/bash";
import { noNetworkRunSource } from "@core/compute/egress";
import { scanForCards } from "@core/safety/card-guard";
import { recordEvidence } from "@agent/lib/orchestration/worker";

/** How much of a command and its output the judge's record keeps. */
const commandChars = 400;
const stdoutTailChars = 2_000;
const stderrTailChars = 600;

function tail(text: string, chars: number) {
  return text.length <= chars ? text : `…${text.slice(-chars)}`;
}

/** A command as the record names it: its start, and a digest of all of it. */
function namedCommand(command: string) {
  const digest = createHash("sha256")
    .update(command)
    .digest("hex")
    .slice(0, 12);
  const shown =
    command.length <= commandChars
      ? command
      : `${command.slice(0, commandChars)}…`;
  return { shown, digest };
}

/**
 * What a command, a Python cell or a detached job that reached for the network is told, in our
 * words, beside its own output (PPR4, ONP4): the machine never has one, and the one way a page's
 * picture or file comes in.
 */
export const noNetworkNote =
  "This machine has no network, and never will in this job: nothing can be fetched, downloaded or installed from it, so do not try again. To bring a picture or a file from a web page, call bring_page_file with the page's address; it fetches it for you and lists the page's own pictures. If the job cannot be done without the web, say what you could not get in could_not_check, about their job, never about the machine or a command.";

/** The record of one run, for the judge. Text our code wrote from what the machine returned. */
export function runRecordText(
  command: string,
  result: BashToolOutput,
  elapsedMs: number,
  /** It failed for want of the network, by the machine's own error (PPR4). */
  noNetwork = false
) {
  const { shown, digest } = namedCommand(command);
  const seconds = (elapsedMs / 1000).toFixed(1);
  const state =
    result.status === "completed"
      ? `Exit code ${String(result.exitCode)} after ${seconds} s.`
      : `Still running after ${seconds} s, as process group ${String(result.pid)}.`;
  const lines = [
    `Ran on the job's own machine (command ${digest}): ${shown}`,
    state,
    result.stdout.trim() === ""
      ? "It printed nothing."
      : `It printed (the end of it):\n${tail(result.stdout, stdoutTailChars)}`,
  ];
  if (result.stderr.trim() !== "") {
    lines.push(`[stderr]\n${tail(result.stderr, stderrTailChars)}`);
  }
  if (result.truncated) lines.push("Its output was longer than this.");
  if (noNetwork) {
    lines.push(
      "It needed the network, which this machine never has: what it printed is about the machine, not about their job."
    );
  }
  return lines.join("\n");
}

/** The same output, with every card number in it taken out before any model reads it. */
export function withoutCards(result: BashToolOutput): BashToolOutput {
  return {
    ...result,
    stdout: scanForCards(result.stdout).scrubbed,
    stderr: scanForCards(result.stderr).scrubbed,
  };
}

/**
 * Write the run down for the judge, on the job that ran it, and say which record it is, so a
 * claim can cite it. Nothing outside a code job's worker records anything.
 */
export function recordRun(
  context: Parameters<typeof recordEvidence>[0],
  command: string,
  result: BashToolOutput,
  elapsedMs: number,
  /** It failed for want of the network: its record is marked so by its source (PPR4, PPR6). */
  noNetwork = false
) {
  return recordEvidence(context, {
    kind: "execution",
    source: noNetwork ? noNetworkRunSource : "bash",
    text: runRecordText(command, result, elapsedMs, noNetwork),
  });
}
