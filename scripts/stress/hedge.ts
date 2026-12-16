/**
 * HEDGE's kill rule, as a reading (decision SS3, carried to BG4-L by B2X11; decision LS14): after
 * 753 hedged calls on a route, read the billed extra off the ledger's hedge rows, and drop the
 * route's hedge if that extra passes 0.5% of what the route spent while the share of calls that
 * hung past the hedge line stays under 0.5%. Below 753 hedged calls it says "not enough" and how
 * far there is to go, never keep or drop. Counts and money only, by route.
 */

/** The hedged calls a route needs before its rule is read (SS3). */
const hedgeReadAfter = 753;
/** The extra a hedge may cost, as a share of the route's spend, while hangs stay rare. */
const extraShareLine = 0.005;
/** The share of calls that hang past the line, below which a hedge is not earning its keep. */
const hangShareLine = 0.005;

/** One route's calls and money, as its ledger rows add up. */
interface HedgeLedger {
  readonly route: string;
  /** Model calls on the route, hedge copies apart. */
  readonly calls: number;
  /** Hedge copies: each a call whose first try had no first byte by the line. */
  readonly hedged: number;
  /** What the hedge copies were billed, in millionths of a dollar. */
  readonly hedgeMicros: number;
  /** What every call on the route was billed, the copies included. */
  readonly routeMicros: number;
}

export function hedgeVerdict(ledger: HedgeLedger) {
  const extraShare =
    ledger.routeMicros > 0 ? ledger.hedgeMicros / ledger.routeMicros : 0;
  const hangShare = ledger.calls > 0 ? ledger.hedged / ledger.calls : 0;
  const verdict =
    ledger.hedged < hedgeReadAfter
      ? ("not_enough" as const)
      : extraShare > extraShareLine && hangShare < hangShareLine
        ? ("drop" as const)
        : ("keep" as const);
  return { ...ledger, extraShare, hangShare, verdict };
}

/** Calls a route must make before 753 of them are hedged, at the share that hung so far. */
export function callsToRead(ledger: Pick<HedgeLedger, "calls" | "hedged">) {
  if (ledger.hedged === 0 || ledger.calls === 0) return undefined;
  return Math.ceil(hedgeReadAfter / (ledger.hedged / ledger.calls));
}

export function hedgeLines(ledgers: readonly HedgeLedger[]) {
  return ledgers.map((ledger) => {
    const read = hedgeVerdict(ledger);
    const toGo = callsToRead(ledger);
    const extra = `${(read.extraShare * 100).toFixed(2)}% of the route's spend`;
    const hung = `${String(ledger.hedged)} of ${String(ledger.calls)} calls hedged`;
    return read.verdict === "not_enough"
      ? `  ${ledger.route}: not enough to read (${hung}, ${String(hedgeReadAfter)} needed${toGo === undefined ? "" : `, about ${String(toGo)} calls at this share`}); extra so far ${extra}`
      : `  ${ledger.route}: ${read.verdict} (${hung}; extra ${extra})`;
  });
}
