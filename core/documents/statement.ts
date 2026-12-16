/**
 * What to tell someone about their bank or card export, in the order a careful accountant would:
 * the one or two things to look at first, with why each matters and what is at stake;
 * then the duplicates; then what else is worth a look; then what was checked and came out fine; then
 * the subscriptions against their normal monthly cost, with usage bills beside them. Every figure is
 * the ledger's own, worked out in code, so the words keep their cents and say nothing the rows do
 * not. The file itself goes after these words, with a line of its own from its reading.
 *
 * Said as the file's caption, where one reply holds (MZ5), what they asked comes first, one compact
 * line each: every finding and each month's subscription total. The detail follows in its place
 * while the caption has room, and a last line names what was left for which tab (SXS2-P3-1). Months
 * in a row that cost the same for the same reasons are said as one run, each named with its year
 * where the file holds a month name twice, and a caption is always made: a long export says less
 * of it, never a second message (SXS2-P3-6).
 */
import type { ControlPlane } from "../control-plane/types";
import { shownMoney } from "./ledger";
import type { Ledger } from "./ledger";
import { monthLabel, shownPayee } from "./second-look";
import type { Finding } from "./second-look";

const countWords = ["No", "One", "Two"] as const;

function item(finding: Finding) {
  return [finding.detail, finding.why, ...finding.references]
    .filter((words) => words !== "")
    .join(" ");
}

function month(monthKey: string) {
  return monthLabel(monthKey).split(" ")[0] ?? monthKey;
}

/** The month after one, as `2026-12` gives `2027-01`. */
function nextMonth(monthKey: string) {
  const [year = 0, number = 1] = monthKey.split("-").map(Number);
  return number >= 12
    ? `${String(year + 1)}-01`
    : `${String(year)}-${String(number + 1).padStart(2, "0")}`;
}

/** A month's subscription total and why it is not the normal month's, where it is not. */
interface MonthTotal {
  readonly month: string;
  readonly total: number;
  readonly causes: readonly string[];
}

/** Months in a row whose total is the same, for the same reasons as said (SXS2-P3-6). */
interface MonthRun {
  readonly months: readonly string[];
  readonly total: number;
  readonly causes: readonly string[];
}

/**
 * The months as runs: a month joins the one before it where it follows it in the calendar, costs
 * the same to the cent and is said for the same reasons. `reasonless` are months whose reasons go
 * unsaid, so they fold with their neighbours as plain totals.
 */
function monthRuns(
  months: readonly MonthTotal[],
  reasonless: ReadonlySet<string> = new Set()
): readonly MonthRun[] {
  const runs: { months: string[]; total: number; causes: readonly string[] }[] =
    [];
  for (const row of months) {
    const causes = reasonless.has(row.month) ? [] : row.causes;
    const last = runs.at(-1);
    if (
      last !== undefined &&
      nextMonth(last.months.at(-1) ?? "") === row.month &&
      Math.round(last.total * 100) === Math.round(row.total * 100) &&
      last.causes.join(", ") === causes.join(", ")
    ) {
      last.months.push(row.month);
    } else {
      runs.push({ months: [row.month], total: row.total, causes });
    }
  }
  return runs;
}

/**
 * A run's months in words: "Apr 2024", "Jan to Mar 2024", "Nov 2025 to Feb 2026", or without the
 * year, "Jan to Mar". Each month is named with its year where the file holds a month name twice,
 * so a long export never says "Jan ... Jan".
 */
function runLabel(run: MonthRun, withYears: boolean) {
  const first = run.months[0] ?? "";
  const last = run.months.at(-1) ?? first;
  const named = withYears ? monthLabel : month;
  if (first === last) return named(first);
  return withYears && first.slice(0, 4) === last.slice(0, 4)
    ? `${month(first)} to ${monthLabel(last)}`
    : `${named(first)} to ${named(last)}`;
}

/** Its reasons in brackets after a total, where any are said. */
function becauseOf(run: MonthRun) {
  return run.causes.length === 0 ? "" : ` (${run.causes.join(", ")})`;
}

/** A run's total to the cent and its reasons as said: runs alike under it are one total once. */
function runKey(run: MonthRun) {
  return `${String(Math.round(run.total * 100))} ${run.causes.join(", ")}`;
}

/**
 * Runs of months in words, in turn: "Jan to Mar 2024 $360.49 each, Apr 2024 $405.49 (includes the
 * duplicate Sketchpad)".
 */
function runWords(
  runs: readonly MonthRun[],
  shown: (value: number) => string,
  withYears: boolean
) {
  return runs
    .map(
      (run) =>
        `${runLabel(run, withYears)} ${shown(run.total)}${run.months.length > 1 ? " each" : ""}${becauseOf(run)}`
    )
    .join(", ");
}

/**
 * Every month's total in words, the shortest of three ways (SXS2-P3-6): each run in turn; or, where
 * the commonest total (with its reasons as said) is what most months cost and more than one run,
 * that total once and each run that differs in turn; or that total once and each other total once
 * with the months it was: "$360.49 a month, except $405.49 (includes the duplicate Sketchpad) in
 * Apr 2024, Aug 2024 and Aug to Sep 2026; $456.49 (Notepad Cloud at double) in Oct 2026". A
 * duplicate that recurs splits the runs at every month it lands in, and 34 months of them said in
 * turn filled the caption.
 */
function monthWords(
  months: readonly MonthTotal[],
  reasonless: ReadonlySet<string>,
  shown: (value: number) => string,
  withYears: boolean
) {
  const runs = monthRuns(months, reasonless);
  const inTurn = runWords(runs, shown, withYears);
  const byKey = new Map<string, MonthRun[]>();
  for (const run of runs) {
    byKey.set(runKey(run), [...(byKey.get(runKey(run)) ?? []), run]);
  }
  const [usual = []] = [...byKey.values()].toSorted(
    (a, b) =>
      b.reduce((sum, run) => sum + run.months.length, 0) -
      a.reduce((sum, run) => sum + run.months.length, 0)
  );
  const [one] = usual;
  // Said once as what a month costs only where it is what most months cost; and two runs of the
  // same total with none between them are months the file has a gap between.
  if (
    one === undefined ||
    usual.length < 2 ||
    usual.length === runs.length ||
    usual.reduce((sum, run) => sum + run.months.length, 0) * 2 <= months.length
  ) {
    return inTurn;
  }
  const common = `${shown(one.total)} a month${becauseOf(one)}, except `;
  const differ = runs.filter((run) => runKey(run) !== runKey(one));
  const grouped = [...byKey.values()]
    .filter((group) => group !== usual)
    .map((group) => {
      const [head] = group;
      return head === undefined
        ? ""
        : `${shown(head.total)}${becauseOf(head)} in ${listed(group.map((run) => runLabel(run, withYears)))}`;
    })
    .join("; ");
  return [
    inTurn,
    `${common}${runWords(differ, shown, withYears)}`,
    `${common}${grouped}`,
  ].reduce((shortest, each) =>
    each.length < shortest.length ? each : shortest
  );
}

/**
 * The month totals in fewest words, for a caption with no room for each run (SXS2-P3-6): the lowest
 * and the highest, and the commonest with how many months it was.
 */
function spanWords(
  months: readonly MonthTotal[],
  shown: (value: number) => string
) {
  const counts = new Map<number, number>();
  for (const row of months) {
    const cents = Math.round(row.total * 100);
    counts.set(cents, (counts.get(cents) ?? 0) + 1);
  }
  const all = [...counts.keys()];
  const [commonest, times] = [...counts].reduce<[number, number]>(
    (best, each) => (each[1] > best[1] ? each : best),
    [0, 0]
  );
  if (all.length === 1) {
    return `${shown(commonest / 100)} in each of the ${String(months.length)} months`;
  }
  return `${shown(Math.min(...all) / 100)} to ${shown(Math.max(...all) / 100)}, ${shown(commonest / 100)} in ${String(times)} of the ${String(months.length)} months`;
}

/**
 * The subscriptions, in the pieces the answer and the caption both say: the normal month and each
 * service's own cost, each month's total and why it differs, what looks yearly, and the bills that
 * vary with use. `none` alone where nothing charges the same way every month.
 */
function subscriptionParts(ledger: Ledger) {
  const shown = (value: number) => shownMoney(value, ledger.currency.symbol);
  const monthly = ledger.services.filter(
    (service) => service.kind === "subscription"
  );
  const yearly = ledger.services.filter((service) => service.kind === "yearly");
  const usage = ledger.services.filter((service) => service.kind === "usage");
  if (monthly.length === 0 && yearly.length === 0 && usage.length === 0) {
    return {
      none: "Subscriptions: none I could see. Nothing charges the same way every month.",
    };
  }
  const why = (key: string) => {
    const causes: string[] = [];
    for (const service of monthly) {
      const value = service.byMonth.get(key);
      if (value === undefined || service.normal === undefined) continue;
      if (service.duplicateMonths.includes(key)) {
        causes.push(`includes the duplicate ${shownPayee(service.payee)}`);
      } else if (Math.round(value * 100) === Math.round(service.normal * 200)) {
        causes.push(`${shownPayee(service.payee)} at double`);
      } else if (Math.round(value * 100) !== Math.round(service.normal * 100)) {
        causes.push(`${shownPayee(service.payee)} at ${shown(value)}`);
      }
    }
    return causes;
  };
  const months: readonly MonthTotal[] = ledger.months.map((row) => ({
    month: row.month,
    total: row.subscriptions,
    causes: why(row.month),
  }));
  const baseline = monthly.reduce(
    (total, service) => total + Math.round((service.normal ?? 0) * 100),
    0
  );
  // A month name the file holds twice: each month is then named with its year (SXS2-P3-6).
  const withYears =
    new Set(ledger.months.map((row) => row.month.slice(5))).size <
    ledger.months.length;
  const each = usage.map((service) => {
    const range = service.range
      ? service.range.low === service.range.high
        ? ` ${shown(service.range.low)} a month`
        : ` ${shown(service.range.low)} to ${shown(service.range.high)} a month`
      : "";
    const spike =
      service.spikes.length > 0
        ? `, apart from the ${service.spikes.map(withYears ? monthLabel : month).join(" and ")} spike`
        : "";
    return `${shownPayee(service.payee)}${range}${spike}`;
  });
  return {
    normal:
      monthly.length === 0
        ? undefined
        : `Subscriptions: ${shown(baseline / 100)} a month normally. ${monthly
            .map(
              (service) =>
                `${shownPayee(service.payee)} ${shown(service.normal ?? 0)}`
            )
            .join(", ")}.`,
    /** Each month's total and why it differs, with no monthly subscription none. */
    months: monthly.length === 0 ? undefined : months,
    withYears,
    yearly:
      yearly.length === 0
        ? undefined
        : `Charged once in this file, likely yearly: ${yearly
            .map(
              (service) =>
                `${shownPayee(service.payee)} ${shown([...service.byMonth.values()][0] ?? 0)}`
            )
            .join(", ")}.`,
    usage:
      usage.length === 0
        ? undefined
        : `${monthly.length > 0 ? "On top of that, usage-based" : "Usage-based, charged monthly"}: ${each.join("; ")}. Kept out of the subscription totals.`,
  };
}

function subscriptionWords(ledger: Ledger) {
  const parts = subscriptionParts(ledger);
  if (parts.none !== undefined) return parts.none;
  const shown = (value: number) => shownMoney(value, ledger.currency.symbol);
  return [
    parts.normal,
    parts.months === undefined
      ? undefined
      : `By month: ${monthWords(parts.months, new Set(), shown, parts.withYears)}.`,
    parts.yearly,
    parts.usage,
  ]
    .filter((line) => line !== undefined)
    .join("\n\n");
}

/** The answer, a bubble to an idea. */
export function statementAnswer(ledger: Ledger): readonly string[] {
  const { look } = ledger;
  const bubbles: string[] = [];
  const first = look.findings.slice(0, look.priority);
  if (first.length > 0) {
    const head = `${countWords[first.length] ?? String(first.length)} to look at first${look.priorityIsLarge ? (first.length === 1 ? ", and it's large" : ", both large") : ""}:`;
    bubbles.push(
      [
        head,
        ...first.map((finding, at) => `${String(at + 1)}. ${item(finding)}`),
      ].join("\n")
    );
  }
  const rest = look.findings.slice(look.priority);
  const duplicates = rest.filter((finding) => finding.severity === "duplicate");
  const others = rest.filter((finding) => finding.severity !== "duplicate");
  const sections: string[] = [];
  if (duplicates.length > 0) {
    sections.push(
      [
        "Duplicates:",
        ...duplicates.map((finding) => `- ${item(finding)}`),
      ].join("\n")
    );
  }
  if (others.length > 0) {
    const shownOthers = others.slice(0, 5);
    sections.push(
      [
        first.length > 0 || duplicates.length > 0
          ? "Also worth a look:"
          : "Worth a look:",
        ...shownOthers.map((finding) => `- ${item(finding)}`),
        ...(others.length > shownOthers.length
          ? [
              `- ${String(others.length - shownOthers.length)} more in the Findings tab.`,
            ]
          : []),
      ].join("\n")
    );
  }
  if (look.findings.length === 0) {
    sections.push("Nothing stood out as a duplicate or anything suspicious.");
  }
  const fine = look.checks.filter((check) => check.ok);
  const notFine = look.checks.filter((check) => !check.ok);
  if (fine.length > 0) {
    const words = fine.map((check) => check.brief);
    const joined =
      words.length === 1
        ? words[0]
        : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
    sections.push(`Checked and fine: ${joined ?? ""}. No issues there.`);
  }
  if (notFine.length > 0) {
    sections.push(
      `Worth knowing: ${notFine.map((check) => check.brief).join("; ")}.`
    );
  }
  bubbles.push(sections.join("\n\n"));
  bubbles.push(subscriptionWords(ledger));
  return bubbles.filter((bubble) => bubble.trim() !== "");
}

/**
 * The line that goes with the file, from its own reading: which tabs it has, and where the charts
 * are, since a quick preview shows the cells and not the charts. A file made from only the start
 * of theirs says how much it holds, so nobody takes it for the whole export.
 */
export function statementFileCaption(
  sheets: readonly { readonly name: string; readonly charts: number }[],
  options: { readonly cutAfterRows?: number | undefined } = {}
) {
  const names = sheets.map((sheet) => sheet.name);
  const charted = sheets
    .filter((sheet) => sheet.charts > 0)
    .map((sheet) => sheet.name);
  const { cutAfterRows } = options;
  const tabs = `${
    cutAfterRows === undefined
      ? ""
      : `Only the start of your file reached me, so this holds its first ${String(cutAfterRows)} row${cutAfterRows === 1 ? "" : "s"}. `
  }Tabs: ${names.join(", ")}.`;
  if (charted.length === 0) return tabs;
  return `${tabs} The chart${charted.length === 1 ? " is" : "s are"} on ${charted.join(" and ")}: Excel and Numbers draw ${charted.length === 1 ? "it" : "them"}, a quick preview doesn't.`;
}

/**
 * What a statement's caption can leave for its file, each named by the tab that holds it: findings
 * no line was left for, why each said one matters, what checked out fine, each month's total (where
 * only their span or none was said), why some months differ, each subscription's own cost and the
 * bills that vary with use.
 */
type Left =
  | "findings"
  | "why"
  | "checks"
  | "months"
  | "monthWhy"
  | "services"
  | "usage";

/** In the order the last line names them. */
const leftOrder: readonly Left[] = [
  "findings",
  "why",
  "checks",
  "months",
  "monthWhy",
  "services",
  "usage",
];

/** The words its last line is made of, from the control plane's copy (SXS2-P3-1, SXS2-P3-6). */
type StatementCaptionCopy = Pick<
  ControlPlane["copy"]["files"],
  | "statementTab"
  | "statementLeftFindings"
  | "statementLeftWhy"
  | "statementLeftChecks"
  | "statementLeftMonths"
  | "statementLeftMonthWhy"
  | "statementLeftServices"
  | "statementLeftUsage"
>;

/** "a", "a and b", "a, b and c". */
function listed(words: readonly string[]) {
  return words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/** The tabs and their names, as `buildLedger` makes them. */
const holdingTab: Readonly<Record<Left, "Findings" | "Subscriptions">> = {
  findings: "Findings",
  why: "Findings",
  checks: "Findings",
  months: "Subscriptions",
  monthWhy: "Subscriptions",
  services: "Subscriptions",
  usage: "Subscriptions",
};

/** What a caption says, as `statementCaption` settles it. */
interface Said {
  /** Findings no line was left for. */
  readonly unsaid: Set<Finding>;
  /**
   * What is said whole in its place: a finding with why it matters, `checked`, the month line with
   * each subscription's own cost (`months`), and what looks yearly or varies with use.
   */
  readonly whole: Set<Finding | "checked" | "months" | "yearly" | "usage">;
  /** Months whose reasons go unsaid, so they fold with their neighbours as plain totals. */
  readonly reasonless: Set<string>;
  /** The month line as its runs, as the span of its totals, or not at all. */
  months: "runs" | "span" | "out";
}

/**
 * A statement's answer as its file's caption, where one reply holds (MZ5; decisions SXS2-P3-1 and
 * SXS2-P3-6). What they asked comes first, one compact line each: every finding (what to check
 * first, each duplicate, each charge that jumped) and each month's subscription total, with
 * anything the file itself puts in doubt (a cut, a balance that does not follow). The month line
 * says months in a row that cost the same for the same reasons as one run, or the commonest total
 * once and the months that differ, whichever is shorter, and why a month differs in brackets. Where
 * those lines run past `room`, which leaves the file's own line ("Tabs: ...", where its charts are)
 * its place after them, less is said, in this order: first why a month differs, a run at a time,
 * the earliest first; then the file's own line, as the caption takes up to `most`; then the
 * findings, the others' last first, then the duplicates', then the first ones', never the first;
 * then the month line as the span of its totals, then not at all; and the first finding last of
 * all. A finding left out ahead of a longer one is said again where the room that one left holds
 * it. Then, while the caption stays within `room`, each item is said whole in its place: why the
 * first ones matter, each duplicate's refund, each subscription's own cost, what looks yearly, what
 * checked out fine, the bills that vary with use, why the others matter. A last line names what
 * the file holds that the caption did not say, by tab, so "the rest" is never a pointer to what
 * they cannot see. A line is said whole or not at all, so no figure is cut, and there is always a
 * caption: before the cold check (SXS2-P3-6) a long export had none, and its answer went as a
 * message of its own ahead of the file, two messages where one reply holds.
 */
export function statementCaption(
  ledger: Ledger,
  space: {
    /** Where the caption stops, which leaves the file's own line its room. */
    readonly room: number;
    /**
     * What the caption may hold at most, the file's own line then unsaid: taken only once every
     * reason a month differs is left out and it still runs past `room`.
     */
    readonly most: number;
  },
  copy: StatementCaptionCopy
) {
  const { look } = ledger;
  const shown = (value: number) => shownMoney(value, ledger.currency.symbol);
  const first = look.findings.slice(0, look.priority);
  const rest = look.findings.slice(look.priority);
  const duplicates = rest.filter((finding) => finding.severity === "duplicate");
  const others = rest.filter((finding) => finding.severity !== "duplicate");
  const fine = look.checks.filter((check) => check.ok);
  const notFine = look.checks.filter((check) => !check.ok);
  const parts = subscriptionParts(ledger);
  const large = (count: number) =>
    look.priorityIsLarge
      ? count === 1
        ? ", and it's large"
        : ", both large"
      : "";
  // With no monthly subscription, what looks yearly and what varies with use are all there is to
  // say of them, so they go as their own lines while the month line would.
  const alone = (said: Said) =>
    parts.months === undefined && said.months !== "out";
  const leftOf = (said: Said): readonly Left[] => {
    const left = new Set<Left>();
    for (const finding of look.findings) {
      if (said.unsaid.has(finding)) left.add("findings");
      else if (
        !said.whole.has(finding) &&
        (finding.brief ?? finding.detail) !== item(finding)
      ) {
        left.add("why");
      }
    }
    if (fine.length > 0 && !said.whole.has("checked")) left.add("checks");
    if (parts.months !== undefined) {
      if (said.months !== "runs") left.add("months");
      if (
        parts.months.some(
          (row) =>
            row.causes.length > 0 &&
            (said.months !== "runs" || said.reasonless.has(row.month))
        )
      ) {
        left.add("monthWhy");
      }
      if (!said.whole.has("months")) left.add("services");
    }
    if (
      parts.yearly !== undefined &&
      !alone(said) &&
      !said.whole.has("yearly")
    ) {
      left.add("services");
    }
    if (parts.usage !== undefined && !alone(said) && !said.whole.has("usage")) {
      left.add("usage");
    }
    return leftOrder.filter((kind) => left.has(kind));
  };
  const lastLine = (said: Said) => {
    const words: Readonly<Record<Left, string>> = {
      findings: copy.statementLeftFindings.replaceAll(
        "{{count}}",
        String(said.unsaid.size)
      ),
      why: copy.statementLeftWhy,
      checks: copy.statementLeftChecks,
      months: copy.statementLeftMonths,
      monthWhy: copy.statementLeftMonthWhy,
      services: copy.statementLeftServices,
      usage: copy.statementLeftUsage,
    };
    const left = leftOf(said);
    return (["Findings", "Subscriptions"] as const)
      .flatMap((tab) => {
        const here = left.filter((kind) => holdingTab[kind] === tab);
        return here.length === 0
          ? []
          : [
              copy.statementTab
                .replaceAll("{{tab}}", tab)
                .replaceAll(
                  "{{left}}",
                  listed(here.map((kind) => words[kind]))
                ),
            ];
      })
      .join(" ");
  };
  const subscriptionLines = (said: Said) => {
    if (parts.none !== undefined) return [parts.none];
    const lines: string[] = [];
    if (parts.months !== undefined && said.months !== "out") {
      const runs = monthWords(
        parts.months,
        said.reasonless,
        shown,
        parts.withYears
      );
      lines.push(
        said.months === "span"
          ? `Subscriptions by month: ${spanWords(parts.months, shown)}.`
          : said.whole.has("months")
            ? [parts.normal, `By month: ${runs}.`]
                .filter((line) => line !== undefined)
                .join("\n")
            : `Subscriptions by month: ${runs}.`
      );
    }
    if (
      parts.yearly !== undefined &&
      (alone(said) || said.whole.has("yearly"))
    ) {
      lines.push(parts.yearly);
    }
    if (parts.usage !== undefined && (alone(said) || said.whole.has("usage"))) {
      lines.push(parts.usage);
    }
    return lines;
  };
  const text = (said: Said) => {
    const line = (finding: Finding) =>
      said.whole.has(finding)
        ? item(finding)
        : (finding.brief ?? finding.detail);
    const firstSaid = first.filter((finding) => !said.unsaid.has(finding));
    const duplicatesSaid = duplicates.filter(
      (finding) => !said.unsaid.has(finding)
    );
    const othersSaid = others.filter((finding) => !said.unsaid.has(finding));
    const count = firstSaid.length;
    return [
      count === 0
        ? undefined
        : [
            `${countWords[count] ?? String(count)} to look at first${large(count)}:`,
            ...firstSaid.map(
              (finding, at) => `${String(at + 1)}. ${line(finding)}`
            ),
          ].join("\n"),
      duplicatesSaid.length === 0
        ? undefined
        : [
            "Duplicates:",
            ...duplicatesSaid.map((finding) => `- ${line(finding)}`),
          ].join("\n"),
      othersSaid.length === 0
        ? undefined
        : [
            count > 0 || duplicatesSaid.length > 0
              ? "Also worth a look:"
              : "Worth a look:",
            ...othersSaid.map((finding) => `- ${line(finding)}`),
          ].join("\n"),
      look.findings.length === 0
        ? "Nothing stood out as a duplicate or anything suspicious."
        : undefined,
      fine.length > 0 && said.whole.has("checked")
        ? `Checked and fine: ${listed(fine.map((check) => check.brief))}. No issues there.`
        : undefined,
      notFine.length === 0
        ? undefined
        : `Worth knowing: ${notFine.map((check) => check.brief).join("; ")}.`,
      subscriptionLines(said).join("\n"),
      lastLine(said),
    ]
      .filter((part) => part !== undefined && part !== "")
      .join("\n\n");
  };
  // What they asked, a line each, said less of only where the caption runs past its room.
  const said: Said = {
    unsaid: new Set(),
    whole: new Set(),
    reasonless: new Set(),
    months: "runs",
  };
  const over = (limit: number) => text(said).length > limit;
  // Why a month differs goes first, below every finding and below the file's own line (SXS2-P3-6):
  // a run of months at a time, the earliest first, so the runs left fold into fewer.
  while (over(space.room) && parts.months !== undefined) {
    const run = monthRuns(parts.months, said.reasonless).find(
      (each) => each.causes.length > 0
    );
    if (run === undefined) break;
    for (const key of run.months) said.reasonless.add(key);
  }
  // Then the file's own line gives its room to what they asked, up to `most`, and only then do
  // findings go unsaid: the others' last first, then the duplicates', then the first ones', never
  // the first.
  for (const finding of [
    ...others.toReversed(),
    ...duplicates.toReversed(),
    ...first.slice(1).toReversed(),
  ]) {
    if (!over(space.most)) break;
    said.unsaid.add(finding);
  }
  // Then the month line as the span of its totals, where that says it in fewer words, then none.
  if (
    over(space.most) &&
    parts.months !== undefined &&
    spanWords(parts.months, shown).length <
      monthWords(parts.months, said.reasonless, shown, parts.withYears).length
  ) {
    said.months = "span";
  }
  if (over(space.most)) said.months = "out";
  // The first thing to check last of all.
  const [top] = first;
  if (over(space.most) && top !== undefined) said.unsaid.add(top);
  // A finding left out ahead of a longer one may fit the room that one left, the most important
  // first, before any detail is said.
  for (const finding of [...first, ...duplicates, ...others]) {
    if (!said.unsaid.has(finding)) continue;
    said.unsaid.delete(finding);
    if (over(space.most)) said.unsaid.add(finding);
  }
  // Then each item whole in its place, while the caption stays within its room: the first ones,
  // the duplicates, the month line with each subscription's cost, what looks yearly, what checked
  // out fine, the bills that vary with use, and the others last.
  const whole = (each: Finding | "checked" | "months" | "yearly" | "usage") => {
    said.whole.add(each);
    if (text(said).length > space.room) said.whole.delete(each);
  };
  const lined = (findings: readonly Finding[]) =>
    findings.filter((finding) => !said.unsaid.has(finding));
  for (const finding of lined([...first, ...duplicates])) whole(finding);
  if (said.months === "runs") whole("months");
  whole("yearly");
  whole("checked");
  whole("usage");
  for (const finding of lined(others)) whole(finding);
  return { text: text(said), left: leftOf(said) };
}
