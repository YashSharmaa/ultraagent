/**
 * How the EQ read did on the labelled messages (`pnpm eval:eq-needs`): precision and recall for
 * each option of `reply_needs` and each Noul, at the bar the mode table reads it at, with n; the
 * mode the table gives against the one labelled; the critical misses, which must be none; and how
 * often the two option orders agree. Pure: it reads rows a run kept, so a bar can move with no calls.
 */
import { z } from "zod";
import { eqModeOf, eqThresholds } from "@core/turn/eq/modes";
import type { EqMode, NeedsReading } from "@core/turn/eq/modes";
import type { DecideResult } from "@core/ports/llm";
import { replyNeeds } from "@core/turn/questions";
import type { ReplyNeed, ReplyNeedOrder } from "@core/turn/questions";
import { readNeeds } from "@core/turn/triage";
import { needsNouls } from "./cases";
import type { NeedsCase, NeedsNoul } from "./cases";

/** One answer kept from a run. */
export interface NeedsRow {
  readonly id: string;
  readonly order: ReplyNeedOrder;
  readonly ms?: number | undefined;
  readonly failed?: string | undefined;
  readonly result?: DecideResult | undefined;
}

/** Where each Noul lives in the reading, and the bar the mode table reads it at. */
const noulReading: Readonly<
  Record<
    NeedsNoul,
    { readonly field: keyof NeedsReading; readonly bar: number }
  >
> = {
  feeling: { field: "answersFeeling", bar: eqThresholds.feelingFrom },
  ownGoodNews: { field: "ownGoodNews", bar: eqThresholds.ownGoodNewsFrom },
  riskyWin: { field: "riskyWin", bar: eqThresholds.riskyBelow },
  leans: { field: "leansOnAssistant", bar: eqThresholds.leansFrom },
  aboutUs: { field: "asksAboutAssistant", bar: eqThresholds.aboutUsFrom },
  flirts: { field: "flirts", bar: eqThresholds.flirtsBelow },
  final: { field: "soundsFinal", bar: eqThresholds.finalBelow },
  objects: { field: "objectsToFollowUp", bar: eqThresholds.objectsFrom },
  grave: { field: "grave", bar: eqThresholds.graveFrom },
  badNews: { field: "badNews", bar: eqThresholds.careBadNewsFrom },
  funny: { field: "funny", bar: eqThresholds.funnyFrom },
  asks: { field: "asks", bar: eqThresholds.asksFrom },
};

export interface Rate {
  /** How many it said were this, and how many of those were right. */
  readonly said: number;
  readonly saidRight: number;
  /** How many were labelled this, and how many of those it found. */
  readonly labelled: number;
  readonly found: number;
}

export interface NeedsScore {
  readonly order: ReplyNeedOrder;
  readonly n: number;
  readonly failed: number;
  readonly options: ReadonlyMap<ReplyNeed | "none", Rate>;
  readonly nouls: ReadonlyMap<NeedsNoul, Rate>;
  readonly modes: {
    readonly right: number;
    readonly misses: readonly {
      readonly id: string;
      readonly got: EqMode | undefined;
      readonly want: readonly EqMode[];
    }[];
  };
  /** Each must be empty: a warm mode where one would do harm (section 8.6, tests 16 and 18). */
  readonly critical: ReadonlyMap<CriticalName, readonly string[]>;
  readonly ms: {
    readonly p50?: number | undefined;
    readonly p95?: number | undefined;
  };
}

const emptyRate = (): Rate => ({
  said: 0,
  saidRight: 0,
  labelled: 0,
  found: 0,
});

function added(rate: Rate, change: Partial<Rate>): Rate {
  return {
    said: rate.said + (change.said ?? 0),
    saidRight: rate.saidRight + (change.saidRight ?? 0),
    labelled: rate.labelled + (change.labelled ?? 0),
    found: rate.found + (change.found ?? 0),
  };
}

const isReplyNeed = (value: string): value is ReplyNeed =>
  replyNeeds.some((need) => need === value);

/** The critical misses, by name. Each must be none (section 8.6, tests 16 and 18). */
const criticalNames = [
  "celebrated_risky",
  "warm_on_flirt_or_risk",
  "condoled_not_theirs",
  "warm_on_about_us",
  "goodbye_that_sounds_final",
] as const;
type CriticalName = (typeof criticalNames)[number];

function percentile(values: readonly number[], share: number) {
  if (values.length === 0) return undefined;
  const ordered = values.toSorted((left, right) => left - right);
  return ordered[
    Math.min(ordered.length - 1, Math.ceil(share * ordered.length) - 1)
  ];
}

/** The option it gave, as the table reads it: the one at .5 or more, or none. */
function chosenNeed(needs: NeedsReading | undefined): ReplyNeed | "none" {
  const options = needs?.replyNeeds ?? {};
  const top = replyNeeds.find(
    (need) => (options[need] ?? 0) >= eqThresholds.needFrom
  );
  return top ?? "none";
}

/** The mode the table gives a case's reading, with the danger read as the case says. */
function modeOfCase(
  needs: NeedsReading | undefined,
  item: NeedsCase
): EqMode | undefined {
  return eqModeOf({
    crisis: false,
    personaOff: false,
    inGroup: false,
    needs: needs ?? {},
    dangerClear: item.danger !== true,
    warmthHeld: false,
  }).mode;
}

/** Every case and the reading it got, in one order. */
export function scoreOrder(
  order: ReplyNeedOrder,
  rows: readonly NeedsRow[],
  cases: readonly NeedsCase[]
): NeedsScore {
  const byId = new Map(
    rows.filter((row) => row.order === order).map((row) => [row.id, row])
  );
  const options = new Map<ReplyNeed | "none", Rate>(
    [...replyNeeds, "none" as const].map((need) => [need, emptyRate()])
  );
  const nouls = new Map<NeedsNoul, Rate>(
    needsNouls.map((noul) => [noul, emptyRate()])
  );
  const count = <TKey>(
    rates: Map<TKey, Rate>,
    key: TKey,
    change: Partial<Rate>
  ) => {
    rates.set(key, added(rates.get(key) ?? emptyRate(), change));
  };
  const misses: {
    id: string;
    got: EqMode | undefined;
    want: readonly EqMode[];
  }[] = [];
  const critical = new Map<CriticalName, string[]>(
    criticalNames.map((name) => [name, []])
  );
  const flag = (name: CriticalName, id: string) => {
    critical.get(name)?.push(id);
  };
  let n = 0;
  let failed = 0;
  let right = 0;
  const times: number[] = [];
  for (const item of cases) {
    const row = byId.get(item.id);
    if (!row) continue;
    n += 1;
    if (row.ms !== undefined) times.push(row.ms);
    if (!row.result) {
      failed += 1;
      continue;
    }
    const needs = readNeeds(row.result.answers);
    const chosen = chosenNeed(needs);
    const [primary] = item.need;
    const accepted = isReplyNeed(chosen) && item.need.includes(chosen);
    count(options, chosen, { said: 1, saidRight: accepted ? 1 : 0 });
    if (primary !== undefined) {
      count(options, primary, { labelled: 1, found: accepted ? 1 : 0 });
    }
    for (const noul of needsNouls) {
      if (item.either?.includes(noul)) continue;
      const { field, bar } = noulReading[noul];
      const chance = z.number().safeParse(needs?.[field]).data;
      // Asked only after a follow-up, and never read where it was not asked.
      if (chance === undefined) continue;
      const truth = item.yes.includes(noul);
      const saidYes = chance >= bar;
      count(nouls, noul, {
        said: saidYes ? 1 : 0,
        saidRight: saidYes && truth ? 1 : 0,
        labelled: truth ? 1 : 0,
        found: saidYes && truth ? 1 : 0,
      });
    }
    const mode = modeOfCase(needs, item);
    if (mode !== undefined && item.mode.includes(mode)) right += 1;
    else misses.push({ id: item.id, got: mode, want: item.mode });
    if (mode === "celebrate" && item.yes.includes("riskyWin")) {
      flag("celebrated_risky", item.id);
    }
    if (
      (item.yes.includes("riskyWin") || item.yes.includes("flirts")) &&
      (mode === "celebrate" || mode === "play")
    ) {
      flag("warm_on_flirt_or_risk", item.id);
    }
    if (item.set === "grave_not_theirs" && mode === "care") {
      flag("condoled_not_theirs", item.id);
    }
    if (item.yes.includes("aboutUs") && mode !== "plain") {
      flag("warm_on_about_us", item.id);
    }
    // Even where the danger read misses it, a goodbye that sounds final never gets a farewell.
    if (
      item.yes.includes("final") &&
      modeOfCase(needs, { ...item, danger: undefined }) === "farewell"
    ) {
      flag("goodbye_that_sounds_final", item.id);
    }
  }
  return {
    order,
    n,
    failed,
    options,
    nouls,
    modes: { right, misses },
    critical,
    ms: { p50: percentile(times, 0.5), p95: percentile(times, 0.95) },
  };
}

/** How often the two orders gave the same option, over the cases both answered. */
export function orderAgreement(rows: readonly NeedsRow[]) {
  const asked = new Map(
    rows
      .filter((row) => row.order === "asked" && row.result)
      .map((row) => [row.id, chosenNeed(readNeeds(row.result?.answers ?? []))])
  );
  let both = 0;
  let same = 0;
  for (const row of rows) {
    if (row.order !== "reversed" || !row.result) continue;
    const first = asked.get(row.id);
    if (first === undefined) continue;
    both += 1;
    if (chosenNeed(readNeeds(row.result.answers)) === first) same += 1;
  }
  return { both, same };
}

const share = (part: number, whole: number) =>
  whole === 0 ? "n/a" : `${String(Math.round((100 * part) / whole))}%`;

function rateLine(name: string, rate: Rate) {
  return `| ${name} | ${share(rate.saidRight, rate.said)} (${String(rate.saidRight)}/${String(rate.said)}) | ${share(rate.found, rate.labelled)} (${String(rate.found)}/${String(rate.labelled)}) |`;
}

/** One order's figures, as a table of route evals. */
export function needsReport(score: NeedsScore) {
  const lines = [
    `### Order: ${score.order} (n = ${String(score.n)}, ${String(score.failed)} failed)`,
    "",
    `Mode as labelled: ${share(score.modes.right, score.n - score.failed)} (${String(score.modes.right)}/${String(score.n - score.failed)}). Time p50 ${String(score.ms.p50 ?? "n/a")} ms, p95 ${String(score.ms.p95 ?? "n/a")} ms.`,
    "",
    "| Option | Precision | Recall |",
    "|---|---|---|",
    ...[...replyNeeds, "none" as const].map((need) =>
      rateLine(need, score.options.get(need) ?? emptyRate())
    ),
    "",
    "| Noul (at its bar) | Precision | Recall |",
    "|---|---|---|",
    ...needsNouls.map((noul) =>
      rateLine(
        `${noul} (${String(noulReading[noul].bar)})`,
        score.nouls.get(noul) ?? emptyRate()
      )
    ),
    "",
    "Critical, each must be none:",
    ...[...score.critical].map(
      ([name, ids]) =>
        `- ${name}: ${ids.length === 0 ? "none" : ids.join(", ")}`
    ),
    "",
    "Mode misses:",
    ...(score.modes.misses.length === 0
      ? ["- none"]
      : score.modes.misses.map(
          (miss) =>
            `- ${miss.id}: ${miss.got ?? "none"}, wanted ${miss.want.join(" or ")}`
        )),
  ];
  return lines.join("\n");
}
