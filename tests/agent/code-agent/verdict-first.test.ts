/**
 * CH-VERDICT-FIRST's seven cases (coding-harness review area 1, amended; consolidated plan 3.4
 * BG3-X; decision CJ3), on eve rc.8's own code: each command runs through eve's real `bash`, on a
 * machine faked at eve's sandbox seam only (the process's streams and its exit code), then our
 * wrapper renders what the model reads, and the shared bound (`boundToolResults`, 32,000
 * characters) holds it as it does on the code agent's every call. The model's text must carry the
 * exit code, the evidence id and stdout's last line; a running command's, eve's way to check on it
 * and our note; a file read's, `nextOffset` and `totalLines`. Today at least 5 of the 7 fail.
 *
 * The cases: stdout of 10,000, 32,000, 40,000 and 102,400 characters; a quoted CSV of 24,000; one
 * command still running past its wait; and one default read of a file past 51,200 bytes, in the
 * shape eve rc.8's `read-file.js` returns (its `loadContext` needs a live session, so the shape is
 * built here line for line as that file builds it). Made-up data only.
 *
 * Only modules main already has are imported, so the same file reads today's behaviour.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { bash as eveBash } from "eve/tools/bash";
import type { ToolModelOutput } from "eve/tools";
import type { BashToolOutput } from "eve/tools/bash";
import type { ReadFileToolOutput } from "eve/tools/read_file";
import type { JsonValue } from "@core/control-plane/types";
import { boundToolResults } from "@core/turn/tool-results";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { default: bashTool } =
  await import("@agent/subagents/code-agent/tools/bash");
const { default: readFileTool } =
  await import("@agent/subagents/code-agent/tools/read_file");
const { default: pythonTool } =
  await import("@agent/subagents/code-agent/tools/python_session");

const encoder = new TextEncoder();

function stream(text: string, open = false) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (text !== "") controller.enqueue(encoder.encode(text));
      if (!open) controller.close();
    },
  });
}

/**
 * A machine whose one process prints `stdout` and `stderr` and exits with `exitCode`, or, when
 * `running`, is still going past the wait: eve then claims it as a background job with `run`, and
 * this answers that claim as a shell would, with its process group and the tails of its output.
 */
function machineFor(input: {
  readonly stdout: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly running?: boolean;
}) {
  const stderr = input.stderr ?? "";
  const machine = fakeMachine((command) => {
    const claim = /eve-bash:([0-9a-f]+)/u.exec(command);
    if (claim) {
      return {
        exitCode: 0,
        stdout: `eve-bash:${claim[1] ?? ""} 4242 ${String(encoder.encode(input.stdout).byteLength)} ${String(encoder.encode(stderr).byteLength)}\n${input.stdout}`,
        stderr,
      };
    }
    // eve asks whether a long output's full copy is kept on the machine: it is.
    if (command.startsWith("test -f"))
      return { exitCode: 0, stdout: "", stderr: "" };
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  return {
    ...machine,
    sandbox: {
      ...machine.sandbox,
      spawn: () =>
        Promise.resolve({
          stdout: stream(input.stdout, input.running),
          stderr: stream(stderr, input.running),
          wait: () =>
            input.running === true
              ? new Promise<{ exitCode: number }>(() => undefined)
              : Promise.resolve({ exitCode: input.exitCode ?? 0 }),
          kill: () => Promise.resolve(),
        }),
    },
  };
}

/** Lines of one width, numbered, ending in a line of their own: what a script prints. */
function printed(chars: number, last: string) {
  const lines: string[] = [];
  let size = 0;
  for (let row = 1; size < chars - last.length - 1; row += 1) {
    const line = `row ${String(row).padStart(5, "0")}: amount=${String(1000 + (row % 997))}.25, ok`;
    lines.push(line);
    size += line.length + 1;
  }
  return `${lines.join("\n")}\n${last}\n`;
}

/**
 * A quoted CSV, as an export with every field quoted writes one: short fields, so its quotes are
 * about a third of its characters, the density at which the review found the id lost past 23,711.
 */
function quotedCsv(chars: number, last: string) {
  const lines = ['"id","date","type","amt","cur"'];
  let size = lines[0]?.length ?? 0;
  for (let row = 1; size < chars - last.length - 1; row += 1) {
    const line = `"${String(row % 1000).padStart(3, "0")}","04-${String((row % 28) + 1).padStart(2, "0")}","${row % 3 === 0 ? "CR" : "DR"}","${String(100 + (row % 900))}","INR"`;
    lines.push(line);
    size += line.length + 1;
  }
  return `${lines.join("\n")}\n${last}\n`;
}

/** What eve's real `bash` returns for the command on this machine. */
async function run(
  machine: ReturnType<typeof machineFor>,
  timeout?: number
): Promise<BashToolOutput> {
  const context = onMachine(toolContextFor({ toolName: "bash" }), machine);
  const result = await eveBash.execute(
    { command: "python3 /workspace/projects/statement/run.py", timeout },
    context
  );
  if (Symbol.asyncIterator in result) throw new Error("a stream of results");
  return result;
}

/** A part's output as the bound hands it on: its words, or a JSON value the model reads as JSON. */
const shownOutputSchema = z.object({
  output: z.object({
    type: z.string(),
    value: z.union([z.string(), z.json()]).optional(),
  }),
});

/**
 * The text the model reads of one result, after the shared bound, as the code agent's calls hold
 * it. A tool with no renderer of its own goes as the framework sends it: its output as JSON.
 */
function modelText(
  toolName: string,
  output: ToolModelOutput | undefined,
  raw?: JsonValue
) {
  const shown = output ?? { type: "json" as const, value: raw ?? null };
  const { prompt } = boundToolResults(
    [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName,
            output: shownOutputSchema.shape.output.parse(shown),
          },
        ],
      },
    ],
    { canReadOn: false }
  );
  const content = prompt[0]?.content;
  const { value } = shownOutputSchema.parse(
    Array.isArray(content) ? content[0] : undefined
  ).output;
  const words = z.string().safeParse(value);
  return words.success ? words.data : JSON.stringify(value);
}

const evidenceId = "e7k2m9q4";

/** What the bash wrapper hands the model for one of eve's results, with its evidence id. */
async function bashText(result: BashToolOutput) {
  const shown = await bashTool.toModelOutput?.({
    ...result,
    evidence_id: evidenceId,
  });
  return modelText("bash", shown);
}

function carriesExitCode(text: string, code: number) {
  return (
    text.includes(`exit code ${String(code)}`) ||
    text.includes(`exit code: ${String(code)}`) ||
    text.includes(`"exitCode":${String(code)}`)
  );
}

/**
 * A default read of a text file, line for line as eve rc.8's `execution/sandbox/read-file.js`
 * builds it: up to 2,000 lines, each `N: text`, cut before 51,200 bytes, with `nextOffset` when it
 * stopped short of the end.
 */
function defaultRead(
  path: string,
  lines: readonly string[]
): ReadFileToolOutput {
  const shown: string[] = [];
  let bytes = 0;
  let cut = false;
  for (const [index, line] of lines.slice(0, 2000).entries()) {
    const text = `${String(index + 1)}: ${line}`;
    const size = encoder.encode(text).byteLength + 1;
    if (bytes + size > 51_200 && shown.length > 0) {
      cut = true;
      break;
    }
    shown.push(text);
    bytes += size;
  }
  const end = shown.length;
  return end < lines.length || cut
    ? {
        content: shown.join("\n"),
        nextOffset: end + 1,
        path,
        totalLines: lines.length,
        truncated: true,
      }
    : {
        content: shown.join("\n"),
        path,
        totalLines: lines.length,
        truncated: false,
      };
}

describe("CH-VERDICT-FIRST: the model reads each result's verdict (7 cases)", () => {
  it.each([
    { chars: 10_000, exitCode: 0 },
    { chars: 32_000, exitCode: 1 },
    { chars: 40_000, exitCode: 0 },
    { chars: 102_400, exitCode: 2 },
  ])(
    "stdout of $chars characters, exit code $exitCode",
    async ({ chars, exitCode }) => {
      const last = `TOTAL 48210.50 over ${String(chars)} characters`;
      const result = await run(
        machineFor({
          stdout: printed(chars, last),
          stderr:
            exitCode === 0
              ? ""
              : "Traceback (most recent call last):\n  File \"run.py\", line 41, in <module>\nKeyError: 'amount'\n",
          exitCode,
        })
      );
      const text = await bashText(result);
      expect(carriesExitCode(text, exitCode), "the exit code").toBe(true);
      expect(text.includes(evidenceId), "the evidence id").toBe(true);
      expect(text.includes(last), "stdout's last line").toBe(true);
    }
  );

  it("a quoted CSV of 24,000 characters", async () => {
    const last = '"999","06-30","CR","18402","INR"';
    const result = await run(machineFor({ stdout: quotedCsv(24_000, last) }));
    const text = await bashText(result);
    expect(carriesExitCode(text, 0), "the exit code").toBe(true);
    expect(text.includes(evidenceId), "the evidence id").toBe(true);
    expect(
      text.includes(last) || text.includes(JSON.stringify(last).slice(1, -1)),
      "stdout's last line"
    ).toBe(true);
  });

  it("one command still running past its wait", async () => {
    const last = "processed 1200 of 5000 rows";
    const result = await run(
      machineFor({ stdout: `starting\n${last}\n`, running: true }),
      1
    );
    expect(result.status).toBe("running");
    const text = await bashText(result);
    expect(text.includes(evidenceId), "the evidence id").toBe(true);
    expect(text.includes("kill -- -4242"), "eve's way to check on it").toBe(
      true
    );
    expect(
      text.includes("It is still running on this job's machine"),
      "our note"
    ).toBe(true);
    expect(text.includes(last), "stdout's last line so far").toBe(true);
  }, 10_000);

  it("one default read_file of 51,200 bytes", async () => {
    const lines = Array.from(
      { length: 3000 },
      (_, row) =>
        `2026-04-${String((row % 28) + 1).padStart(2, "0")},UPI/${String(400_000 + row)},${String(100 + (row % 900))}.50`
    );
    const read = defaultRead("/workspace/in/statement.csv", lines);
    expect(read.content.length).toBeGreaterThan(50_000);
    const shown = await readFileTool.toModelOutput?.(read);
    const text = modelText("read_file", shown);
    const offset = String(read.nextOffset ?? 0);
    expect(
      new RegExp(`next ?offset\\D{0,3}${offset}\\b`, "iu").test(text),
      "nextOffset"
    ).toBe(true);
    expect(
      new RegExp(
        `(?:of |totalLines\\D{0,3})${String(read.totalLines)}\\b`,
        "u"
      ).test(text),
      "totalLines"
    ).toBe(true);
  });
});

describe("what the model reads fits the bound, and keeps eve's own form", () => {
  it("every rendered result is at most 31,000 characters, so the shared bound never cuts it", async () => {
    const results = await Promise.all(
      [32_000, 40_000, 102_400].map((chars) =>
        run(machineFor({ stdout: printed(chars, "end"), exitCode: 1 }))
      )
    );
    const shownAll = await Promise.all(
      results.map((result) =>
        Promise.resolve(
          bashTool.toModelOutput?.({ ...result, evidence_id: evidenceId })
        )
      )
    );
    for (const [index, shown] of shownAll.entries()) {
      expect(shown?.type).toBe("error-text");
      const text = modelText("bash", shown);
      expect(text.length).toBeLessThanOrEqual(31_000);
      expect(text.split("\n")[0]).toBe(
        `[exit code 1 · evidence_id: ${evidenceId} · stdout ${String(results[index]?.stdout.length)} characters, stderr 0]`
      );
      expect(text).toMatch(/characters of the middle left out here/u);
    }
  });

  it("pins eve rc.8's rendering of a result that is only eve's: text, and an error's type kept", async () => {
    const failed = await run(
      machineFor({ stdout: "x\n", stderr: "boom\n", exitCode: 3 })
    );
    const eve = await eveBash.toModelOutput?.(failed);
    // If an eve upgrade stops recognising its own keys, this fails here rather than in a job.
    expect(eve?.type).toBe("error-text");
    expect(eve?.type === "error-text" ? eve.value : "").toMatch(
      /\[exit code: 3\]$/u
    );
    const ours = await bashTool.toModelOutput?.({
      ...failed,
      evidence_id: evidenceId,
    });
    expect(ours?.type).toBe("error-text");
  });

  it("names the lines a long read left out, with the offset and limit that read them", async () => {
    const lines = Array.from(
      { length: 1990 },
      (_, row) => `${"x".repeat(20)} ${String(row)}`
    );
    const read = defaultRead("/workspace/in/long.txt", lines);
    const shown = await readFileTool.toModelOutput?.(read);
    const text = modelText("read_file", shown);
    expect(text.length).toBeLessThanOrEqual(31_000);
    expect(text.split("\n")[0]).toBe(
      `[lines 1 to ${String(read.content.split("\n").length)} of 1990 · ${read.nextOffset === undefined ? "the whole file" : `next offset ${String(read.nextOffset)}`} · /workspace/in/long.txt]`
    );
    const cut =
      /lines (\d+) to (\d+) left out here: read them with offset (\d+) and limit (\d+)/u.exec(
        text
      );
    expect(cut).not.toBeNull();
    const [, from = "0", to = "0", offset = "", limit = "0"] = cut ?? [];
    expect(offset).toBe(from);
    expect(Number(limit)).toBe(Number(to) - Number(from) + 1);
    // Nothing is lost between what is shown and what it names.
    expect(text).toContain(`\n${String(Number(from) - 1)}: `);
    expect(text).toContain(`\n${String(Number(to) + 1)}: `);
  });
});

/** A cell's output in the tool's own shape, as its execute returns it. */
type CellOutput = Parameters<NonNullable<typeof pythonTool.toModelOutput>>[0];

/** What the model reads of a cell: our renderer, or the framework's JSON when a tool has none. */
async function cellText(output: CellOutput) {
  return modelText(
    "python_session",
    await pythonTool.toModelOutput?.(output),
    // The framework sends what JSON keeps of it: a field left undefined is not sent at all.
    jsonValueSchema.parse(JSON.parse(JSON.stringify(output)))
  );
}

const jsonValueSchema = z.json();

describe("a Python cell reads its verdict first too", () => {
  it("keeps the evidence id, the traceback's last line and the last value past a full stdout and stderr", async () => {
    const text = await cellText({
      ok: false,
      project: "statement",
      result: `${"r".repeat(7990)}END-VALUE`,
      stdout: printed(24_000, "stdout ends here"),
      stderr: printed(24_000, "stderr ends here"),
      error:
        "Traceback (most recent call last):\n  File \"<cell>\", line 7, in <module>\nKeyError: 'amount'",
      session: "running",
      not_kept: undefined,
      seconds: 2.4,
      evidence_id: evidenceId,
      no_network: undefined,
    });
    expect(text.length).toBeLessThanOrEqual(31_000);
    expect(text.includes(evidenceId), "the evidence id").toBe(true);
    expect(text.includes("KeyError: 'amount'"), "the traceback's end").toBe(
      true
    );
    expect(text.includes("stderr ends here"), "stderr's end").toBe(true);
    expect(text.includes("stdout ends here"), "stdout's end").toBe(true);
    expect(text.includes("END-VALUE"), "the last value").toBe(true);
  });

  it("says plainly when nothing ran", async () => {
    const text = await cellText({
      ok: false,
      message: "Only a code job can run this.",
    });
    expect(text).toContain("Only a code job can run this.");
  });
});
