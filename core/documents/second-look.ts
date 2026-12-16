/**
 * A second look at a bank or card export, the way a careful accountant would take one after the
 * first pass: every lead given a severity, what it puts at stake and why it matters; the integrity
 * of the file itself checked (does the running balance follow, are the regular payments regular,
 * are there gaps, did every line read); and the other files in this chat held up against it (the
 * invoice they sent earlier spells the supplier properly). All of it is worked out here, in code,
 * from the rows, so nothing in it is a guess, and the findings are ranked so the one or two that
 * matter most come first.
 *
 * A finding is still a lead to check, never a finding of fraud, and the words say so.
 */
import type { Lead, LeadKind, Transaction } from "./ledger";

type Severity = "suspicious" | "duplicate" | "unusual" | "check";

type FindingKind = LeadKind | "balance_break" | "regular_changed" | "date_gap";

/**
 * What a break in the running balance looks like, read from its residuals (a parity
 * check): a balance printed wrong leaves +δ then −δ; a row whose sign reads the wrong way, −2a; a
 * row listed twice with the balance unmoved, −a; two rows listed in the other order, a, −(a + b),
 * b; anything else, one residual alone, a line missing or an amount misread.
 */
type BalancePattern =
  | "misprinted"
  | "sign"
  | "repeated"
  | "swapped"
  | "one_off";

export interface Finding {
  readonly kind: FindingKind;
  /** For a balance break, what its residuals say happened. */
  readonly pattern?: BalancePattern | undefined;
  readonly severity: Severity;
  /** What kind of thing it is, in a few words, for the sheet's Type column. */
  readonly label: string;
  /** The transactions it is about, by index. The last is the one marked. */
  readonly rows: readonly number[];
  readonly dates: readonly string[];
  readonly payee: string;
  /** What it puts at stake, a positive amount in the file's currency. */
  readonly atStake: number;
  /** What happened, with its figures. */
  readonly detail: string;
  /**
   * The same in one sentence, with its figures, where `detail` runs to two: what a statement's
   * caption says of it before any detail (decision SXS2-P3-1). Where left out, `detail` is one.
   */
  readonly brief?: string | undefined;
  /** Why it matters and what to do about it. */
  readonly why: string;
  /** What the other files in this chat say about it. */
  readonly references: readonly string[];
}

interface Check {
  readonly ok: boolean;
  /** For the sheet: what was checked and what it came to. */
  readonly detail: string;
  /** For the chat: a clause that fits after "Checked and fine:". */
  readonly brief: string;
}

/** Another file in this conversation, as the model was given it. */
export interface OtherFile {
  readonly name?: string | undefined;
  readonly text: string;
  /** Only its start was given. */
  readonly cut?: boolean | undefined;
}

export interface SecondLook {
  /** Ranked: what matters most first. */
  readonly findings: readonly Finding[];
  /** How many of the first findings to put before anything else, at most two. */
  readonly priority: number;
  /** Whether each of those is large against what this account usually pays. */
  readonly priorityIsLarge: boolean;
  readonly checks: readonly Check[];
}

interface Money {
  /** An amount as the person reads it: `$9,800`, `$2,940.17`. */
  readonly shown: (value: number) => string;
}

// Small words ------------------------------------------------------------------------

const dayMs = 86_400_000;
const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** `2 Oct`, which reads the same way in every market. */
function shortDate(date: string) {
  const [, month = "1", day = "1"] = date.split("-");
  return `${String(Number(day))} ${monthNames[Number(month) - 1] ?? ""}`;
}

/** `Aug 2026`. */
export function monthLabel(month: string) {
  const [year = "", number = "1"] = month.split("-");
  return `${monthNames[Number(number) - 1] ?? ""} ${year}`;
}

/** How a file's dates are said in what is told of it. */
interface Dates {
  /** `2 Oct`, or `2 Oct 2025` in a file that holds October twice. */
  readonly day: (date: string) => string;
  /** A month (`2025-10`) as `Oct`, or `Oct 2025` likewise. */
  readonly month: (month: string) => string;
}

/**
 * A file's own way to say its dates: with the year only where the file holds a month name twice, as
 * an export longer than a year does, so "3 Apr" never stands for three Aprils (SXS2-P3-6).
 */
function datesOf(dates: readonly string[]): Dates {
  const months = new Set(dates.map((date) => date.slice(0, 7)));
  const withYears =
    new Set([...months].map((month) => month.slice(5))).size < months.size;
  return {
    day: (date) =>
      withYears ? `${shortDate(date)} ${date.slice(0, 4)}` : shortDate(date),
    month: (month) =>
      withYears
        ? monthLabel(month)
        : (monthNames[Number(month.slice(5, 7)) - 1] ?? ""),
  };
}

function weekday(date: string) {
  return weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";
}

function daysBetween(a: string, b: string) {
  return Math.round(Math.abs(Date.parse(b) - Date.parse(a)) / dayMs);
}

function ordinal(day: number) {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${String(day)}th`;
  const last = day % 10;
  return `${String(day)}${last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th"}`;
}

function listed(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

function cents(value: number) {
  return Math.round(value * 100);
}

/** A rail's word, or a direction code, in a narration's fields: never the payee. */
const railField =
  /^(?:upi|neft|imps|rtgs|pos|ach|nach|ecs|mmt|inft|bil|bbps|dr|cr|p2m|p2a|p2p|in|out|to|from|payment|transfer)$/iu;
/** The leading words the bank skill's `payee_of` takes off (`review.py:52-61`). */
const leadingWords =
  /^(?:transfer|payment|paid|pmt|pos|upi|neft|imps|rtgs|ach|direct debit|dd|card purchase|card)\s*(?:to|-|\/|:)?\s+/iu;

const keyOf = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N} ]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

/** A field of a rail's narration that names someone: letters, no handle, IFSC or reference. */
function namesSomeone(field: string) {
  return (
    !field.includes("@") &&
    !/^[a-z]{4}0[a-z0-9]{6}$/iu.test(field) &&
    !railField.test(field) &&
    /\p{L}{2}/u.test(field) &&
    !/\d{5,}/u.test(field)
  );
}

/**
 * Who a row is to or from, for grouping, as the code job keys it: the narration with its rail
 * word, its references and its remark taken off. A UPI or NEFT narration is cut into fields
 * ("UPI-SUNITA MAID-600000007900-PAYMENT FROM PHONE", "UPI/DR/123456789012/SWIGGY/ICIC/swiggy@icici/
 * Dinner"), and the first that names someone is the payee, so a remark or a handle that varies by
 * row never splits one payee in two (R18). Any other narration goes through `payee_of`. The payee
 * shown keeps the narration as it was; only this key changes. A file's day order is read first
 * (`readTransactions`): before it, monthly payments keyed this way made false duplicates.
 */
export function payeeKeyOf(payee: string) {
  const text = payee.normalize("NFKC").trim();
  if (
    /^(?:upi|neft|imps|rtgs|pos|ach|nach|ecs|mmt|inft|bil|bbps)\s*[-/:]/iu.test(
      text
    )
  ) {
    const fields = text
      .split(/[-/:|]/u)
      .map((field) => field.trim())
      .filter((field) => field !== "");
    const named = fields.find(namesSomeone);
    if (named !== undefined) return keyOf(named);
    const handle = fields.find((field) => field.includes("@"));
    if (handle !== undefined) return keyOf(handle.split("@")[0] ?? handle);
  }
  const plain = text
    .replace(leadingWords, "")
    .replace(/[*#].*$/u, "")
    .replace(/\b(?:ref|txn|utr)\b.*$/iu, "")
    .replaceAll(/\b\d{5,}\b/gu, "")
    .replaceAll(/\s+/gu, " ")
    .replace(/^[ \-/]+|[ \-/]+$/gu, "");
  return keyOf(plain === "" ? text : plain) || text.toLowerCase();
}

const payeeKey = payeeKeyOf;

/** The most common value, and the latest of those tied, which is the price now. */
function usual(values: readonly number[]) {
  const counts = new Map<number, number>();
  for (const value of values) {
    counts.set(cents(value), (counts.get(cents(value)) ?? 0) + 1);
  }
  let best: number | undefined;
  let bestCount = 0;
  for (const value of values) {
    const count = counts.get(cents(value)) ?? 0;
    if (count >= bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function times(ratio: number) {
  return Number.isInteger(Math.round(ratio * 10) / 10)
    ? `${String(Math.round(ratio))}x`
    : `${ratio.toFixed(1)}x`;
}

/** How one name is spelled against another it is one letter off. */
function spelling(odd: string, real: string) {
  if (odd.length === real.length - 1) {
    for (let at = 0; at < real.length; at += 1) {
      if (real.slice(0, at) + real.slice(at + 1) === odd) {
        return `spelled without the "${real.charAt(at)}"`;
      }
    }
  }
  if (odd.length === real.length + 1) {
    for (let at = 0; at < odd.length; at += 1) {
      if (odd.slice(0, at) + odd.slice(at + 1) === real) {
        return `spelled with an extra "${odd.charAt(at)}"`;
      }
    }
  }
  if (odd.length === real.length) {
    const differ: number[] = [];
    for (let at = 0; at < odd.length; at += 1) {
      if (odd.charAt(at) !== real.charAt(at)) differ.push(at);
    }
    const [only] = differ;
    if (differ.length === 1 && only !== undefined) {
      return `spelled with "${odd.charAt(only)}" where it should be "${real.charAt(only)}"`;
    }
  }
  return "spelled almost the same";
}

/** A payee's name as words to show, with nothing in it that a phone would make a link of. */
export function shownPayee(payee: string) {
  return payee
    .replaceAll(/\b(?:https?:\/\/|www\.)\S+/giu, "[link]")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 80);
}

// What the other files say ------------------------------------------------------------

function normalised(text: string) {
  return text.toLowerCase().replaceAll(/\s+/gu, " ");
}

/** What to call a file they sent: the kind of paper it is, or its name. */
function fileWord(file: OtherFile) {
  const name = (file.name ?? "").toLowerCase();
  const head = normalised(file.text.slice(0, 400));
  if (/invoice/u.test(name) || /\binvoice\b/u.test(head)) return "invoice";
  if (/purchase.?order|\bpo\b/u.test(name) || /purchase order/u.test(head)) {
    return "purchase order";
  }
  if (/agreement|contract/u.test(name) || /agreement|contract/u.test(head)) {
    return "agreement";
  }
  return file.name ? `file ${file.name}` : "file";
}

/** The words on the line where an amount sits in another file, before its first figure. */
function lineWith(text: string, amount: number) {
  const value = Math.abs(amount);
  const forms = [
    value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    value.toFixed(2),
  ];
  for (const line of text.split("\n")) {
    const found = forms.find((form) =>
      new RegExp(
        `(?<![\\d.,])${form.replaceAll(".", "\\.")}(?![\\d])`,
        "u"
      ).test(line)
    );
    if (!found) continue;
    const words = line
      .slice(0, line.search(/\d/u))
      .replace(/[\s:,(-]+$/u, "")
      .trim();
    return (words.match(/\p{L}/gu)?.length ?? 0) >= 3 ? words.slice(0, 60) : "";
  }
  return undefined;
}

function referencesFor(
  finding: Omit<Finding, "references">,
  real: string | undefined,
  others: readonly OtherFile[],
  money: Money
) {
  const out: string[] = [];
  if (real !== undefined) {
    const odd = normalised(finding.payee);
    const right = normalised(real);
    const withOdd = others.find((file) => normalised(file.text).includes(odd));
    const withRight = others.find((file) =>
      normalised(file.text).includes(right)
    );
    if (withOdd) {
      out.push(
        `"${shownPayee(finding.payee)}" also appears in the ${fileWord(withOdd)} you sent, so check that one too.`
      );
    } else if (withRight) {
      out.push(
        `Worth noting: the ${fileWord(withRight)} you sent uses the correct spelling, "${shownPayee(real)}".`
      );
    }
  }
  const byAmount: readonly FindingKind[] = [
    "duplicate",
    "lookalike_payee",
    "large_first_payment",
    "asked",
  ];
  if (finding.atStake >= 100 && byAmount.includes(finding.kind)) {
    for (const file of others) {
      const words = lineWith(file.text, finding.atStake);
      if (words === undefined) continue;
      out.push(
        words === ""
          ? `${money.shown(finding.atStake)} also appears in the ${fileWord(file)} you sent.`
          : `${money.shown(finding.atStake)} is also the "${words}" line in the ${fileWord(file)} you sent.`
      );
      break;
    }
  }
  return out;
}

// The leads, each worked out in full ----------------------------------------------------

interface Context {
  readonly transactions: readonly Transaction[];
  readonly byIndex: ReadonlyMap<number, Transaction>;
  readonly outflows: readonly Transaction[];
  readonly money: Money;
  /** Payees charged once a month whose amount varies, such as a cloud bill. */
  readonly usageBased: ReadonlySet<string>;
  readonly dates: Dates;
}

function rowsOf(context: Context, payee: string) {
  const key = payeeKey(payee);
  return context.outflows.filter((tx) => payeeKey(tx.payee) === key);
}

function lookalike(
  lead: Lead,
  context: Context
): [Omit<Finding, "references">, string] | undefined {
  const tx = context.byIndex.get(lead.rows[0] ?? -1);
  if (!tx || lead.like === undefined) return undefined;
  const regular = context.outflows.filter(
    (other) => payeeKey(other.payee) === lead.like
  );
  const real = regular[0]?.payee ?? "";
  const typical = usual(regular.map((other) => Math.abs(other.amount)));
  const value = Math.abs(tx.amount);
  const { shown } = context.money;
  const ratio =
    typical !== undefined && typical > 0 && value / typical >= 1.5
      ? `, ${times(value / typical)} ${shownPayee(real)}'s usual ${shown(typical)}`
      : typical === undefined
        ? ""
        : `, against ${shownPayee(real)}'s usual ${shown(typical)}`;
  const once = rowsOf(context, tx.payee).length === 1 ? "One-off" : "Paid";
  const { day } = context.dates;
  return [
    {
      kind: "lookalike_payee",
      severity: "suspicious",
      label: "Lookalike payee",
      rows: [tx.index],
      dates: [tx.date],
      payee: tx.payee,
      atStake: value,
      detail: `"${shownPayee(tx.payee)}", ${spelling(tx.payee, real)}, took ${shown(value)} on ${day(tx.date)}. ${once}${ratio}, and a near-copy of a payee you actually pay.`,
      brief: `"${shownPayee(tx.payee)}" took ${shown(value)} on ${day(tx.date)}, a near-copy of ${shownPayee(real)}.`,
      why: "That is the classic payment-diversion pattern. Verify through a contact you already trust before treating it as real.",
    },
    real,
  ];
}

function largeFirst(
  lead: Lead,
  context: Context
): Omit<Finding, "references"> | undefined {
  const tx = context.byIndex.get(lead.rows[0] ?? -1);
  if (!tx) return undefined;
  const value = Math.abs(tx.amount);
  const biggest = context.outflows.every(
    (other) => Math.abs(other.amount) <= value
  );
  const day = weekday(tx.date);
  const weekend = day === "Saturday" || day === "Sunday";
  const on = context.dates.day(tx.date);
  return {
    kind: "large_first_payment",
    severity: "suspicious",
    label: "Large payment, new payee",
    rows: [tx.index],
    dates: [tx.date],
    payee: tx.payee,
    atStake: value,
    detail: `"${shownPayee(tx.payee)}", ${context.money.shown(value)} on ${weekend ? `${day} ` : ""}${on}. ${biggest ? "The biggest outflow in the whole statement, and that payee" : "A round amount, and that payee"} appears nowhere else.`,
    brief: `"${shownPayee(tx.payee)}", ${context.money.shown(value)} on ${weekend ? `${day} ` : ""}${on}, to a payee seen nowhere else.`,
    why: "Confirm who authorised it before anything else goes to them.",
  };
}

function duplicate(
  lead: Lead,
  context: Context
): Omit<Finding, "references"> | undefined {
  const [firstIndex, secondIndex] = lead.rows;
  const first = context.byIndex.get(firstIndex ?? -1);
  const second = context.byIndex.get(secondIndex ?? -1);
  if (!first || !second) return undefined;
  const { shown } = context.money;
  const value = Math.abs(second.amount);
  const apart = daysBetween(first.date, second.date);
  const sameDay = apart === 0;
  const all = rowsOf(context, second.payee);
  const monthsElsewhere = [
    ...new Set(
      all
        .map((tx) => tx.date.slice(0, 7))
        .filter((month) => month !== second.date.slice(0, 7))
    ),
  ];
  const oncePerMonth =
    monthsElsewhere.length > 0 &&
    monthsElsewhere.every(
      (month) => all.filter((tx) => tx.date.startsWith(month)).length === 1
    );
  const payee = shownPayee(second.payee);
  const { day, month: named } = context.dates;
  const others = listed(monthsElsewhere.map(named));
  return {
    kind: "duplicate",
    severity: "duplicate",
    label: sameDay ? "Duplicate, same day" : "Probable duplicate",
    rows: [first.index, second.index],
    dates: sameDay ? [second.date] : [first.date, second.date],
    payee: second.payee,
    atStake: value,
    detail: sameDay
      ? `${payee} charged ${shown(value)} twice on the same day, ${day(second.date)}.`
      : `${payee}: ${shown(value)} twice, ${day(first.date)} and ${day(second.date)}, ${String(apart)} day${apart === 1 ? "" : "s"} apart, identical amounts.`,
    brief: sameDay
      ? undefined
      : `${payee}: ${shown(value)} twice, ${day(first.date)} and ${day(second.date)}.`,
    why: oncePerMonth
      ? `${others} ${monthsElsewhere.length === 1 ? "has" : "have"} exactly one charge each, so ask ${payee} to refund one.`
      : `A probable double payment. Check with ${payee} before paying them anything more.`,
  };
}

function jump(
  lead: Lead,
  context: Context
): Omit<Finding, "references"> | undefined {
  const tx = context.byIndex.get(lead.rows[0] ?? -1);
  if (!tx) return undefined;
  const before = rowsOf(context, tx.payee).filter(
    (other) =>
      other.date < tx.date || (other.date === tx.date && other.index < tx.index)
  );
  const previous = before.map((other) => Math.abs(other.amount));
  const last = previous.at(-1);
  if (last === undefined) return undefined;
  const value = Math.abs(tx.amount);
  const typical = usual(previous) ?? last;
  const { shown } = context.money;
  const doubled = cents(value) === cents(typical) * 2;
  const usage = context.usageBased.has(payeeKey(tx.payee));
  const low = Math.min(...previous);
  const high = Math.max(...previous);
  const { day, month: named } = context.dates;
  const months = [
    ...new Set(before.map((other) => named(other.date.slice(0, 7)))),
  ];
  return {
    kind: "price_jump",
    severity: "unusual",
    label: usage ? "Usage bill jumped" : "Charge jumped",
    rows: [tx.index],
    dates: [tx.date],
    payee: tx.payee,
    atStake: (cents(value) - cents(last)) / 100,
    detail: doubled
      ? `${shownPayee(tx.payee)} charged ${shown(value)} on ${day(tx.date)}, exactly double the usual ${shown(typical)}.`
      : `${shownPayee(tx.payee)} jumped to ${shown(value)} on ${day(tx.date)}, against ${low === high ? shown(high) : `${shown(low)} to ${shown(high)}`} in ${listed(months.filter((month) => month !== ""))}, ${times(value / high)} the earlier highest.`,
    brief: doubled
      ? undefined
      : `${shownPayee(tx.payee)} jumped to ${shown(value)} on ${day(tx.date)}, ${times(value / high)} its earlier highest.`,
    why: usage
      ? "Check the account for runaway usage, or something left running."
      : "A plan change or a double bill. Check which.",
  };
}

// Is the file itself sound -----------------------------------------------------------------

interface BalanceBreak {
  readonly tx: Transaction;
  /** Where it sits in the order the balance runs in. */
  readonly at: number;
  readonly expected: number;
  readonly stated: number;
  /** Stated less expected, in cents. */
  readonly residual: number;
}

/** How the running balance runs, and what it checks. */
export interface BalanceRun {
  /** The order its rows run in: as filed, the other way (newest first), or by date. */
  readonly order: "filed" | "reversed" | "dated";
  /** The balance is what is owed, as a card's is, so money out raises it. */
  readonly owed: boolean;
  /** Pairs of neighbouring rows checked: both carry a balance. */
  readonly pairs: number;
  /** Pairs of neighbouring rows in all, one fewer than the rows. */
  readonly possible: number;
  /** Rows with no balance printed, which nothing checks. */
  readonly unbalanced: number;
  readonly breaks: readonly BalanceBreak[];
  /** The rows in that order. */
  readonly rows: readonly Transaction[];
}

/**
 * Each running balance against the one before it plus the transaction, to the cent, in whichever
 * order and sense the file's balance runs: as filed, newest first or by date, and as money held
 * or money owed. The reading with the fewest breaks is the file's (Fellegi and Holt); a tie goes
 * to the file as filed, as money held. Undefined when no row carries a balance.
 */
export function balanceRun(
  transactions: readonly Transaction[]
): BalanceRun | undefined {
  if (!transactions.some((tx) => tx.balance !== undefined)) return undefined;
  const orders = [
    ["filed", transactions],
    ["reversed", transactions.toReversed()],
    [
      "dated",
      transactions.toSorted(
        (a, b) => a.date.localeCompare(b.date) || a.index - b.index
      ),
    ],
  ] as const;
  let best: BalanceRun | undefined;
  for (const [order, rows] of orders) {
    for (const owed of [false, true]) {
      const breaks: BalanceBreak[] = [];
      let pairs = 0;
      for (let at = 1; at < rows.length; at += 1) {
        const previous = rows[at - 1];
        const tx = rows[at];
        if (previous?.balance === undefined || tx?.balance === undefined) {
          continue;
        }
        pairs += 1;
        const expected =
          cents(previous.balance) + (owed ? -1 : 1) * cents(tx.amount);
        const residual = cents(tx.balance) - expected;
        if (residual !== 0) {
          breaks.push({
            tx,
            at,
            expected: expected / 100,
            stated: tx.balance,
            residual,
          });
        }
      }
      if (!best || breaks.length < best.breaks.length) {
        best = {
          order,
          owed,
          pairs,
          possible: Math.max(0, rows.length - 1),
          unbalanced: rows.filter((tx) => tx.balance === undefined).length,
          breaks,
          rows,
        };
      }
    }
  }
  return best;
}

/** One reading of the breaks: each a pattern, with the rows it is about. */
export interface BalanceFinding {
  readonly pattern: BalancePattern;
  readonly breaks: readonly BalanceBreak[];
}

/**
 * The breaks, read as the patterns their residuals make (`BalancePattern`), so a balance printed
 * wrong is one finding and not two broken lines. Neighbouring breaks are read together first.
 */
/** Whether a break sits on the row after another's. */
function follows(other: BalanceBreak | undefined, from: BalanceBreak) {
  return other?.at === from.at + 1;
}

export function balancePatterns(run: BalanceRun): readonly BalanceFinding[] {
  const sign = run.owed ? -1 : 1;
  const signed = (tx: Transaction | undefined) => sign * cents(tx?.amount ?? 0);
  const found: BalanceFinding[] = [];
  const { breaks } = run;
  for (let at = 0; at < breaks.length; at += 1) {
    const one = breaks[at];
    const two = breaks[at + 1];
    const three = breaks[at + 2];
    if (!one) continue;
    if (
      two &&
      three &&
      follows(two, one) &&
      follows(three, two) &&
      one.residual === signed(run.rows[two.at]) &&
      three.residual === signed(run.rows[one.at]) &&
      two.residual === -(one.residual + three.residual)
    ) {
      found.push({ pattern: "swapped", breaks: [one, two] });
      at += 2;
      continue;
    }
    if (two && follows(two, one) && two.residual === -one.residual) {
      found.push({ pattern: "misprinted", breaks: [one] });
      at += 1;
      continue;
    }
    const amount = signed(one.tx);
    found.push({
      pattern:
        amount !== 0 && one.residual === -2 * amount
          ? "sign"
          : amount !== 0 && one.residual === -amount
            ? "repeated"
            : "one_off",
      breaks: [one],
    });
  }
  return found;
}

const regularWords =
  /\b(?:payroll|salar(?:y|ies)|wages?|rent|lease|mortgage|loan|emi|insurance)\b/iu;

/** Whether the file covers a month from start to end, so a payment missing from it means something. */
function coversMonth(month: string, first: string, last: string) {
  return first <= `${month}-03` && last >= `${month}-26`;
}

function regularPayments(context: Context, first: string, last: string) {
  const byPayee = new Map<string, Transaction[]>();
  for (const tx of context.outflows) {
    if (!regularWords.test(tx.payee)) continue;
    const key = payeeKey(tx.payee);
    byPayee.set(key, [...(byPayee.get(key) ?? []), tx]);
  }
  const checks: Check[] = [];
  const findings: Omit<Finding, "references">[] = [];
  const { shown } = context.money;
  for (const rows of byPayee.values()) {
    const months = [...new Set(rows.map((tx) => tx.date.slice(0, 7)))];
    if (months.length < 2) continue;
    const payee = rows[0]?.payee ?? "";
    const name = /payroll|salar|wages?/iu.test(payee)
      ? "payroll"
      : shownPayee(payee).toLowerCase();
    const amounts = rows.map((tx) => Math.abs(tx.amount));
    const typical = usual(amounts) ?? 0;
    const off = rows.filter(
      (tx) => cents(Math.abs(tx.amount)) !== cents(typical)
    );
    for (const tx of off) {
      const value = Math.abs(tx.amount);
      findings.push({
        kind: "regular_changed",
        severity: "unusual",
        label: "Regular payment changed",
        rows: [tx.index],
        dates: [tx.date],
        payee: tx.payee,
        atStake: Math.abs(cents(value) - cents(typical)) / 100,
        detail: `${shownPayee(tx.payee)} was ${shown(value)} on ${context.dates.day(tx.date)}, against ${shown(typical)} every other time.`,
        why: "Confirm the change was meant: a raise, a new hire or a new rate, and not a mistake.",
      });
    }
    const full = months.filter((month) => coversMonth(month, first, last));
    const perMonth = full.map(
      (month) => rows.filter((tx) => tx.date.startsWith(month)).length
    );
    const steady = new Set(perMonth).size <= 1;
    const days = [
      ...new Set(rows.map((tx) => Number(tx.date.slice(8, 10)))),
    ].toSorted((a, b) => a - b);
    const onDays =
      days.length <= 3 ? ` on the ${listed(days.map(ordinal))}` : "";
    if (off.length === 0 && steady) {
      const count = perMonth[0] ?? rows.length / months.length;
      checks.push({
        ok: true,
        detail: `${shownPayee(payee)} is consistent: ${String(rows.length)} payments of ${shown(typical)}${onDays}, ${count === 1 ? "once" : count === 2 ? "twice" : `${String(count)} times`} a month.`,
        brief: `${name} is consistent (${shown(typical)}${onDays}, every month)`,
      });
    } else if (!steady) {
      const fewest = Math.min(...perMonth);
      const most = Math.max(...perMonth);
      const short = full.filter((_, at) => (perMonth[at] ?? 0) === fewest);
      checks.push({
        ok: false,
        detail: `${shownPayee(payee)} ran ${String(fewest)} time${fewest === 1 ? "" : "s"} in ${listed(short.map(monthLabel))}, against ${String(most)} in other months. Check whether one is missing or was paid another way.`,
        brief: `${name} ran ${String(fewest)} time${fewest === 1 ? "" : "s"} in ${listed(short.map(monthLabel))}, against ${String(most)} in other months`,
      });
    }
  }
  return { checks, findings };
}

function dateGaps(transactions: readonly Transaction[], { day }: Dates) {
  const dates = [...new Set(transactions.map((tx) => tx.date))].toSorted();
  const first = dates[0];
  const last = dates.at(-1);
  if (first === undefined || last === undefined || dates.length < 3) {
    return undefined;
  }
  let longest = { days: 0, from: first, to: first };
  for (let at = 1; at < dates.length; at += 1) {
    const from = dates[at - 1] ?? first;
    const to = dates[at] ?? first;
    const days = daysBetween(from, to);
    if (days > longest.days) longest = { days, from, to };
  }
  const span = `${day(first)} to ${day(last)}`;
  if (longest.days <= 14) {
    return {
      ok: true,
      detail: `No gaps in the dates: something on the account at least every ${String(longest.days)} days, ${span}.`,
      brief: "there are no gaps in the dates",
    } satisfies Check;
  }
  return {
    ok: false,
    detail: `Nothing on the account from ${day(longest.from)} to ${day(longest.to)}, ${String(longest.days)} days. If it was in use then, lines may be missing from this export.`,
    brief: `nothing on the account from ${day(longest.from)} to ${day(longest.to)} (${String(longest.days)} days), so lines may be missing`,
  } satisfies Check;
}

/** A break in the balance, said as what its residuals show (`balancePatterns`). */
function balanceFinding(
  pattern: BalancePattern,
  first: BalanceBreak,
  second: BalanceBreak | undefined,
  money: Money,
  dates: Dates
): Omit<Finding, "references"> {
  const { tx } = first;
  const at = dates.day;
  const breaks = second ? [first, second] : [first];
  const base = {
    kind: "balance_break" as const,
    pattern,
    severity: "unusual" as const,
    rows: breaks.map((one) => one.tx.index),
    dates: [...new Set(breaks.map((one) => one.tx.date))],
    payee: tx.payee,
  };
  const off = Math.abs(first.residual) / 100;
  if (pattern === "misprinted") {
    return {
      ...base,
      label: "Balance printed wrong",
      atStake: off,
      detail: `The balance printed on ${at(tx.date)} (${shownPayee(tx.payee)}) is off by ${money.shown(off)}: it reads ${money.shown(first.stated)} where the transactions give ${money.shown(first.expected)}, and the next balance agrees with the transactions again.`,
      why: "The transactions agree with each other, so it is the printed balance that is wrong, not a payment. Worth knowing if you use that balance anywhere.",
    };
  }
  if (pattern === "sign") {
    const reads = tx.amount < 0 ? "money out" : "money in";
    const says = tx.amount < 0 ? "money in" : "money out";
    return {
      ...base,
      label: "Sign doesn't follow",
      atStake: Math.abs(tx.amount),
      detail: `On ${at(tx.date)} (${shownPayee(tx.payee)}) the row reads ${money.shown(Math.abs(tx.amount))} as ${reads}, but the balance moves as if it were ${says}.`,
      why: "Either the row's Dr/Cr is the other way round or the balance is. Check that line on the bank's own statement.",
    };
  }
  if (pattern === "repeated") {
    return {
      ...base,
      label: "Listed, balance unmoved",
      atStake: Math.abs(tx.amount),
      detail: `On ${at(tx.date)} (${shownPayee(tx.payee)}) ${money.shown(Math.abs(tx.amount))} is listed, but the balance didn't move: the line may be in the export twice.`,
      why: "A line listed twice inflates every total that includes it. Check it against the bank's own statement.",
    };
  }
  if (pattern === "swapped" && second) {
    return {
      ...base,
      label: "Rows out of order",
      atStake: Math.abs(tx.amount),
      detail: `The rows on ${at(tx.date)} (${shownPayee(tx.payee)}) and ${at(second.tx.date)} (${shownPayee(second.tx.payee)}) follow the balance only in the other order: they are listed swapped.`,
      why: "Nothing is missing: the two lines are out of order. Totals are unaffected.",
    };
  }
  return {
    ...base,
    label: "Balance doesn't follow",
    atStake: off,
    detail: `On ${at(tx.date)} (${shownPayee(tx.payee)}) the balance reads ${money.shown(first.stated)}, but the balance before plus this transaction is ${money.shown(first.expected)}: ${money.shown(off)} unaccounted for.`,
    why: "A balance that doesn't follow, alone, means a line of that amount missing before it or this line's amount misread. Check the bank's own statement for that day.",
  };
}

// Putting it together -------------------------------------------------------------------------

const severityOrder: Readonly<Record<Severity, number>> = {
  suspicious: 0,
  duplicate: 1,
  unusual: 2,
  check: 3,
};
const kindOrder: Partial<Readonly<Record<FindingKind, number>>> = Object.freeze(
  {
    lookalike_payee: 0,
    large_first_payment: 1,
    balance_break: 2,
  }
);

export function secondLook(input: {
  readonly transactions: readonly Transaction[];
  readonly leads: readonly Lead[];
  /** Lines of the file that did not read as a transaction. */
  readonly skipped: number;
  /** Only the start of the file was read. */
  readonly cut: boolean;
  readonly usageBased: ReadonlySet<string>;
  readonly others: readonly OtherFile[];
  readonly money: Money;
}): SecondLook {
  const { transactions, money } = input;
  const outflows = transactions.filter((tx) => tx.amount < 0);
  const dates = transactions.map((tx) => tx.date).toSorted();
  const said = datesOf(dates);
  const context: Context = {
    transactions,
    byIndex: new Map(transactions.map((tx) => [tx.index, tx])),
    outflows,
    money,
    usageBased: input.usageBased,
    dates: said,
  };
  const first = dates[0] ?? "";
  const last = dates.at(-1) ?? "";

  const drafted: { finding: Omit<Finding, "references">; real?: string }[] = [];
  const covered = new Set<number>();
  for (const lead of input.leads) {
    if (lead.kind === "asked") continue;
    let made: Omit<Finding, "references"> | undefined;
    let real: string | undefined;
    if (lead.kind === "lookalike_payee") {
      const worked = lookalike(lead, context);
      if (worked) [made, real] = worked;
    } else if (lead.kind === "large_first_payment") {
      made = largeFirst(lead, context);
    } else if (lead.kind === "duplicate") {
      made = duplicate(lead, context);
    } else {
      made = jump(lead, context);
    }
    if (!made) continue;
    const marked = made.rows.at(-1);
    // One row, one finding: a second lead on the same charge is the same thing to check.
    if (marked !== undefined && covered.has(marked)) continue;
    for (const row of made.rows) covered.add(row);
    drafted.push(
      real === undefined ? { finding: made } : { finding: made, real }
    );
  }

  // What the model asked to mark, unless the counting already marked those very rows.
  for (const lead of input.leads) {
    if (lead.kind !== "asked") continue;
    const rows = lead.rows.filter((row) => !covered.has(row));
    const shownRows = rows
      .map((row) => context.byIndex.get(row))
      .filter((tx) => tx !== undefined);
    const [firstRow] = shownRows;
    if (!firstRow) continue;
    for (const row of rows) covered.add(row);
    drafted.push({
      finding: {
        kind: "asked",
        severity: "check",
        label: "Marked to check",
        rows,
        dates: [...new Set(shownRows.map((tx) => tx.date))].slice(0, 3),
        payee: firstRow.payee,
        atStake:
          shownRows.reduce(
            (total, tx) => total + cents(Math.abs(tx.amount)),
            0
          ) / 100,
        detail: `${shownPayee(firstRow.payee)}, ${money.shown(Math.abs(firstRow.amount))} on ${said.day(firstRow.date)}${shownRows.length > 1 ? ` and ${String(shownRows.length - 1)} more` : ""}. ${lead.reason}`,
        why: "",
      },
    });
  }

  const checks: Check[] = [];
  // First, because every total and every "nothing stood out" below covers only these rows.
  if (input.cut) {
    const rows = `${String(transactions.length)} row${transactions.length === 1 ? "" : "s"}`;
    checks.push({
      ok: false,
      detail: `Only the start of the file reached me: ${rows}${first === "" ? "" : `, ${said.day(first)} to ${said.day(last)}`}. The rest wasn't read, so every total and finding here covers only these rows.`,
      brief: `only the start of the file reached me (${rows}${last === "" ? "" : `, up to ${said.day(last)}`}), so the totals cover only those`,
    });
  }
  const run = balanceRun(transactions);
  if (run) {
    const read =
      run.order === "reversed"
        ? ", read newest first as the file lists it"
        : run.order === "dated"
          ? ", read by date"
          : "";
    const owed = run.owed ? " The balance is what is owed, as on a card." : "";
    // Only what was checked is said: a row with no balance checks nothing (R17d).
    if (run.breaks.length === 0 && run.pairs > 0) {
      const all = run.pairs === run.possible;
      const pairs = `${String(run.pairs)} of ${String(run.possible)} pair${run.possible === 1 ? "" : "s"} of rows`;
      checks.push({
        ok: true,
        detail: all
          ? `The balance column reconciles: every running balance is the one before it plus that transaction, across all ${String(transactions.length)} rows (${pairs} checked${read}).${owed}`
          : `The balance column reconciles where it could be checked: ${pairs}${read}. ${String(run.unbalanced)} row${run.unbalanced === 1 ? " has" : "s have"} no balance, so nothing checks ${run.unbalanced === 1 ? "it" : "them"}.${owed}`,
        brief: all
          ? `the balance column reconciles across all ${String(transactions.length)} rows (${pairs})`
          : `the balance column reconciles for the ${pairs} it could check (${String(run.unbalanced)} row${run.unbalanced === 1 ? " has" : "s have"} no balance)`,
      });
    }
    const patterns = balancePatterns(run);
    for (const { pattern, breaks } of patterns.slice(0, 5)) {
      const [head, next] = breaks;
      if (!head) continue;
      drafted.push({
        finding: balanceFinding(pattern, head, next, money, said),
      });
    }
    if (patterns.length > 5) {
      checks.push({
        ok: false,
        detail: `The balance doesn't follow at ${String(run.breaks.length)} lines in all; the first 5 are in the findings.`,
        brief: `the balance doesn't follow at ${String(run.breaks.length)} lines`,
      });
    }
  }
  const regular = regularPayments(context, first, last);
  checks.push(...regular.checks);
  for (const finding of regular.findings) drafted.push({ finding });
  const gaps = dateGaps(transactions, said);
  if (gaps) checks.push(gaps);
  if (input.skipped > 0) {
    checks.push({
      ok: false,
      detail: `${String(input.skipped)} line${input.skipped === 1 ? "" : "s"} of the file didn't read as a transaction and ${input.skipped === 1 ? "is" : "are"} left out of every total.`,
      brief: `${String(input.skipped)} line${input.skipped === 1 ? "" : "s"} didn't read as a transaction and ${input.skipped === 1 ? "is" : "are"} left out of the totals`,
    });
  }

  const findings: Finding[] = [];
  for (const { finding, real } of drafted) {
    findings.push({
      ...finding,
      references: referencesFor(finding, real, input.others, money),
    });
  }
  findings.sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] ||
      (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) ||
      b.atStake - a.atStake
  );

  const urgent = findings.filter(
    (finding) => finding.severity === "suspicious"
  );
  const priority = Math.min(2, urgent.length);
  const typical = median(outflows.map((tx) => Math.abs(tx.amount)));
  const priorityIsLarge =
    priority > 0 &&
    urgent
      .slice(0, priority)
      .every((finding) => finding.atStake >= Math.max(1000, typical * 10));
  return { findings, priority, priorityIsLarge, checks };
}
