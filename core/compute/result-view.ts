/**
 * What the code agent reads of a command, a Python cell or a file it read on the job's machine
 * (CH-VERDICT-FIRST, coding-harness area 1 as amended; decision CJ3): the verdict first, then the
 * output with its middle cut, all within 31,000 characters, so the shared bound on a tool result
 * (32,000, `core/turn/tool-results.ts`, contract section 12 row 17) never has to cut it.
 *
 * Before this the result went out as JSON with the exit code, the evidence id and a file's paging
 * fields last, and the shared bound kept its first 32,000 characters: any output past about 23,700
 * to 31,700 characters lost exactly what says how it went, and the code agent has no way to read
 * the rest. Here the verdict sits in the first line, the start and the end of the output are kept
 * (errors and summaries print last), and a line says how much of the middle was left out.
 *
 * Pure: plain text in, plain text out. The tools hand in their fields; nothing here knows a sandbox.
 */

/** The most one of these results shows the model: under the shared bound of 32,000. */
const resultViewChars = 31_000;

/** What the cut keeps of the start of an output; the rest of the room goes to its end. */
const headChars = 4_000;
/** Room kept for the line that says what the cut left out. */
const cutNoteRoom = 160;

function plural(count: number, one: string, many: string) {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * `text` held to `budget` characters by cutting its middle: its first part up to `headChars` and
 * its last part, each at a line's end where one is near, with one line between them that says how
 * many characters were left out. Text that fits comes back as it was.
 */
function middleCut(text: string, budget: number) {
  if (text.length <= budget) return text;
  const room = Math.max(0, budget - cutNoteRoom);
  const headRoom = Math.min(headChars, Math.floor(room / 4));
  const tailRoom = room - headRoom;
  let head = text.slice(0, headRoom);
  const headEnd = head.lastIndexOf("\n");
  if (headEnd > headRoom / 2) head = head.slice(0, headEnd + 1);
  let tail = text.slice(text.length - tailRoom);
  const tailStart = tail.indexOf("\n");
  if (tailStart !== -1 && tailStart < tailRoom / 4) {
    tail = tail.slice(tailStart + 1);
  }
  const left = text.length - head.length - tail.length;
  return `${head}${head.endsWith("\n") ? "" : "\n"}[… ${plural(left, "character", "characters")} of the middle left out here: the start is above and the end below …]\n${tail}`;
}

/** Text that has to end within `chars`, keeping its end: a traceback, the tail of stderr. */
function endOf(text: string, chars: number) {
  return text.length <= chars
    ? text
    : `[… the first ${String(text.length - chars)} characters left out …]\n${text.slice(-chars)}`;
}

/** Sections, each a header and its text, joined and held to the room left. */
function joined(parts: readonly (string | undefined)[]) {
  return parts.filter((part) => part !== undefined && part !== "").join("\n");
}

/**
 * A shell command's result: the verdict line, a still-running command's notes, then eve's own text
 * of the output (stdout's tail, `[stderr]`, `[exit code: N]`) with its middle cut.
 */
export function commandView(input: {
  readonly status: "completed" | "running";
  readonly exitCode?: number | undefined;
  readonly evidenceId?: string | undefined;
  readonly stdoutChars: number;
  readonly stderrChars: number;
  /** eve's own text of the output, with nothing of ours in it. */
  readonly body: string;
  /** What a command past its wait is told: eve's message on checking it, and ours. */
  readonly notes?: readonly string[] | undefined;
}) {
  const verdict = [
    input.status === "running"
      ? "still running"
      : `exit code ${String(input.exitCode ?? "unknown")}`,
    input.evidenceId === undefined
      ? undefined
      : `evidence_id: ${input.evidenceId}`,
    `stdout ${String(input.stdoutChars)} characters${input.status === "running" ? " so far" : ""}, stderr ${String(input.stderrChars)}`,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
  const head = joined([`[${verdict}]`, ...(input.notes ?? [])]);
  return joined([
    head,
    middleCut(input.body, resultViewChars - head.length - 1),
  ]);
}

/**
 * A Python cell's result: whether it ran, its evidence id, its time and its session first; then the
 * traceback; then stderr's end, stdout with its middle cut, and the cell's last value.
 */
export function cellView(input: {
  readonly ok: boolean;
  readonly evidenceId?: string | undefined;
  readonly seconds?: number | undefined;
  readonly session?: string | undefined;
  readonly project?: string | undefined;
  readonly error?: string | undefined;
  readonly stderr?: string | undefined;
  readonly stdout?: string | undefined;
  readonly result?: string | undefined;
  readonly notKept?: readonly string[] | undefined;
}) {
  const verdict = [
    input.ok ? "ran" : "stopped with an error",
    input.evidenceId === undefined
      ? undefined
      : `evidence_id: ${input.evidenceId}`,
    input.seconds === undefined ? undefined : `${String(input.seconds)} s`,
    input.session === undefined ? undefined : `session ${input.session}`,
    input.project === undefined ? undefined : `project ${input.project}`,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
  const fixed = joined([
    `[${verdict}]`,
    input.error ? `[error]\n${endOf(input.error, 6000)}` : undefined,
    input.stderr ? `[stderr]\n${endOf(input.stderr, 4000)}` : undefined,
    input.notKept && input.notKept.length > 0
      ? `[not kept for the next cell: ${input.notKept.join(", ")}]`
      : undefined,
  ]);
  const result = input.result
    ? `[result]\n${middleCut(input.result, 8000)}`
    : undefined;
  const room = resultViewChars - fixed.length - (result?.length ?? 0) - 12;
  return joined([
    fixed,
    input.stdout ? `[stdout]\n${middleCut(input.stdout, room)}` : undefined,
    result,
  ]);
}

/** The number eve wrote before a line it read ("12: text"), or undefined for a line without one. */
function numberOf(line: string | undefined) {
  const match = /^(\d+): /u.exec(line ?? "");
  return match ? Number(match[1]) : undefined;
}

/**
 * A text file's lines as eve read them ("N: text"), with where they sit in the file first. A cut
 * keeps whole lines from the start and the end and names the lines it left out, with the offset
 * and limit that read them.
 */
export function fileView(input: {
  readonly path: string;
  readonly content: string;
  readonly totalLines: number;
  readonly nextOffset?: number | undefined;
  readonly truncated: boolean;
}) {
  const lines = input.content === "" ? [] : input.content.split("\n");
  const first = numberOf(lines[0]);
  const last = numberOf(lines.at(-1));
  const where = [
    first === undefined || last === undefined
      ? `${plural(lines.length, "line", "lines")} of ${String(input.totalLines)}`
      : `lines ${String(first)} to ${String(last)} of ${String(input.totalLines)}`,
    input.nextOffset === undefined
      ? input.truncated
        ? "cut short"
        : "the whole file"
      : `next offset ${String(input.nextOffset)}`,
    input.path,
  ].join(" · ");
  const head = `[${where}]`;
  const room = resultViewChars - head.length - 1;
  if (input.content.length <= room) return joined([head, input.content]);
  const noteRoom = cutNoteRoom;
  const headRoom = Math.min(headChars, Math.floor((room - noteRoom) / 4));
  const tailRoom = room - noteRoom - headRoom;
  const kept: string[] = [];
  let used = 0;
  let index = 0;
  for (; index < lines.length; index += 1) {
    const size = (lines[index] ?? "").length + 1;
    if (used + size > headRoom) break;
    kept.push(lines[index] ?? "");
    used += size;
  }
  const ending: string[] = [];
  used = 0;
  let back = lines.length - 1;
  for (; back >= index; back -= 1) {
    const size = (lines[back] ?? "").length + 1;
    if (used + size > tailRoom) break;
    ending.unshift(lines[back] ?? "");
    used += size;
  }
  const from = numberOf(lines[index]);
  const to = numberOf(lines[back]);
  const note =
    from !== undefined && to !== undefined
      ? `[… lines ${String(from)} to ${String(to)} left out here: read them with offset ${String(from)} and limit ${String(to - from + 1)} …]`
      : `[… ${plural(back - index + 1, "line", "lines")} of the middle left out here …]`;
  return joined([head, kept.join("\n"), note, ending.join("\n")]);
}

/** The length the cut is measured against: what eve would have shown the model, in characters. */
export function shownChars(parts: readonly (string | null | undefined)[]) {
  return parts.reduce((sum, part) => sum + (part?.length ?? 0), 0);
}
