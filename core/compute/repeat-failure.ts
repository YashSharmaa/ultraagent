/**
 * The same failure again, counted (CH-REPEAT-COUNT's count, coding-harness area 8 as amended;
 * decision CJ4). A code job keeps a record of every command and Python cell it ran, written by our
 * own code (HX41), so no new state is needed: a failure's key is read back from its record, and the
 * job's other records with the same key say how many times it has failed that way. The note that
 * would tell the model to stop repeating itself waits for these counts (consolidated plan, section
 * 4): the evidence is for clearing the context, not for a note.
 *
 * - A command's key: its first word, its exit code, and the last line of what it wrote to stderr
 *   with its digits taken out, so a run that differs only in a row number or a value is the same
 *   failure, and one that names another key, file, module or exit code is not.
 * - A cell's key: the exception's last line with its digits taken out, and the line of the cell it
 *   was raised on; or that it ran out of time.
 *
 * A key never leaves the process: what is counted is a bucket of how many, never a word.
 *
 * Pure. It reads the records' fixed lines (`agent/subagents/code-agent/lib/runs.ts`'s
 * `runRecordText`, and the cell record in `tools/python_session.ts`), which a test pins.
 */

/** How many times the same failure has happened in the job, as `tool.repeat_failure`'s `state`. */
export function repeatBucketOf(count: number) {
  if (count < 2) return undefined;
  if (count === 2) return "2" as const;
  if (count === 3) return "3" as const;
  if (count <= 6) return "4_6" as const;
  return "gt_6" as const;
}

/** The last line of a block of text that says anything, with its digits taken out. */
function lastLineWithoutDigits(text: string) {
  const line =
    text
      .split("\n")
      .map((one) => one.trim())
      .findLast((one) => one !== "" && one !== "…") ?? "";
  return line.replace(/^…/u, "").replaceAll(/\d+/gu, "").trim();
}

const commandLine =
  /^Ran on the job's own machine \(command [0-9a-f]{12}\): (\S*)/u;
const exitLine = /^Exit code (-?\d+) after /mu;
const longerLine = "\nIts output was longer than this.";

/**
 * A command's failure key from its run record, or undefined for one that did not fail: still
 * running, or exit code 0.
 */
export function commandFailureKey(record: string) {
  const command = commandLine.exec(record);
  const exit = exitLine.exec(record);
  if (!command || !exit || exit[1] === "0") return undefined;
  const body = record.endsWith(longerLine)
    ? record.slice(0, -longerLine.length)
    : record;
  const marker = body.lastIndexOf("\n[stderr]\n");
  const stderr =
    marker === -1 ? "" : body.slice(marker + "\n[stderr]\n".length);
  return [
    "bash",
    command[1] ?? "",
    exit[1] ?? "",
    lastLineWithoutDigits(stderr),
  ].join("\u0000");
}

const cellLine =
  /^Ran in the Python session of project \S+ on the job's own machine \(cell [0-9a-f]{12}\): /u;
const cellTimedOut = "It stopped: past its time, and was interrupted.";
const cellErred = "It stopped: with an error.";

/**
 * A Python cell's failure key from its record, or undefined for one that finished: the exception's
 * last line without its digits and the line of the cell it came from, or that it ran out of time.
 */
export function cellFailureKey(record: string) {
  if (!cellLine.test(record)) return undefined;
  if (record.includes(`\n${cellTimedOut}`)) return "python\u0000timeout";
  if (!record.includes(`\n${cellErred}`)) return undefined;
  const marker = record.lastIndexOf("\n[error]\n");
  const error =
    marker === -1 ? "" : record.slice(marker + "\n[error]\n".length);
  const lines = [...error.matchAll(/File "<cell>", line (\d+)/gu)];
  return ["python", lastLineWithoutDigits(error), lines.at(-1)?.[1] ?? ""].join(
    "\u0000"
  );
}
