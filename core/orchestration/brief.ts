/**
 * Our reading of what they asked, kept beside their words (decision OWN7, the cofounder's "rewrite
 * the users prompt to remove semantics and get a clearer prompt to the llm"; Rephrase and Respond,
 * Deng et al., 2023, and query rewriting for retrieval, Ma et al., 2023): the goal, the answer's
 * form, how deep to go, the window, which of their sources it needs, up to three assumptions and
 * a little context on their company, role and market. The coordinator writes it with the job, our
 * code holds it to its fields, and a worker is told it as ours, never as their words.
 *
 * It is never their words. Their own words stay the record for consent, approvals, provenance,
 * intent, the judge's request and every reading of what they asked (`task.request`): a brief that
 * says "book" or "send" can make nothing their yes. `DerivedBrief` is branded so no string is one
 * and no brief is a string, and the places that read their words alone may not import this file or
 * read a row's `derivedBrief` (`tools/oxlint/architecture/rules/no-derived-brief.ts`). Pure.
 */
import { z } from "zod";
import { quietScopes } from "../records/scope";

/** What the answer is to be, as the coordinator read it. */
export const briefAnswers = [
  "ranked",
  "list",
  "table",
  "one_answer",
  "profile",
  "plan",
] as const;

/** Which of their sources a job needs, and the web. */
const briefSources = [
  "mail",
  "calendar",
  "contacts",
  "files",
  "crm",
  "team_chat",
  "notes",
  "issues",
  "chat_history",
  "memory",
  "web",
] as const;
export type BriefSource = (typeof briefSources)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/**
 * A brief as `start_task` takes it, every field optional and held to its length: lean, since it
 * rides on every turn's tools and a person's turn keeps its room under the compaction line (XI2).
 * Its window and sources are kept by code where a brief is read back (`keptBriefSchema`).
 */
export const briefInputSchema = z.object({
  goal: z.string().trim().max(200).optional(),
  answer: z.enum(briefAnswers).optional(),
  depth: z.enum(["quick", "analysis"]).optional(),
  context: z.string().trim().max(400).optional(),
});
export type BriefInput = z.infer<typeof briefInputSchema>;

/** What a brief may hold beyond the wire's fields, where code gives them: assumptions, window, sources. */
const fullBriefSchema = briefInputSchema.extend({
  assumptions: z.array(z.string().trim().max(160)).max(3).optional(),
  window: z.object({ from: day.optional(), until: day.optional() }).optional(),
  sources: z.array(z.enum(briefSources)).max(briefSources.length).optional(),
  /**
   * Whom a count of who went quiet includes, as the person chose it or their words said it
   * (decision QCN52): code's alone, never the wire's, so no model sets it, and the count reads it
   * from the job's own row, which no worker writes. None for any other job.
   */
  people: z.enum(quietScopes).optional(),
});

/** A brief as the coordinator and code give it, before it is held to its fields. */
export type FullBriefInput = z.input<typeof fullBriefSchema>;

/** A brief as it is kept on the job, its sources split into what they connected and what not. */
const keptBriefSchema = fullBriefSchema.extend({
  depth: z.enum(["quick", "analysis"]),
  /**
   * The depth as the brief and the turn read the ask, before a plan's raise (OWN52): what owes a
   * document reads it (`madeThingOwed`, OWN66). None where neither said a depth, and a brief kept
   * before it has none: `depth` is read then (OWN76).
   */
  askedDepth: z.enum(["quick", "analysis"]).optional(),
  sources: z.array(z.enum(briefSources)).default([]),
  unreachable: z.array(z.enum(briefSources)).default([]),
});
type KeptBrief = z.infer<typeof keptBriefSchema>;

/** A brief as a job's row stores it, unbranded: read back only through `briefOf`. */
export type StoredBrief = KeptBrief;

/**
 * A kept brief, branded as it is parsed (decision OWN34): the brand is the schema's own, so no
 * declaration says it exists and no assertion gives it, and only a parse of the kept schema makes
 * one.
 */
const derivedBriefSchema = keptBriefSchema.brand<"DerivedBrief">();

/** Our reading, never their words: no string is one, and none is a string (OWN7). */
export type DerivedBrief = z.output<typeof derivedBriefSchema>;

/** The sources a brief may name that need nothing connected. */
const alwaysReachable: ReadonlySet<BriefSource> = new Set([
  "web",
  "chat_history",
  "memory",
]);

/**
 * A brief from what the coordinator wrote, held to its fields: the sources they have nothing
 * connected for go into `unreachable`, and it is an analysis where it says so or where the turn
 * read their ask as wanting depth. Undefined where nothing of it can be read.
 */
export function parseBrief(
  raw: FullBriefInput,
  input: {
    /** The sources their accounts hold, working (OWN8). Unknown keeps every source it named. */
    readonly connected: ReadonlySet<BriefSource> | undefined;
    /** The turn read their ask as wanting depth (`turnAttributes(auth).depth`). */
    readonly depth: boolean;
  }
): DerivedBrief | undefined {
  const read = fullBriefSchema.safeParse(raw);
  if (!read.success) return undefined;
  const named = [...new Set(read.data.sources ?? [])];
  const reachable = (source: BriefSource) =>
    alwaysReachable.has(source) ||
    input.connected === undefined ||
    input.connected.has(source);
  const kept: KeptBrief = {
    ...read.data,
    // A strategy or a plan is read as deep as an analysis (decision OWN52: an outreach strategy read
    // at a quick lookup's 8 searches stood on six sources): its brief's form says so, never their
    // words.
    depth:
      read.data.depth === "analysis" ||
      input.depth ||
      read.data.answer === "plan"
        ? "analysis"
        : "quick",
    // Only a depth the brief or the turn said: a brief that said none is never read as quick, so
    // a plan's own raise owes its document (OWN76).
    askedDepth:
      read.data.depth === "analysis" || input.depth
        ? "analysis"
        : read.data.depth,
    sources: named.filter(reachable),
    unreachable: named.filter((source) => !reachable(source)),
  };
  // The one place a brief is made: its fields, held to their schema just above, branded as parsed.
  const made = derivedBriefSchema.safeParse(kept);
  return made.success ? made.data : undefined;
}

/** A brief as a job's row keeps it, read back; undefined where none, or one that does not read. */
export function briefOf(
  kept: StoredBrief | null | undefined
): DerivedBrief | undefined {
  if (kept === null || kept === undefined) return undefined;
  // What `parseBrief` kept, held to the same schema again as it is read, and branded by it.
  const read = derivedBriefSchema.safeParse(kept);
  return read.success ? read.data : undefined;
}

/**
 * A brief as the worker is told it: its fields as data, in the note that says it is our reading
 * (`message/worker.brief`), never their words. Only the fields code holds go there, the closed
 * codes, the window's days, the sources and the assumptions code gives, since that note's slot
 * takes words of code's alone (decision OWN30, as PRG160): a goal or a context a model wrote is
 * kept on the job and told to no worker, until a seed's framed slot takes it as a model's words.
 * `start_task` takes neither (OWN7), so none is lost.
 */
export function briefFields(brief: DerivedBrief) {
  return {
    answer: brief.answer,
    depth: brief.depth,
    window: brief.window,
    sources: brief.sources,
    not_connected: brief.unreachable,
    assumptions: brief.assumptions,
    people: brief.people,
  };
}
