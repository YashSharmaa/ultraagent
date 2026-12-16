/**
 * The shape a job's answer takes (decision OWN5, the founders' exemption of 2026-11-28 10:13 IST):
 * everyday chat stays short (FRS1), and a deep dive or a judgment comes complete, in the chat, in
 * one shape: a ranked list, each item with its figures and reason, what to skip, a caveat
 * and a next step. `full` for research whose worker ranked, whose brief reads its answer as ranked,
 * a list or a table or its depth as an analysis (OWN7), a comparison planned across options (DDD2),
 * or a plan with a part that reads their own records (OWN6); and for a connector job with a ranking, three rows of their records or more, or a
 * brief read as long. Other research keeps its pick, its composed sentences and its page (SXS1-4).
 * Shopping, flight, browser and code jobs keep their own shapes. Decided from the job's kinds and
 * what code settled, never from their words. Pure.
 */
import type { SettledLead } from "./pick";

export type AnswerMode = "full" | "short";

/**
 * What a brief may read the answer as (OWN7), of which these are long by their nature. A plan is
 * one (decision OWN43): on the cofounder's test of 2026-11-30 a strategy for his own product, read
 * at the everyday depth, kept the short shape and came back as three labelled lines.
 */
const longAnswers: ReadonlySet<string> = new Set([
  "ranked",
  "list",
  "table",
  "plan",
]);

/**
 * Whether a worker handed back a plan of ours, several suggestions, or work they asked us to write,
 * that stood (OWN43, RSA107).
 */
function planned(lead: SettledLead | undefined) {
  return (
    lead?.plan !== undefined ||
    // What they asked us to write is said whole in the chat, never cut to two bubbles (RSA107).
    lead?.written !== undefined ||
    (lead?.parts ?? []).filter(
      ({ advice, answer }) => advice === true && answer !== undefined
    ).length >= 2
  );
}

/** The kinds whose answers keep their own shapes: a card, the browser's progress, a code job's file. */
const ownForms: ReadonlySet<string> = new Set([
  "shopping",
  "flight",
  "browser",
  "code",
]);

export function answerModeOf(input: {
  readonly rootKind: string;
  readonly workerKinds: readonly string[];
  readonly leads: readonly (SettledLead | undefined)[];
  /** How many claims said are lines of their records (`connector_records`). */
  readonly recordsRows: number;
  /** The brief's reading of the answer's form, where one was kept. */
  readonly answer?: string | undefined;
  /** The brief's reading of how deep to go, where one was kept. */
  readonly depth?: string | undefined;
}): AnswerMode {
  const ranked = input.leads.some((lead) => lead?.ranking !== undefined);
  // A code job that ranked what its code worked out is said in full (OWN63): its pick, the skip
  // and the next step have their place. Alone, as a code job's own answer.
  if (
    input.rootKind === "code" &&
    ranked &&
    input.workerKinds.every((kind) => kind === "code")
  ) {
    return "full";
  }
  // A plan with a card's part, a browser's or a code job's keeps the shape it has today.
  if (input.workerKinds.some((kind) => ownForms.has(kind))) return "short";
  const long = input.answer !== undefined && longAnswers.has(input.answer);
  if (input.rootKind === "research") {
    // A comparison planned across options is said whole, so every option is in the chat (DDD2).
    return ranked ||
      long ||
      input.leads.some(planned) ||
      input.leads.some((lead) => lead?.compared === true) ||
      input.depth === "analysis" ||
      input.workerKinds.includes("connector")
      ? "full"
      : "short";
  }
  if (input.rootKind === "connector") {
    return ranked || long || input.recordsRows >= 3 ? "full" : "short";
  }
  return "short";
}

/** What an ask that needs detail is owed beside its message (OWN44). */
export type MadeThing = "document" | "page" | "choice" | "none";

/**
 * Whether a lead weighs a priced choice between two options or more (decision STY17): the options
 * code settled (`optionsWeighed`) with each one's price line or the line that it has none, which
 * code writes only for an ask with dates or a listing's prices (`priceLines`, STY3). A pick between
 * two restaurants with no price asked keeps its own form (PCM1).
 */
function weighsAChoice(lead: SettledLead | undefined) {
  return (
    lead !== undefined &&
    (lead.options?.length ?? 0) >= 2 &&
    (lead.prices?.length ?? 0) > 0
  );
}

/**
 * What a research job owes beside its message (decision OWN44, the founders' word of 2026-11-30:
 * "when there are such asks that require some details, a proper artifact should be getting made or
 * a document, not just a simple chat"). Decided from the brief's shape and depth and from what code
 * settled, never from their words, and never from how many findings stood: the cofounder's
 * strategy stood on few, and went with nothing made.
 *
 * - `document`: a plan or a strategy (the brief read it as a plan, or a plan of ours or several
 *   suggestions stood) and several questions asked at once (two parts or more), each only where
 *   the brief reads the ask as a deep dive by its own depth, never by the plan's raise (OWN66). Two quick facts asked together ("when does it open, and is there
 *   parking?") need no detail, and keep the words alone, or the file a long answer gets (d30-check,
 *   decision OWN53). The whole answer
 *   goes in a made document, the recommendation first, each question under its own heading, the
 *   steps, what it rests on and the sources at the end, attached to a message that carries the
 *   substance.
 * - `page`: a deep dive or a comparison, which keeps the page it has, with its photos and its
 *   table, and gets the same document where no page can be made.
 * - `choice`: a priced choice between options, two or more, each with its price line or the line
 *   that it has none (decision STY17, a dated hotel ask once went with no page):
 *   a page with a card for each option, the pick or the plain line that none could be named, and
 *   the price lines, however short the answer, of any kind of job; the same document where no page
 *   can be made. Read off what code settled alone.
 * - `none`: a quick answer or a quick ranking; a card's, a browser's or a code job's own form; and a read of
 *   their own records, which is said in the chat and never kept in a file (SXS3-14).
 */
export function madeThingOwed(input: {
  readonly rootKind: string;
  readonly workerKinds: readonly string[];
  readonly leads: readonly (SettledLead | undefined)[];
  /** The brief's reading of the answer's form, where one was kept. */
  readonly answer?: string | undefined;
  /** The brief's reading of how deep to go, where one was kept. */
  readonly depth?: string | undefined;
  /**
   * How deep the brief and the turn read the ask, before a plan's own raise to an analysis
   * (OWN52's search cap): `askedDepth` on the kept brief. A brief kept before it had none reads
   * by `depth` (OWN66).
   */
  readonly askedDepth?: string | undefined;
}): MadeThing {
  if (input.leads.some(weighsAChoice)) return "choice";
  if (input.rootKind !== "research") return "none";
  if (input.workerKinds.some((kind) => ownForms.has(kind))) return "none";
  // Only an ask read as a deep dive needs detail: several questions (OWN53), and a plan, a strategy
  // or several suggestions wherever the brief read the ask as quick (OWN66), so a small two-tip ask
  // or an evening plan keeps its words. With no brief at all, nothing read it as quick.
  const asked = input.askedDepth ?? input.depth;
  const deep = asked === "analysis";
  const severalAsked =
    deep && input.leads.some((lead) => (lead?.parts?.length ?? 0) >= 2);
  if (
    severalAsked ||
    (asked !== "quick" &&
      (input.answer === "plan" || input.leads.some(planned)))
  ) {
    return "document";
  }
  return deep ||
    input.answer === "table" ||
    input.leads.some((lead) => lead?.table !== undefined)
    ? "page"
    : "none";
}
