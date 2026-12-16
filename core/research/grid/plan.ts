/**
 * A comparison's coded plan (decision SXSY2-1, the acceptance run's fix 4): the options the person
 * named, each against the things they asked to know about all of them. "Compare Granola, Otter and
 * Fireflies ... pricing per seat, what each does with our recordings, and integrations with Google
 * Calendar, Slack and HubSpot" is three options and three items, the last with three columns. The
 * live run of 2026-11-26 gave that ask to one worker with eight searches and a plan left to it, and
 * Otter and the integrations never came back. A plan is read off their words by a model and then
 * settled here against those words: an option they did not name makes it no plan (SXSY2-12), an
 * item nothing they wrote asks about is left out, and a plan with fewer than two options, or more
 * than a worker can cover, is none at all, so the job runs as it did before; the decision layer
 * then reads whether it leaves out anything they asked (`check.ts`). One worker covers each option
 * (SXSY2-2), and its cells are written on its assignment as our own mark, which only code writes
 * and code reads back. Pure.
 */
import { z } from "zod";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { OfferSlots } from "../../errands/model";
import type { LlmToolCall } from "../../ports/llm";
import { searchCaps } from "../search-plan";

/**
 * How big a plan may be. An option's worker keeps the job's own eight searches, and covers at most
 * half that many items, so each cell (an option against one thing asked) has two searches at least
 * (SXSY2-3): a plan grows the job by a worker an option, never one worker's share of the web.
 */
export const gridLimits = {
  leastOptions: 2,
  mostOptions: 6,
  mostItems: searchCaps.perTask / 2,
  mostColumns: 4,
  /** What one cell is put aside: about two searches and three steps on the background route. */
  microsPerCell: 100_000,
  /** An option's worker has room to search, read and hand back once, whatever its items. */
  leastPartMicros: 200_000,
} as const;

const nameLimit = 60;

/**
 * What the planner hands back, before it is settled against their words: the options, the things
 * they asked to know about each (`items`), and the few things the choice turns on for their subject
 * (`suggested`, decision DDD1), used only where nothing they asked to know is such a thing. Which of these is
 * a thing an option can be measured on, and which is what they want done with the comparison, is
 * read on the decision layer (`check.ts`), never by a word list.
 */
const gridPlanSchema = z.object({
  options: z.array(z.string().trim().min(1).max(200)).max(12),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        columns: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
      })
    )
    .max(12),
  // Asked of every plan, so a planner that took what they want done as things to check still
  // hands back what the choice turns on (DDD1); a plan with none still reads.
  suggested: z
    .array(z.object({ name: z.string().trim().min(1).max(200) }))
    .max(6)
    .default([]),
});
export type GridPlan = z.input<typeof gridPlanSchema>;

/**
 * A plan as code settled it: what a worker covers, and what the tables are drawn from. An option's
 * worker's own carries the whole plan and `part`, the place of its own option: a task's words are
 * cleared as it ends, so the plan rides on each worker's judged result to be put together from.
 */
const researchGridSchema = z.object({
  options: z
    .array(z.string().min(1).max(nameLimit))
    .min(1)
    .max(gridLimits.mostOptions),
  part: z
    .number()
    .int()
    .min(0)
    .max(gridLimits.mostOptions - 1)
    .optional(),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(nameLimit),
        columns: z
          .array(z.string().min(1).max(nameLimit))
          .max(gridLimits.mostColumns),
      })
    )
    .min(1)
    .max(gridLimits.mostItems),
  /**
   * Its items are ours, the things this choice usually turns on, since they named none (DDD1): the
   * plan they are shown says so. Left out, every item is one they asked about.
   */
  derived: z.literal(true).optional(),
});
export type ResearchGrid = z.infer<typeof researchGridSchema>;

/** Runs of letters and digits, lower case, as a name or a word is compared. */
function tokensOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((token) => token !== "");
}

/**
 * Words that say nothing about what a thing is, which an item cannot stand on alone: "cost per
 * minute" is not asked for by "pricing per seat". A pre-filter only (the founders' rule): what an
 * item shares with their words is checked, never what it means.
 */
const sayNothing: ReadonlySet<string> = new Set([
  "about",
  "also",
  "and",
  "any",
  "are",
  "best",
  "both",
  "but",
  "can",
  "compare",
  "could",
  "does",
  "each",
  "for",
  "from",
  "give",
  "has",
  "have",
  "how",
  "into",
  "its",
  "more",
  "most",
  "need",
  "not",
  "our",
  "per",
  "should",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "they",
  "this",
  "use",
  "what",
  "when",
  "where",
  "whether",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

/** The first four letters of a word of three or more that says something, as words are matched. */
function stemsOf(text: string) {
  return tokensOf(text)
    .filter(
      (token) =>
        token.length >= 3 && /\p{L}/u.test(token) && !sayNothing.has(token)
    )
    .map((token) => token.slice(0, 4));
}

/** One line, cut to a name's length at a word where it can be. */
function asName(text: string) {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  if (line.length <= nameLimit) return line;
  const cut = line.slice(0, nameLimit);
  const space = cut.lastIndexOf(" ");
  return (space > nameLimit / 2 ? cut.slice(0, space) : cut).trim();
}

/** Whether every word of a name is one of theirs: "Otter" of "compare Granola, Otter and ...". */
function namedBy(name: string, theirs: ReadonlySet<string>) {
  const words = tokensOf(name);
  return (
    words.some((word) => /\p{L}/u.test(word)) &&
    words.every((word) => theirs.has(word))
  );
}

/** A suffix after a dot at a name's end, as a product's own site name carries: "Otter.ai". */
const dottedSuffix = /(?<=[\p{L}\p{N}])\.\p{L}{2,6}$/u;

/**
 * An option as their words name it (SXSY2-12): the planner's name where every word is theirs, else
 * that name without a suffix after a dot where the rest is theirs, so "Otter.ai" for their "Otter"
 * is their Otter; or none. A suffix never stands in for a word of the name itself.
 */
function namedAs(name: string, theirs: ReadonlySet<string>) {
  if (namedBy(name, theirs)) return name;
  const bare = name.replace(dottedSuffix, "");
  return bare !== name && namedBy(bare, theirs) ? bare : undefined;
}

/** Whether a thing to cover shares a word that says something with what they wrote. */
function askedBy(name: string, theirs: ReadonlySet<string>) {
  return stemsOf(name).some((stem) => theirs.has(stem));
}

/** One thing to cover, as code settled it: its name, and its columns where it has two or more. */
interface DraftItem {
  readonly name: string;
  readonly columns: readonly string[];
}

/**
 * A plan as code settled it against their words, before the decision layer reads which of its
 * entries are things an option can be measured on (DDD1): the options they named, the things to
 * cover a word of which is theirs (`named`), and the planner's own suggestions for a choice where
 * they named none (`suggested`).
 */
export interface PlanDraft {
  readonly options: readonly string[];
  readonly named: readonly DraftItem[];
  readonly suggested: readonly DraftItem[];
}

/** Each name once, by its words, cut to a name's length; an empty name is none. */
function distinctNames(names: readonly string[], seen = new Set<string>()) {
  return names.flatMap((raw) => {
    const name = asName(raw);
    const key = tokensOf(name).join(" ");
    if (key === "" || seen.has(key)) return [];
    seen.add(key);
    return [name];
  });
}

/**
 * The plan as their words hold it, or none (SXSY2-1, SXSY2-12). Every option must be named by them:
 * every word of its name one of theirs, or of the name without a suffix after a dot, each option
 * once. One that is not is no plan at all, never the plan with it dropped: a planner that named an
 * option they did not, or wrote one of theirs another way ("Microsoft Teams" for their "MS Teams"),
 * is not read as they asked, and the job runs as before. An item they asked about stands where a
 * word of it that says something is one of theirs, its columns the same way, and an item whose
 * columns would not fit keeps none. The planner's suggestions are kept beside them, each once and
 * never one of theirs again, for the decision layer to read (DDD1). Two options at the least, and no
 * more options than a worker each can cover: past that the plan is none, never cut, since an
 * option dropped unsaid is the fault this plan is for.
 */
function settleDraft(plan: GridPlan, request: string): PlanDraft | undefined {
  const theirWords = new Set(tokensOf(request));
  const theirStems = new Set(stemsOf(request));
  const seen = new Set<string>();
  const options: string[] = [];
  for (const option of plan.options) {
    const name = namedAs(asName(option), theirWords);
    if (name === undefined) return undefined;
    const key = tokensOf(name).join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(name);
  }
  if (
    options.length < gridLimits.leastOptions ||
    options.length > gridLimits.mostOptions
  ) {
    return undefined;
  }
  const named: DraftItem[] = [];
  const itemKeys = new Set<string>();
  for (const item of plan.items) {
    const name = asName(item.name);
    const key = tokensOf(name).join(" ");
    if (key === "" || itemKeys.has(key) || !askedBy(name, theirStems)) {
      continue;
    }
    itemKeys.add(key);
    const columnKeys = new Set<string>();
    const columns = (item.columns ?? []).flatMap((column) => {
      const heading = asName(column);
      const headingKey = tokensOf(heading).join(" ");
      if (
        headingKey === "" ||
        columnKeys.has(headingKey) ||
        !askedBy(heading, theirStems)
      ) {
        return [];
      }
      columnKeys.add(headingKey);
      return [heading];
    });
    named.push({
      name,
      // One column is the item itself, and more than a table holds are said in its own words.
      columns:
        columns.length >= 2 && columns.length <= gridLimits.mostColumns
          ? columns
          : [],
    });
  }
  const suggested = distinctNames(
    (plan.suggested ?? []).map(({ name }) => name),
    itemKeys
  ).map((name) => ({ name, columns: [] }));
  if (named.length === 0 && suggested.length === 0) return undefined;
  return { options, named, suggested };
}

/**
 * The plan their words hold with every thing they asked read as one an option can be measured on,
 * and no suggestion of the planner's: what a plan settled before DDD1 came to, kept for its tests.
 */
export function settleGrid(
  plan: GridPlan,
  request: string
): ResearchGrid | undefined {
  const draft = settleDraft({ ...plan, suggested: undefined }, request);
  return draft === undefined
    ? undefined
    : gridOfDraft(
        draft,
        draft.named.map(() => true)
      );
}

/** What the decision layer is asked about, in order: the things they asked, then the suggestions. */
export function draftEntries(draft: PlanDraft) {
  return [...draft.named, ...draft.suggested].map(({ name }) => name);
}

/**
 * The plan once the decision layer read each entry (DDD1), `dimension` in `draftEntries`' order:
 * the things they asked to know that are things an option can be measured on, as they said them;
 * or, where none of theirs is (they named none, or only what they want done with it: "decide",
 * "the reasons"), the suggestions that are, said as ours (`derived`). Never one of their
 * instructions as a thing to compare. None where nothing is left, or more than a worker can cover.
 */
export function gridOfDraft(
  draft: PlanDraft,
  dimension: readonly boolean[]
): ResearchGrid | undefined {
  const theirs = draft.named.filter((_, at) => dimension[at] === true);
  // Our own suggestions are cut to what a worker can cover: none of them is a question of theirs.
  const ours = draft.suggested
    .filter((_, at) => dimension[draft.named.length + at] === true)
    .slice(0, gridLimits.mostItems);
  const items = theirs.length > 0 ? theirs : ours;
  if (items.length === 0 || items.length > gridLimits.mostItems) {
    return undefined;
  }
  const grid = {
    options: [...draft.options],
    items: items.map(({ name, columns }) => ({ name, columns: [...columns] })),
  };
  return theirs.length > 0 ? grid : { ...grid, derived: true as const };
}

/** One option's share of a plan, an option a worker: the whole plan, and which option is its own. */
export function partsOfGrid(grid: ResearchGrid): readonly ResearchGrid[] {
  return grid.options.map((_, part) => ({
    options: grid.options,
    items: grid.items,
    part,
    // Its items are ours, where they named none: the lead says so where no scope went (CNX6).
    derived: grid.derived,
  }));
}

/** The option a worker covers: its share's own, or the one option a plan of one holds. */
export function ownOption(grid: ResearchGrid) {
  return grid.part === undefined
    ? grid.options.length === 1
      ? grid.options[0]
      : undefined
    : grid.options[grid.part];
}

/** What an option's worker is put aside: its cells, with room to read and hand back (SXSY2-9). */
export function partBudgetMicros(part: ResearchGrid) {
  return Math.max(
    gridLimits.leastPartMicros,
    gridLimits.microsPerCell * part.items.length
  );
}

/**
 * A worker of a plan job is a deep dive where it has two things to cover at least (SXSY2-10): the
 * only kind of job a scoping message comes before.
 */
export function isDeepDive(grid: ResearchGrid) {
  return (
    grid.options.length >= gridLimits.leastOptions && grid.items.length >= 2
  );
}

/**
 * Its items as a numbered list, a heading's columns after it: "3. Integrations: Google Calendar |
 * Slack | HubSpot". What an option's worker and the judge's questions about it both read.
 */
export function coverList(grid: ResearchGrid) {
  return grid.items
    .map(
      (item, at) =>
        `${String(at + 1)}. ${item.name}${item.columns.length === 0 ? "" : `: ${item.columns.join(" | ")}`}`
    )
    .join("\n");
}

const markStart = "[grid ";
/**
 * Our mark on a line of its own: `[grid [...]]`, the plan's cells as JSON, which holds no line
 * break; or, on a job started before the registry release's fix round (PRG307), `[grid {...}]`, the
 * plan as a JSON object under our own names for its parts, which such a job still carries.
 */
const markLine = /^\[grid (\[.*\]|\{.*\})\]$/u;

/**
 * The plan's cells as our mark carries them (SXSY2-2): by their places alone, with no name of ours
 * for any part, `[options, [[item, columns], ...], part]` as JSON, so what stands in the mark's
 * framed slot is the model's reading of their words and nothing else of ours. The mark's own words
 * around it are its seed's (`message/research.part-brief`, PRG307). A share whose items are ours
 * (DDD1) carries a 1 after its part, so its lead can say so (CNX6).
 */
export function gridCells(grid: ResearchGrid) {
  return JSON.stringify([
    grid.options,
    grid.items.map((item) => [item.name, item.columns]),
    ...(grid.part === undefined
      ? []
      : grid.derived === true
        ? [grid.part, 1]
        : [grid.part]),
  ]);
}

/** The mark only our code writes on an assignment, as its seed words it: an option's worker's cells. */
export function gridMark(grid: ResearchGrid) {
  return `${markStart}${gridCells(grid)}]`;
}

/**
 * A mark's plan as `gridCells` writes it, the options, each item with its columns, and a part, read
 * back as a plan; or, on a job started before the fix round (PRG307), its plan under our names.
 */
const markSchema = z.union([
  z
    .tuple([
      z.array(z.string()),
      z.array(z.tuple([z.string(), z.array(z.string())])),
      z.number().optional(),
      z.literal(1).optional(),
    ])
    .transform(([options, items, part, derived]) => {
      const plan: z.input<typeof researchGridSchema> = {
        options,
        items: items.map(([name, columns]) => ({ name, columns })),
      };
      if (part !== undefined) plan.part = part;
      if (derived === 1) plan.derived = true;
      return plan;
    })
    .pipe(researchGridSchema),
  researchGridSchema,
]);

/**
 * Words a model wrote, with every line that could read as our mark taken out: `start_task` cleans
 * its assignment so only code's mark is ever read back (as a code job's `[continues ...]`, AD10).
 */
export function withoutGridMark(text: string) {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(markStart))
    .join("\n")
    .trim();
}

/** The longest value an offer binds (`offerSlotsSchema`'s own bound on a word value). */
const boundChars = 2000;

/**
 * The plan a scoping offer binds (SXSY2-15), as JSON: the whole plan they were shown, never one
 * option's share, so their Start starts exactly that plan and no second reading of their words.
 * None where it would not fit in an offer's value: such a plan is not shown, and the job starts.
 */
export function boundPlanText(grid: ResearchGrid) {
  if (grid.part !== undefined) return undefined;
  // Things to check that are ours stay ours on their Start (DDD1); JSON leaves an unset one out.
  const text = JSON.stringify({
    options: grid.options,
    items: grid.items,
    derived: grid.derived,
  });
  return text.length <= boundChars ? text : undefined;
}

/** The plan an offer bound, read back, or none: a whole plan of two options at the least. */
export function planOfBound(
  bound: OfferSlots[string] | undefined
): ResearchGrid | undefined {
  const text = z.string().max(boundChars).safeParse(bound);
  if (!text.success) return undefined;
  try {
    const grid = researchGridSchema.safeParse(JSON.parse(text.data)).data;
    return grid === undefined ||
      grid.part !== undefined ||
      grid.options.length < gridLimits.leastOptions
      ? undefined
      : grid;
  } catch {
    return undefined;
  }
}

/** The plan an assignment carries, as our code marked it: one mark that reads, or none. */
export function gridOfAssignment(assignment: string): ResearchGrid | undefined {
  const marks = assignment.split("\n").flatMap((line) => {
    const mark = markLine.exec(line);
    return mark === null ? [] : [mark];
  });
  if (marks.length !== 1) return undefined;
  const [, json] = marks[0] ?? [];
  if (json === undefined) return undefined;
  try {
    return markSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

/** The planner's one tool, by name. */
const planTool = "plan_comparison";

/**
 * The planner's one call (SXSY2-1): the registry's words and their own message, and nothing else,
 * so nobody's words but theirs and ours reach it. Their message goes as JSON, data beside our
 * framing. The caller adds whether it is a group's, and the call's market and deadline.
 */
export function planRequest(prompts: RegistryView, request: string) {
  return {
    route: "coordinator" as const,
    maxOutputTokens: 500,
    tools: [
      {
        name: planTool,
        description: prompts.text("system/research-plan.tool"),
        parameters: z
          .record(z.string(), z.json())
          .parse(z.toJSONSchema(gridPlanSchema)),
      },
    ],
    messages: [
      {
        role: "system" as const,
        content: [
          {
            type: "text" as const,
            text: prompts.text("system/research-plan"),
          },
        ],
      },
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: JSON.stringify({ request }) }],
      },
    ],
  };
}

/**
 * The plan the planner's call handed back, settled against their words, or none: a draft the
 * decision layer then reads (`gridOfDraft`, DDD1).
 */
export function planOfCall(calls: readonly LlmToolCall[], request: string) {
  const plan = gridPlanSchema.safeParse(
    calls.find(({ name }) => name === planTool)?.input
  );
  const draft = plan.success ? settleDraft(plan.data, request) : undefined;
  return { read: plan.success, draft };
}
