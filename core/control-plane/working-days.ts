/**
 * The shapes of the working-day data (esc-windows, ESW9 to ESW11, ESW15), which `config/trips.ts`
 * fills beside the escalation book: each market's public holidays from its own government's pages,
 * and, where a market's states keep holidays of their own, the zones each state keeps, so a zone one
 * state alone keeps tells where the person is and a zone two keep narrows it to those two. A working
 * day is counted in the person's own zone, with the weekend and these dates left out, over each state
 * they could be in, the latest end kept (`afterBusinessDays` and `holidaysWhere` in
 * `core/safety/when-promised.ts`). Types only.
 */

/** One market's, or one of its states', full-day public holidays, as its own government lists them. */
interface PublicHolidays {
  /** Lower-case ISO country of the market. */
  readonly market: string;
  /** A state or territory, lower case, as `MarketRegion.region`; left out, the whole country's. */
  readonly region?: string | undefined;
  /** Local dates, `YYYY-MM-DD`, in the years listed. */
  readonly dates: readonly string[];
  /** Dates that fall every year, `MM-DD`, which no weekend moves. */
  readonly yearly?: readonly string[] | undefined;
  /**
   * The years whose dates are listed in full. Outside them only the weekend and `yearly` are left
   * out of a count (stated in ESW10), so no escalation window that ends past the market's last
   * listed year is offered (`holidaysKnownThrough`, ESW17), and `pnpm ctl doctor` warns 120 days
   * before it.
   */
  readonly years: readonly number[];
  readonly source: string;
}

/** A state or territory of a market, and the time zones it keeps. */
interface MarketRegion {
  readonly market: string;
  /** Lower case: "nsw". */
  readonly region: string;
  /** How a line names it: "New South Wales". */
  readonly name: string;
  /**
   * Every time zone the state keeps (ESW11, ESW15). A zone one state alone keeps tells where the
   * person is (`regionOfZone`); a zone two keep (Sydney's, New South Wales's and the ACT's) tells
   * neither, and a count there reads both states' holidays, the latest end kept. A zone no state
   * lists, or none known, could be any state's.
   */
  readonly zones: readonly string[];
}

/** Everything a count of working days reads, as config holds it (`config/trips.ts`). */
export interface WorkingDaysBook {
  readonly holidays: readonly PublicHolidays[];
  readonly regions: readonly MarketRegion[];
}
