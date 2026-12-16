/**
 * Crisis referral counts, per US state, for the annual reports California, Colorado,
 * Washington and Oregon ask for. These are
 * research readings for counsel, not a legal conclusion. A count has no person in it, and
 * no words: a state, a day and a number.
 *
 * Nothing can place everyone in a state yet, so a referral nobody can place is still
 * counted, as `unknown`, rather than lost. Whether state attribution by calling code is good
 * enough is one of the questions for counsel in section 9.
 */
export const usStates: ReadonlySet<string> = new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "DC",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "PR",
  "VI",
  "GU",
  "AS",
  "MP",
]);

export const unknownCrisisState = "unknown";

/** A two-letter US state, or `US-CA` as a market's sub-national key writes it. */
export function crisisStateKey(state: string | undefined) {
  const code = state?.trim().toUpperCase().replace(/^US-/u, "");
  return code !== undefined && usStates.has(code) ? code : unknownCrisisState;
}

export interface CrisisReportRow {
  readonly state: string;
  readonly referrals: number;
}

/** A calendar year's counts, in a stable order, with nothing else in them. */
export function crisisReport(rows: readonly CrisisReportRow[]) {
  const byState = new Map<string, number>();
  for (const row of rows) {
    byState.set(row.state, (byState.get(row.state) ?? 0) + row.referrals);
  }
  return [...byState]
    .map(([state, referrals]) => ({ state, referrals }))
    .toSorted((left, right) => left.state.localeCompare(right.state));
}
