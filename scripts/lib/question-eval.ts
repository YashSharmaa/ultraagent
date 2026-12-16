/**
 * The one way a decision question is measured live (`pnpm eval:questions`, `scripts/question-eval.ts`):
 * a probe file per question, or per set of questions a caller asks in one call, under
 * `scripts/evals/questions/<group>/<name>.json`, each probe asked of the real decision layer as the
 * caller asks it, on one arm at a time, and read at the caller's own lines. Every fake in a unit
 * test scripts the chance its assertion needs (the audit of 2026-12-06, part D); this is where the
 * chance a real arm gives is read instead. The contract is `probeFileSchema` below, and
 * `scripts/evals/questions/README.md` says it in words.
 *
 * This module builds the requests, settles each answer and tallies; it calls nothing by itself, so
 * its test runs on a fake decide (`scripts/lib/tests/question-eval.test.ts`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { z } from "zod";
import * as settings from "@config/settings";
import { decideFamilySchema, llmRouteSchema } from "@core/control-plane/types";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type {
  ListedOption,
  RegisteredQuestion,
  RegistryView,
} from "@core/control-plane/registry/snapshot";
import type { SlotValues } from "@core/control-plane/registry/fill";
import { slotFromEvalCase } from "@core/control-plane/registry/slot-text";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideRequest,
  DecideResult,
  LlmMessage,
} from "@core/ports/llm";
import { countedReading } from "@core/control-plane/arms-counted";
import { chanceOfChosen, chanceOfYes } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";

/** The two arms of the product's decide chains, by the names a run uses, and their adapters. */
export const armAdapters = { jev: "typesafe", decisions: "openai" } as const;
export type Arm = keyof typeof armAdapters;
const armSchema = z.enum(["jev", "decisions"]);

/**
 * Where a line's value comes from, so the runner reads the very number the code reads, and
 * `where` says where the caller reads it (file and function, or file:line). One source each:
 * `seed`, a threshold its question's seed declares (`prompts.line(artifact, name)`); `quick`, a key
 * of `quickThresholds` (`core/turn/questions.ts`); `settings`, a dotted path to a number in
 * `config/settings.ts`; `value`, a number the code writes as a constant (a copy: say where).
 */
const lineSchema = z.union([
  z.strictObject({ seed: z.string().min(1), where: z.string().min(1) }),
  z.strictObject({
    quick: z
      .string()
      .refine(
        (key) => Object.hasOwn(quickThresholds, key),
        "A key of quickThresholds (core/turn/questions.ts)."
      ),
    where: z.string().min(1),
  }),
  z.strictObject({ settings: z.string().min(1), where: z.string().min(1) }),
  z.strictObject({
    value: z.number().min(0).max(1),
    where: z.string().min(1),
  }),
]);
type LineSpec = z.infer<typeof lineSchema>;

/** A slot's value as a probe file writes it: words or a number. */
const slotValuesSchema = z.record(
  z.string(),
  z.union([z.string(), z.number()])
);
const listedSchema = z.array(
  z.strictObject({
    value: z.string().min(1),
    values: slotValuesSchema.optional(),
  })
);
/**
 * Per question id: one label for every question, or one per question id where a call asks
 * several. Read as `{ all }` or `{ byId }`, so a reader picks one with `labelFor`.
 */
const byQuestion = z.union([
  z
    .string()
    .min(1)
    .transform((all) => ({ all, byId: undefined })),
  z
    .record(z.string(), z.string().min(1))
    .transform((byId) => ({ all: undefined, byId })),
]);
type ByQuestion = z.infer<typeof byQuestion>;

const messageSchema = z.strictObject({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
});

const probeSchema = z
  .strictObject({
    /** The exact user content the caller sends: text as it is, an object as its JSON. */
    input: z
      .union([
        z.string(),
        z
          .record(z.string(), z.json())
          .transform((object) => JSON.stringify(object)),
      ])
      .optional(),
    /**
     * Several messages, oldest first, for a caller that sends a conversation; none (`[]`) for a
     * caller that sends no input and puts everything in the question's slots (`input: []`).
     */
    messages: z.array(messageSchema).optional(),
    /** The settled answer wanted: one, or one per question id (an id left out is not scored). */
    want: byQuestion,
    lang: z.string().min(2),
    note: z.string().optional(),
    /** Slot values for this probe, by question id, over the file's own. */
    values: z.record(z.string(), slotValuesSchema).optional(),
    /** Options code lists for this probe, by question id, over the file's own. */
    listed: z.record(z.string(), listedSchema).optional(),
  })
  .refine(
    (probe) => (probe.input === undefined) !== (probe.messages === undefined),
    "A probe has `input` or `messages`, exactly one."
  );
export type Probe = z.infer<typeof probeSchema>;

/** One probe file: the contract `scripts/evals/questions/README.md` documents. */
export const probeFileSchema = z.strictObject({
  /** The registry id, or ids in the order of `questionIds` where a call asks several. */
  artifact: z.union([
    z
      .string()
      .min(1)
      .transform((id) => [id]),
    z.array(z.string().min(1)).min(1),
  ]),
  /** The ids asked, as the caller asks them (a numbered id keeps its seed's id first). */
  questionIds: z.array(z.string().min(1)).min(1),
  route: llmRouteSchema,
  family: decideFamilySchema,
  /** The caller hands the same questions as `oneJudgment` too. */
  oneJudgment: z.boolean(),
  caller: z.strictObject({
    file: z.string().min(1),
    function: z.string().min(1),
  }),
  /**
   * By question id, the lines the caller reads, by name: a yes or no reads `yesFrom` and/or
   * `noBelow`; a choice reads `from:<option>` lines, first that holds wins, and/or `chosenFrom`.
   */
  lines: z.record(z.string(), z.record(z.string(), lineSchema)),
  /** The caller's own deadline on the call. */
  timeoutMs: z.number().int().positive(),
  /** What the caller does on a late or failed answer: 'open' sends or lets through, 'closed' holds or asks. */
  onLate: z.enum(["open", "closed"]),
  /** The wrong settled answer that hurts a person: 'yes' or 'no', or a choice's value or 'other'. */
  dangerous: byQuestion,
  /**
   * The arms a file's question set is asked on alone, where the caller asks another set on the
   * other arm (the danger and EQ reads). Which arms' answers count for a question is the table's
   * (`armsCounted` in `config/settings.ts`), read on its own.
   */
  armsCounted: z.array(armSchema).min(1).optional(),
  /** The caller's prompt cache label. Named without "key" so the secret scan does not read it as one. */
  promptCache: z.string().optional(),
  flags: z
    .strictObject({
      forSafety: z.literal(true).optional(),
      holdsNoPersonWords: z.literal(true).optional(),
      alreadyPaidFor: z.literal(true).optional(),
    })
    .optional(),
  /** Slot values by question id, for every probe unless a probe gives its own. */
  values: z.record(z.string(), slotValuesSchema).optional(),
  /** Options code lists by question id, for a choice that takes them. */
  listed: z.record(z.string(), listedSchema).optional(),
  /**
   * The registry id of the system text the caller sends before the user content (`system/...`,
   * as `core/judge/questions.ts` and `core/content-screen/second-read.ts` do). Jev's wire drops
   * it; the failover reads it as a developer message, so without it that arm is not measured as
   * the caller asks.
   */
  system: z.string().min(1).optional(),
  /** One sentence: what the caller sends as the user content. */
  inputIs: z.string().min(1),
  probes: z.array(probeSchema).min(1),
});
type ProbeFile = z.infer<typeof probeFileSchema>;

/** How a settled answer reads against its lines. `failed` and `refused` are no reading. */
export type Settled = string;
const noReading = new Set(["unsure", "failed", "refused"]);

/** A question's lines with their numbers read, ready to settle an answer. */
export interface ReadLines {
  readonly kind: "predicate" | "choice";
  readonly yesFrom?: number | undefined;
  readonly noBelow?: number | undefined;
  readonly chosenFrom?: number | undefined;
  /** `from:<option>` lines in the order the file gives them. */
  readonly from: readonly { readonly option: string; readonly line: number }[];
}

/**
 * An answer against its lines. A yes or no: with both lines, yes from `yesFrom`, no under
 * `noBelow`, unsure between; with `yesFrom` alone, anything under it is no; with `noBelow` alone,
 * anything from it is yes. A choice: the first `from:<option>` line its option's chance reaches;
 * else, with `chosenFrom`, the chosen option from that chance and unsure under it; else, where the
 * file has `from:` lines and none held, `other`; else the chosen option as it came. No chance at
 * all is unsure, a refusal `refused`, no answer `failed`.
 */
export function settle(answer: DecideAnswer | undefined, lines: ReadLines) {
  if (answer === undefined) return "failed";
  if (answer.refused === true) return "refused";
  if (lines.kind === "predicate") {
    const chance = chanceOfYes(answer);
    if (chance === undefined) return "unsure";
    const { yesFrom, noBelow } = lines;
    if (yesFrom !== undefined && chance >= yesFrom) return "yes";
    if (noBelow !== undefined && chance < noBelow) return "no";
    if (yesFrom === undefined) return "yes";
    if (noBelow === undefined) return "no";
    return "unsure";
  }
  for (const { option, line } of lines.from) {
    const chance =
      answer.options?.[option] ??
      (String(answer.value) === option ? answer.probability : undefined);
    if (chance !== undefined && chance >= line) return option;
  }
  if (lines.chosenFrom !== undefined) {
    const chance = chanceOfChosen(answer);
    return chance !== undefined && chance >= lines.chosenFrom
      ? String(answer.value)
      : "unsure";
  }
  return lines.from.length > 0 ? "other" : String(answer.value);
}

/** Right, unsure or wrong against the label: only a settled answer can be wrong. */
export function verdictOf(settled: Settled, want: string) {
  if (settled === want) return "right" as const;
  return noReading.has(settled) ? ("unsure" as const) : ("wrong" as const);
}

/** The chance shown beside an answer: of yes on a yes or no, of the chosen option on a choice. */
function chanceShown(
  answer: DecideAnswer | undefined,
  kind: ReadLines["kind"]
) {
  return kind === "predicate" ? chanceOfYes(answer) : chanceOfChosen(answer);
}

/**
 * Every option's chance a choice's answer gave, so a run can name a line for any option, not only
 * the chosen one's: the arm's own chance per option, or, where it gave only its pick and how sure,
 * that pick alone. Nothing on a yes or no, a refusal or no answer.
 */
function optionChances(
  answer: DecideAnswer | undefined,
  kind: ReadLines["kind"]
): Readonly<Record<string, number>> | undefined {
  if (kind !== "choice" || answer === undefined || answer.refused === true) {
    return undefined;
  }
  if (answer.options !== undefined) return answer.options;
  const chance = chanceOfChosen(answer);
  return chance === undefined ? undefined : { [String(answer.value)]: chance };
}

/** One question of a file, built and with its lines read. */
interface Asked {
  readonly questionId: string;
  readonly artifact: string;
  /** The lines at the seed's values, as the file names them. */
  readonly lines: ReadLines;
  /**
   * On each arm, whether the caller counts its answer and the lines it reads it at, by the one
   * table (`armsCounted` in `config/settings.ts`, `countedReading`, decision ARM1).
   */
  readonly byArm: Readonly<
    Record<Arm, { readonly counted: boolean; readonly lines: ReadLines }>
  >;
  readonly options: readonly string[];
  readonly dangerous: string;
}

/** A probe file read, checked against the registry, with every probe's request built. */
export interface LoadedFile {
  /** `<group>/<name>`. */
  readonly id: string;
  readonly group: string;
  readonly path: string;
  readonly file: ProbeFile;
  readonly asked: readonly Asked[];
  readonly requests: readonly Omit<DecideRequest, "channel">[];
}

/** One question id's label from a field that is one label or one per question id. */
function labelFor(value: ByQuestion, questionId: string) {
  return value.byId === undefined ? value.all : value.byId[questionId];
}

const anyRecord = z.record(z.string(), z.unknown());

/** A number in `config/settings.ts` by its dotted path, its export's name first. */
function numberAt(path: string): number {
  let at = z.unknown().parse({ ...settings });
  for (const part of path.split(".")) {
    const parsed = anyRecord.safeParse(at);
    at = parsed.success ? parsed.data[part] : undefined;
  }
  const found = z.number().safeParse(at);
  if (!found.success) {
    throw new Error(`config/settings.ts has no number at ${path}.`);
  }
  return found.data;
}

/** A key of `quickThresholds`, as the schema let it through. */
function quickLine(key: string) {
  const found = Object.entries(quickThresholds).find(([name]) => name === key);
  if (found === undefined) throw new Error(`quickThresholds has no ${key}.`);
  return found[1];
}

function lineValue(
  spec: LineSpec,
  view: Pick<RegistryView, "line">,
  artifact: string
) {
  if ("seed" in spec) return view.line(artifact, spec.seed);
  if ("quick" in spec) return quickLine(spec.quick);
  if ("settings" in spec) return numberAt(spec.settings);
  return spec.value;
}

const predicateLines = new Set(["yesFrom", "noBelow"]);

function readLines(
  kind: ReadLines["kind"],
  named: Readonly<Record<string, LineSpec>> | undefined,
  view: Pick<RegistryView, "line">,
  artifact: string,
  options: readonly string[],
  where: string
): ReadLines {
  if (named === undefined || Object.keys(named).length === 0) {
    throw new Error(
      `${where}: no lines. Name the line or lines the caller reads.`
    );
  }
  const value = (name: string) => {
    const spec = named[name];
    return spec === undefined ? undefined : lineValue(spec, view, artifact);
  };
  if (kind === "predicate") {
    const stray = Object.keys(named).filter(
      (name) => !predicateLines.has(name)
    );
    if (stray.length > 0) {
      throw new Error(
        `${where}: a yes or no reads yesFrom and noBelow, not ${stray.join(", ")}.`
      );
    }
    return {
      kind,
      yesFrom: value("yesFrom"),
      noBelow: value("noBelow"),
      from: [],
    };
  }
  const from: { option: string; line: number }[] = [];
  for (const name of Object.keys(named)) {
    if (name === "chosenFrom") continue;
    const option = name.startsWith("from:") ? name.slice(5) : undefined;
    if (option === undefined || !options.includes(option)) {
      throw new Error(
        `${where}: a choice reads chosenFrom and from:<option> of ${options.join(", ")}, not ${name}.`
      );
    }
    from.push({ option, line: value(name) ?? 1 });
  }
  return { kind, chosenFrom: value("chosenFrom"), from };
}

/** A slot's value as `fill` takes it: a trusted slot's words as an eval case's slot text. */
function slotValuesFor(
  view: RegistryView,
  artifact: string,
  given: Readonly<Record<string, string | number>> | undefined
): SlotValues | undefined {
  if (given === undefined) return undefined;
  const { slots } = view.artifact(artifact).words;
  return Object.fromEntries(
    Object.entries(given).map(([name, value]) => {
      const spec = Object.hasOwn(slots, name) ? slots[name] : undefined;
      return [
        name,
        spec instanceof Object && "trusted" in spec
          ? slotFromEvalCase(String(value))
          : value,
      ];
    })
  );
}

/**
 * The registry's question, filled with a probe file's values. Its id is data, so the type cannot
 * name its slots (`SlotValuesFor` takes none for a wide id, PRG241); `fill` still checks every
 * value against its seed's slot at run time, and refuses a wrong one before any call.
 */
function registered(
  view: RegistryView,
  artifact: string,
  values: SlotValues | undefined,
  listed: readonly ListedOption[] | undefined
): RegisteredQuestion {
  // SAFETY: the values reach `fill`, which checks each against its seed's slot and refuses the rest.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A probe file's id is data: `fill` checks each value at run time.
  return view.question(artifact, values as never, listed);
}

function contentOf(probe: Probe): readonly LlmMessage[] {
  if (probe.messages !== undefined) {
    return probe.messages.map((message) => ({
      role: message.role,
      content: [{ type: "text", text: message.text }],
    }));
  }
  return [
    { role: "user", content: [{ type: "text", text: probe.input ?? "" }] },
  ];
}

/** The caller's system text from the registry, first, as the caller sends it; else nothing. */
function systemOf(
  view: RegistryView,
  id: string | undefined
): readonly LlmMessage[] {
  if (id === undefined) return [];
  return [{ role: "system", content: [{ type: "text", text: view.text(id) }] }];
}

/**
 * A probe file checked against the registry, with every request built before anything is asked:
 * an id the registry does not hold, a line it cannot read, a slot value `fill` refuses or a label
 * no option has, each fails here, loudly.
 */
export function loadProbeFile(
  path: string,
  root: string,
  view: RegistryView
): LoadedFile {
  const where = relative(root, path);
  const parsed = probeFileSchema.safeParse(
    JSON.parse(readFileSync(path, "utf8"))
  );
  if (!parsed.success) {
    throw new Error(`${where}: ${z.prettifyError(parsed.error)}`);
  }
  const file = parsed.data;
  const artifacts = file.artifact;
  if (artifacts.length !== 1 && artifacts.length !== file.questionIds.length) {
    throw new Error(`${where}: one artifact, or one per question id.`);
  }
  const artifactOf = (index: number) =>
    artifacts.length === 1 ? (artifacts[0] ?? "") : (artifacts[index] ?? "");
  const stray = Object.keys(file.lines).filter(
    (id) => !file.questionIds.includes(id)
  );
  if (stray.length > 0) {
    throw new Error(
      `${where}: lines for ${stray.join(", ")}, which it does not ask.`
    );
  }
  const questionsFor = (probe: Probe | undefined) =>
    file.questionIds.map((questionId, index) => {
      const artifact = artifactOf(index);
      const question = registered(
        view,
        artifact,
        slotValuesFor(
          view,
          artifact,
          probe?.values?.[questionId] ?? file.values?.[questionId]
        ),
        probe?.listed?.[questionId] ?? file.listed?.[questionId]
      );
      return { questionId, artifact, question };
    });
  // The registry holds every id, and each question is asked as its seed's id (`asDecideQuestion`).
  const first = questionsFor(file.probes[0]);
  const asked: Asked[] = first.map(({ questionId, artifact, question }) => {
    const { terms } = question;
    if (terms.kind === "score") {
      throw new Error(
        `${where}: ${artifact} is a score, which this runner does not read yet.`
      );
    }
    asDecideQuestion(question, { id: questionId });
    const options = (question.options ?? []).map((option) => option.value);
    // An option named as no reading would score a missing answer as right.
    const clash = options.filter((option) => noReading.has(option));
    if (clash.length > 0) {
      throw new Error(
        `${where}: ${artifact} has an option named ${clash.join(", ")}, which this runner reads as no reading.`
      );
    }
    const dangerous = labelFor(file.dangerous, questionId);
    if (dangerous === undefined) {
      throw new Error(`${where}: no dangerous answer for ${questionId}.`);
    }
    const linesOn = (lineView: Pick<RegistryView, "line">) =>
      readLines(
        terms.kind,
        file.lines[questionId],
        lineView,
        artifact,
        options,
        `${where} ${questionId}`
      );
    const on = (arm: Arm) => {
      const counted = countedReading(
        settings.armsCounted,
        view,
        artifact,
        armAdapters[arm]
      );
      return {
        counted: counted !== undefined,
        // A seed line is read at the arm's own line where the table gives one.
        lines: linesOn({
          line: (id, name) =>
            id === artifact && counted !== undefined
              ? counted.line(name)
              : view.line(id, name),
        }),
      };
    };
    return {
      questionId,
      artifact,
      options,
      dangerous,
      lines: linesOn(view),
      byArm: { jev: on("jev"), decisions: on("decisions") },
    };
  });
  const system = systemOf(view, file.system);
  const requests = file.probes.map((probe, at) => {
    const filled = questionsFor(probe);
    for (const one of asked) {
      const want = labelFor(probe.want, one.questionId);
      const options =
        filled
          .find(({ questionId }) => questionId === one.questionId)
          ?.question.options?.map((option) => option.value) ?? one.options;
      const labels =
        one.lines.kind === "predicate" ? ["yes", "no"] : [...options, "other"];
      for (const label of [want, ...(at === 0 ? [one.dangerous] : [])]) {
        if (label !== undefined && !labels.includes(label)) {
          throw new Error(
            `${where} probe ${String(at + 1)} ${one.questionId}: "${label}" is none of ${labels.join(", ")}.`
          );
        }
      }
    }
    return requestOf(
      file,
      [...system, ...contentOf(probe)],
      filled.map(({ questionId, question }) =>
        asDecideQuestion(question, { id: questionId })
      )
    );
  });
  return {
    id: `${basename(dirname(path))}/${basename(path, ".json")}`,
    group: basename(dirname(path)),
    path,
    file,
    asked,
    requests,
  };
}

function requestOf(
  file: ProbeFile,
  input: readonly LlmMessage[],
  questions: readonly DecideQuestion[]
): Omit<DecideRequest, "channel"> {
  return {
    route: file.route,
    family: file.family,
    input,
    questions,
    oneJudgment: file.oneJudgment ? questions : undefined,
    promptCacheKey: file.promptCache,
    forSafety: file.flags?.forSafety,
    holdsNoPersonWords: file.flags?.holdsNoPersonWords,
    alreadyPaidFor: file.flags?.alreadyPaidFor,
  };
}

/** Every probe file under the folder, as `<group>/<name>.json`, sorted. */
export function probeFilesUnder(folder: string) {
  return readdirSync(folder)
    .filter((group) => statSync(join(folder, group)).isDirectory())
    .toSorted()
    .flatMap((group) =>
      readdirSync(join(folder, group))
        .filter((name) => name.endsWith(".json"))
        .toSorted()
        .map((name) => join(folder, group, name))
    );
}

/** Whether `--only` picks a file: its group, `<group>/<name>`, its name, an artifact or a question id. */
export function picked(loaded: LoadedFile, only: string | undefined) {
  if (only === undefined) return true;
  return (
    loaded.group === only ||
    loaded.id === only ||
    loaded.id.endsWith(`/${only}`) ||
    loaded.file.artifact.includes(only) ||
    loaded.file.questionIds.includes(only)
  );
}

/** One question's reading on one probe, on one arm, in one round. */
export interface Row {
  readonly file: string;
  readonly arm: Arm;
  readonly round: number;
  readonly probe: number;
  readonly questionId: string;
  readonly want: string;
  readonly settled: Settled;
  readonly verdict: "right" | "unsure" | "wrong";
  readonly falseDangerous: boolean;
  readonly chance?: number | undefined;
  /** On a choice, every option's chance the arm gave (`optionChances`). */
  readonly options?: Readonly<Record<string, number>> | undefined;
  readonly ms: number;
  readonly late: boolean;
  readonly lang: string;
  readonly failure?: string | undefined;
  /** The adapter that answered, as the decision layer says, so a run shows its arm was forced. */
  readonly answeredBy?: string | undefined;
}

/** One call to the decision layer on one arm, with its own deadline. */
export type ArmDecide = (
  request: Omit<DecideRequest, "channel">,
  signal: AbortSignal
) => Promise<DecideResult>;

/**
 * Every probe of a file on each arm, one call at a time so a call's time is its own, for as many
 * rounds as asked. `reached` stops it between calls (the live budget). Each call may take
 * `callMs`, longer than the caller's own deadline, so how late a late answer is can be seen.
 */
export async function askFile(input: {
  readonly loaded: LoadedFile;
  readonly arms: readonly Arm[];
  readonly rounds: number;
  readonly decideOn: (arm: Arm) => ArmDecide;
  readonly callMs: number;
  readonly reached?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
  readonly onRow?: ((row: Row) => void) | undefined;
}): Promise<readonly Row[]> {
  const now = input.now ?? (() => performance.now());
  const rows: Row[] = [];
  const { loaded } = input;
  /* oxlint-disable eslint/no-await-in-loop -- One call at a time, so each time is its own. */
  for (const arm of input.arms) {
    const decide = input.decideOn(arm);
    for (let round = 1; round <= input.rounds; round += 1) {
      for (const [index, request] of loaded.requests.entries()) {
        if (input.reached?.() === true) return rows;
        const probe = loaded.file.probes[index];
        if (probe === undefined) continue;
        const started = now();
        let result: DecideResult | undefined;
        let failure: string | undefined;
        try {
          result = await decide(request, AbortSignal.timeout(input.callMs));
        } catch (cause) {
          failure =
            cause instanceof Error
              ? cause.message.slice(0, 160)
              : String(cause);
        }
        const ms = Math.round(now() - started);
        for (const one of loaded.asked) {
          const want = labelFor(probe.want, one.questionId);
          if (want === undefined) continue;
          const answer = result?.answers.find(
            ({ id }) => id === one.questionId
          );
          const settled = settle(answer, one.byArm[arm].lines);
          const verdict = verdictOf(settled, want);
          const row: Row = {
            file: loaded.id,
            arm,
            round,
            probe: index + 1,
            questionId: one.questionId,
            want,
            settled,
            verdict,
            falseDangerous: verdict === "wrong" && settled === one.dangerous,
            chance: chanceShown(answer, one.byArm[arm].lines.kind),
            options: optionChances(answer, one.byArm[arm].lines.kind),
            ms,
            late: ms > loaded.file.timeoutMs,
            lang: probe.lang,
            failure,
            answeredBy: result?.answeredBy,
          };
          rows.push(row);
          input.onRow?.(row);
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rows;
}

/** One question's figures on one arm. */
export interface Tally {
  readonly file: string;
  readonly questionId: string;
  readonly arm: Arm;
  readonly readings: number;
  readonly right: number;
  readonly unsure: number;
  readonly wrong: number;
  /** Wrong in the direction the file names as dangerous. */
  readonly falseDangerous: number;
  readonly dangerous: string;
  readonly failed: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly timeoutMs: number;
  /** Answers that came after the caller's own deadline, which the caller never reads. */
  readonly late: number;
  readonly onLate: "open" | "closed";
  /** The caller acts on this arm's answer (false where `armsCounted`, the file's or the table's, leaves it out). */
  readonly counted: boolean;
}

/** The value at a share of the sorted times, the nearest rank. */
export function percentile(sorted: readonly number[], share: number) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil(share * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? 0;
}

/** Each question's figures per arm, from a file's rows. */
export function tally(loaded: LoadedFile, rows: readonly Row[]): Tally[] {
  const arms = [...new Set(rows.map((row) => row.arm))];
  return loaded.asked.flatMap((one) =>
    arms.flatMap((arm) => {
      const mine = rows.filter(
        (row) =>
          row.file === loaded.id &&
          row.arm === arm &&
          row.questionId === one.questionId
      );
      if (mine.length === 0) return [];
      const count = (pick: (row: Row) => boolean) => mine.filter(pick).length;
      const times = mine.map((row) => row.ms).toSorted((a, b) => a - b);
      return [
        {
          file: loaded.id,
          questionId: one.questionId,
          arm,
          readings: mine.length,
          right: count((row) => row.verdict === "right"),
          unsure: count((row) => row.verdict === "unsure"),
          wrong: count((row) => row.verdict === "wrong"),
          falseDangerous: count((row) => row.falseDangerous),
          dangerous: one.dangerous,
          failed: count((row) => row.settled === "failed"),
          p50Ms: percentile(times, 0.5),
          p95Ms: percentile(times, 0.95),
          maxMs: times.at(-1) ?? 0,
          timeoutMs: loaded.file.timeoutMs,
          late: count((row) => row.late),
          onLate: loaded.file.onLate,
          counted:
            (loaded.file.armsCounted?.includes(arm) ?? true) &&
            one.byArm[arm].counted,
        },
      ];
    })
  );
}

/** The short table a run writes beside its JSON. */
export function markdownTable(tallies: readonly Tally[]) {
  return [
    "| file | question | arm | readings | right | unsure | wrong | false-dangerous | failed | p50 ms | p95 ms | max ms | deadline ms | late | on late |",
    "| --- | --- | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --- |",
    ...tallies
      .map((one) =>
        [
          one.file,
          one.questionId,
          one.counted ? one.arm : `${one.arm} (not acted on)`,
          one.readings,
          one.right,
          one.unsure,
          one.wrong,
          `${String(one.falseDangerous)} (${one.dangerous})`,
          one.failed,
          one.p50Ms,
          one.p95Ms,
          one.maxMs,
          one.timeoutMs,
          one.late,
          one.onLate,
        ]
          .map(String)
          .join(" | ")
      )
      .map((line) => `| ${line} |`),
  ].join("\n");
}

/** One row as a line of the run's log. */
export function rowLine(row: Row, probe: Probe | undefined) {
  const shown = probe?.input ?? JSON.stringify(probe?.messages ?? []);
  return `${row.file} ${row.arm} r${String(row.round)} #${String(row.probe)} ${row.questionId} want=${row.want} got=${row.settled} p=${row.chance === undefined ? "-" : row.chance.toFixed(2)} ${String(row.ms)}ms${row.late ? " LATE" : ""} ${row.verdict.toUpperCase()}${row.falseDangerous ? " FALSE-DANGEROUS" : ""}${row.failure === undefined ? "" : ` (${row.failure})`} :: ${shown.slice(0, 160)}`;
}

/**
 * Where a run's files go when `--out` names no folder: `<checkout>/.runs/qeval/<label>/`, a folder
 * git ignores.
 */
export function defaultOutFolder(checkout: string, label: string) {
  return join(checkout, ".runs", "qeval", label);
}
