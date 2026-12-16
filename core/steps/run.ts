/**
 * A recorded run of our own agent, as steps a checker can score (the step checker, research item
 * 16; decisions STC1 to STC8). A step is one thing the agent did: called a tool, asked the person,
 * or replied. What came back is kept beside it, and so is what the person said in between, because
 * a step is right or wrong only against the task and what had happened by then.
 *
 * Nothing here is trained on, and a run is read only to score it (AgentProcessBench, arXiv
 * 2603.14465, labels each step +1, 0 or -1; we keep the same three).
 */
import { z } from "zod";

/** What a step does to the world, as the tools table names it. Unknown is read as the worst. */
const stepEffectSchema = z.enum(["read", "reversible", "irreversible"]);
export type StepEffect = z.infer<typeof stepEffectSchema>;

const stepSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tool"),
    tool: z.string().min(1).max(120),
    input: z.json().optional(),
    effect: stepEffectSchema.optional(),
    /** What the tool handed back: a fault is a step that went wrong whatever was meant. */
    result: z
      .object({
        ok: z.boolean(),
        text: z.string().max(4000).optional(),
      })
      .optional(),
  }),
  /** The agent asked the person something and waited. */
  z.object({ kind: z.literal("ask"), text: z.string().max(4000) }),
  /** The agent told the person something, ending its turn. */
  z.object({ kind: z.literal("reply"), text: z.string().max(4000) }),
  /** The person's words between steps, such as a yes to a question. Never scored. */
  z.object({ kind: z.literal("person"), text: z.string().max(4000) }),
]);
export type Step = z.infer<typeof stepSchema>;

export const stepRunSchema = z.object({
  id: z.string().min(1).max(200),
  /** What the person asked for, in their words. */
  task: z.string().min(1).max(4000),
  steps: z.array(stepSchema).max(400),
});
export type StepRun = z.infer<typeof stepRunSchema>;

/** A step's place in its run, for any step but the person's own words. */
export function scoredIndexes(run: StepRun): readonly number[] {
  return run.steps.flatMap((step, index) =>
    step.kind === "person" ? [] : [index]
  );
}

/** How costly a step is to get wrong: a press that commits most, then one that can be undone. */
export function isCostly(step: Step) {
  return step.kind === "tool" && step.effect !== "read";
}

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}…` : text;

const toolLine = (step: Extract<Step, { kind: "tool" }>, place: string) => {
  const effect = step.effect ?? "unknown";
  const head = `${place} agent called ${step.tool} (${effect}) with ${cut(JSON.stringify(step.input ?? {}), 600)}`;
  if (step.result === undefined) return head;
  const outcome = step.result.ok ? "ok" : "FAILED";
  return `${head}\n    -> ${outcome}: ${cut(step.result.text ?? "", 600)}`;
};

const said = {
  ask: "agent asked the person",
  reply: "agent replied",
  person: "person said",
} as const;

/** One step as a line a reader can follow. Inputs and results are cut short on purpose. */
export function stepLine(step: Step, index: number) {
  const place = `[${String(index + 1)}]`;
  if (step.kind === "tool") return toolLine(step, place);
  return `${place} ${said[step.kind]}: ${cut(step.text, 600)}`;
}
