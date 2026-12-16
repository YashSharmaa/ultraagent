/**
 * The search planner (contract section 12, row 26). A model asks for up to a few queries in one
 * call, which go out side by side, and a turn has a cap on how many it may send in all, so a loop
 * of near-identical searches stops costing money. The same query twice, however it is spaced or
 * cased, is sent once. What goes out is exactly the query as planned here, and the result says so,
 * which is the record of what a vendor was sent. Pure: who keeps the count is the caller's.
 */

export const searchCaps = {
  /** Queries one call may plan, sent at once. */
  perCall: 3,
  /** Queries one turn of the person's may send in all. */
  perTurn: 6,
  /** Queries one background job may send in all, across every step and try (decision RS3). */
  perTask: 8,
  /**
   * The same for an analysis, which reads the primary source behind each figure it ranks on
   * (decision OWN9, amending RS3): both live jobs of 2026-11-28 stopped on 8 with half their budget
   * unspent.
   */
  perTaskAnalysis: 16,
  /** More, once the judge sent a job back to settle a claim it dropped (OWN9). */
  perRetry: 4,
} as const;

/** How many searches one job may send in all: 16 for an analysis, else 8, and 4 more on a retry. */
export function taskSearchCap(input: {
  readonly analysis: boolean;
  readonly retried: boolean;
}) {
  return (
    (input.analysis ? searchCaps.perTaskAnalysis : searchCaps.perTask) +
    (input.retried ? searchCaps.perRetry : 0)
  );
}

/** How a query is compared with another: its words, cased and spaced the same. */
export function queryKey(query: string) {
  return query.normalize("NFKC").trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

/**
 * `site.<host>` as a model sometimes writes it (36 of 53 worker queries in the wave 3b recheck's
 * replay, decision RC6), turned into the `site:<host>` operator it meant, wherever a word starts
 * with it. A search engine reads `site.axisbank.com` as a plain word, so the search was not held
 * to the site. A host needs two labels after `site.`, so `site.com` itself is left alone.
 */
export function withSiteOperator(query: string) {
  // A host can end a clause, as in `site.wise.com, fees` or `(site.wise.com).` (decision RS6).
  return query.replaceAll(
    /(^|[\s("'[{])site\.((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[\s/)\]}"',;:!?]|\.(?:$|[\s)\]}"']))/giu,
    (_whole, before: string, host: string) => `${before}site:${host}`
  );
}

interface NotSearched {
  readonly query: string;
  readonly why: "repeated" | "over_cap";
}

export interface SearchPlan {
  readonly send: readonly string[];
  readonly skipped: readonly NotSearched[];
}

/**
 * Which of these to send: each once, in the order asked, no more than a call may plan. The keys of
 * what went before in the turn are left out, and what is left is held to what the turn has left.
 */
export function planQueries(input: {
  readonly queries: readonly string[];
  /** The keys of what the turn sent before, as `keyOf` makes them. */
  readonly sentBefore: readonly string[];
  readonly left: number;
  /** How a query is kept, such as a keyed hash of `queryKey`, so a count holds no words. */
  readonly keyOf?: ((query: string) => string) | undefined;
}): SearchPlan {
  const keyOf = input.keyOf ?? queryKey;
  const seen = new Set(input.sentBefore);
  const send: string[] = [];
  const skipped: NotSearched[] = [];
  for (const raw of input.queries) {
    const query = withSiteOperator(raw.trim().replaceAll(/\s+/gu, " "));
    if (queryKey(query) === "") continue;
    const key = keyOf(query);
    if (seen.has(key)) {
      skipped.push({ query, why: "repeated" });
      continue;
    }
    seen.add(key);
    if (send.length >= Math.min(searchCaps.perCall, Math.max(0, input.left))) {
      skipped.push({ query, why: "over_cap" });
      continue;
    }
    send.push(query);
  }
  return { send, skipped };
}

/** Where a background job's search stands, by what it has sent before. */
export type TaskSearchPlan =
  | (SearchPlan & { readonly kind: "send" })
  /** Every query it asked for was sent before: it is going round, so its searching ends. */
  | { readonly kind: "stop_repeated"; readonly skipped: readonly NotSearched[] }
  /** It has sent all it may. This is its closing turn, and it finishes from what it has. */
  | { readonly kind: "closing" };

/** Kept among what a job has sent once its searching has ended. */
export const searchStoppedKey = "stopped";

/**
 * The capped planner for a background job (a reference coding harness's agentic loop, as an idea only). Its
 * own model writes the queries, and this decides what goes: each once, no more than a call or the
 * job may send, and nothing more once it has gone round. A query is counted only once it was
 * served, so one a vendor failed on can be asked again. Pure: the caller keeps `servedBefore`.
 */
export function planTaskSearches(input: {
  readonly queries: readonly string[];
  /** The keys of what this job was served, as `keyOf` makes them, and `searchStoppedKey`. */
  readonly servedBefore: readonly string[];
  readonly keyOf?: ((query: string) => string) | undefined;
  /** The job's own cap (`taskSearchCap`); left out, the plain job's (OWN9). */
  readonly cap?: number | undefined;
}): TaskSearchPlan {
  const served = input.servedBefore.filter((key) => key !== searchStoppedKey);
  const left = (input.cap ?? searchCaps.perTask) - served.length;
  if (input.servedBefore.includes(searchStoppedKey) || left <= 0) {
    return { kind: "closing" };
  }
  const plan = planQueries({
    queries: input.queries,
    sentBefore: served,
    left,
    keyOf: input.keyOf,
  });
  if (
    plan.send.length === 0 &&
    plan.skipped.length > 0 &&
    plan.skipped.every(({ why }) => why === "repeated")
  ) {
    return { kind: "stop_repeated", skipped: plan.skipped };
  }
  return { kind: "send", ...plan };
}
