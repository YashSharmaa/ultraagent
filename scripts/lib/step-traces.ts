/**
 * Our own e2e and stress runs as step runs the step checker can score (STC5). An e2e run keeps
 * the model's request on the wire, and its `input` is the whole run so far: the person's words,
 * every tool call the model made and what came back. This reads that list into steps, with each
 * tool's effect from the tools table, so a run needs no new recording of its own.
 *
 * It only ever reads made-up content: e2e and stress runs speak for made-up people.
 */
import { z } from "zod";
import { tools } from "@config/tools";
import type { JsonValue } from "@core/control-plane/types";
import type { Step, StepEffect, StepRun } from "@core/steps/run";
import { stepRunSchema } from "@core/steps/run";

/** A tool's effect from the tools table, with a `*` prefix row covering its family. */
export function effectOf(name: string): StepEffect | undefined {
  const table: Readonly<Record<string, { readonly effectClass: StepEffect }>> =
    tools;
  const own = Object.hasOwn(table, name) ? table[name] : undefined;
  if (own !== undefined) return own.effectClass;
  const prefix = Object.keys(table)
    .filter((key) => key.endsWith("*") && name.startsWith(key.slice(0, -1)))
    .toSorted((a, b) => b.length - a.length)[0];
  return prefix === undefined ? undefined : table[prefix]?.effectClass;
}

const textPart = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
});
const messageItem = z.looseObject({
  type: z.literal("message").optional(),
  role: z.enum(["user", "assistant", "system", "developer"]),
  content: z.union([z.string(), z.array(textPart)]),
});
const callItem = z.looseObject({
  type: z.literal("function_call"),
  name: z.string(),
  arguments: z.string(),
  call_id: z.string(),
});
const outputItem = z.looseObject({
  type: z.literal("function_call_output"),
  call_id: z.string(),
  output: z.json(),
});
/** What an output that says it failed looks like: an `error`, or `ok: false`. */
const failureMarks = z.looseObject({
  error: z.json().optional(),
  ok: z.json().optional(),
});

const textOf = (content: z.infer<typeof messageItem>["content"]) =>
  Array.isArray(content)
    ? content.map((part) => part.text ?? "").join("\n")
    : content;

function parsedJson(text: string): JsonValue {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    return text;
  }
}

/** What a tool's output says about whether it worked, read from its shape and not its words. */
function outputOf(output: JsonValue) {
  const asText = z.string().safeParse(output);
  const text = asText.success ? asText.data : JSON.stringify(output);
  const marks = failureMarks.safeParse(
    asText.success ? parsedJson(asText.data) : output
  );
  const ok =
    !marks.success ||
    (marks.data.error === undefined && marks.data.ok !== false);
  return { ok, text: text.slice(0, 4000) };
}

/**
 * One request's `input` as a run: the first person's words are the task, a function call is a
 * step with its output beside it, an assistant's words are a reply (an ask when they end on a
 * question), and later person words sit between steps unscored.
 */
export function stepRunFromWire(
  id: string,
  input: readonly JsonValue[]
): StepRun {
  const steps: Step[] = [];
  const byCall = new Map<string, number>();
  let task: string | undefined;
  for (const raw of input) {
    const message = messageItem.safeParse(raw);
    const call = callItem.safeParse(raw);
    const output = outputItem.safeParse(raw);
    if (message.success) {
      const { role } = message.data;
      const words = textOf(message.data.content).trim();
      if (words === "" || role === "system" || role === "developer") continue;
      if (role === "user") {
        if (task === undefined) task = words;
        else steps.push({ kind: "person", text: words.slice(0, 4000) });
      } else {
        steps.push({
          kind: words.endsWith("?") ? "ask" : "reply",
          text: words.slice(0, 4000),
        });
      }
    } else if (call.success) {
      byCall.set(call.data.call_id, steps.length);
      steps.push({
        kind: "tool",
        tool: call.data.name,
        input: parsedJson(call.data.arguments),
        effect: effectOf(call.data.name),
      });
    } else if (output.success) {
      const at = byCall.get(output.data.call_id);
      const step = at === undefined ? undefined : steps[at];
      if (at !== undefined && step?.kind === "tool") {
        steps[at] = { ...step, result: outputOf(output.data.output) };
      }
    }
  }
  return stepRunSchema.parse({ id, task: task ?? "(no task)", steps });
}

const keyOf = (value: JsonValue) => JSON.stringify(value);

/**
 * The last request of each run in a trace file (VR item 4): each request repeats the run so far,
 * so a request whose input the next one starts with is the same run, earlier, and is left out.
 * Lines are in the order they were sent; runs that interleave are each kept whole at their last.
 */
export function lastOfEachRun<
  T extends { readonly input: readonly JsonValue[] },
>(lines: readonly T[]): T[] {
  const startsWith = (
    longer: readonly JsonValue[],
    shorter: readonly JsonValue[]
  ) =>
    longer.length > shorter.length &&
    shorter.every((item, index) => {
      const other = longer[index];
      return other !== undefined && keyOf(other) === keyOf(item);
    });
  return lines.filter(
    (line, index) =>
      !lines
        .slice(index + 1)
        .some((later) => startsWith(later.input, line.input))
  );
}
