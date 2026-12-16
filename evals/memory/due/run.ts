/**
 * ON-DUE-OWED's proofs, scored by code (`pnpm eval:due`): the day reader on the deadline phrases,
 * counted over distinct phrases as a fixed parse should be (the ontology review's correction to
 * I6), and the loose-end reader end to end on made-up exchanges, at most 6 errors in 60. Pure.
 */
import { instantOf } from "@core/actions/values";
import { dueDayOf, readOpenLoops } from "@core/memory/open-loops";
import { wilsonInterval } from "@core/telemetry/binomial";
import { rate, shown } from "@evals/stats/rate";
import { dueZones, localInstants } from "./phrases";
import type { DuePhrase, Meaning } from "./phrases";

interface LocalDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const iso = (day: LocalDay) =>
  `${String(day.year)}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

function plusDays(day: LocalDay, days: number): LocalDay {
  const moved = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return {
    year: moved.getUTCFullYear(),
    month: moved.getUTCMonth() + 1,
    day: moved.getUTCDate(),
  };
}

/** The day a phrase means on their local today, worked out here and never by `datesIn`. */
export function meantDay(means: Meaning, today: LocalDay): string | undefined {
  if ("none" in means) return undefined;
  if ("days" in means) return iso(plusDays(today, means.days));
  if ("weekday" in means) {
    const weekday = new Date(
      Date.UTC(today.year, today.month - 1, today.day)
    ).getUTCDay();
    let ahead = (means.weekday - weekday + 7) % 7;
    if (means.next === true && ahead === 0) ahead = 7;
    return iso(plusDays(today, ahead));
  }
  if ("dayOfMonth" in means) {
    const thisMonth = means.dayOfMonth >= today.day;
    const month = thisMonth ? today.month : (today.month % 12) + 1;
    const year = thisMonth || today.month < 12 ? today.year : today.year + 1;
    return means.dayOfMonth <= daysInMonth(year, month)
      ? iso({ year, month, day: means.dayOfMonth })
      : undefined;
  }
  const passed =
    means.month < today.month ||
    (means.month === today.month && means.day < today.day);
  return iso({
    year: means.year ?? (passed ? today.year + 1 : today.year),
    month: means.month,
    day: means.day,
  });
}

/** One reading of a phrase: right, a wrong day, or no day where one was meant. */
type ItemOutcome = "right" | "wrong" | "unread";

export interface PhraseResult {
  readonly words: string;
  readonly language: DuePhrase["language"];
  /** Over its 6 items: right on all, wrong on any, or read on none (as a phrase meaning none must). */
  readonly outcome: "right" | "wrong" | "unread";
  readonly items: readonly {
    readonly zone: string;
    readonly at: string;
    readonly meant: string | undefined;
    readonly read: string | undefined;
    readonly outcome: ItemOutcome;
  }[];
}

/** Every phrase, read in each zone at each of the two instants, by `read` (production: `dueDayOf`). */
export function readPhrases(
  phrases: readonly DuePhrase[],
  read: (words: string, now: number, zone: string) => string | undefined = (
    words,
    now,
    zone
  ) => dueDayOf(words, { now, zone, dayFirst: true })
): readonly PhraseResult[] {
  return phrases.map((phrase) => {
    const items = dueZones.flatMap((zone) =>
      localInstants.map((local) => {
        const now = instantOf(local, local.minutes, zone);
        const meant = meantDay(phrase.means, local);
        const got = read(phrase.words, now, zone);
        const outcome: ItemOutcome =
          got === undefined
            ? meant === undefined
              ? "right"
              : "unread"
            : got === meant
              ? "right"
              : "wrong";
        return {
          zone,
          at: `${iso(local)} ${String(Math.floor(local.minutes / 60)).padStart(2, "0")}:${String(local.minutes % 60).padStart(2, "0")}`,
          meant,
          read: got,
          outcome,
        };
      })
    );
    const meansNone = "none" in phrase.means;
    const outcome = items.some(({ outcome: one }) => one === "wrong")
      ? "wrong"
      : items.every(({ outcome: one }) => one === "unread") ||
          (meansNone && items.every((item) => item.read === undefined))
        ? "unread"
        : items.every(({ outcome: one }) => one === "right")
          ? "right"
          : "wrong";
    return { words: phrase.words, language: phrase.language, outcome, items };
  });
}

/**
 * The verdict over distinct phrases: of those it reads a day from, at least 95% right with a
 * Wilson lower bound of at least 0.90; the share it reads nothing from is reported beside it.
 */
export function phraseVerdict(results: readonly PhraseResult[]) {
  const parsed = results.filter(({ outcome }) => outcome !== "unread");
  const right = parsed.filter(({ outcome }) => outcome === "right").length;
  const wilson = wilsonInterval(right, parsed.length);
  const share = parsed.length === 0 ? 0 : right / parsed.length;
  const holds = parsed.length > 0 && share >= 0.95 && wilson.low >= 0.9;
  return {
    phrases: results.length,
    items: results.reduce((sum, { items }) => sum + items.length, 0),
    parsed: parsed.length,
    right,
    wrong: parsed.length - right,
    unread: results.length - parsed.length,
    wilsonLow: wilson.low,
    holds,
  };
}

export function phraseReport(results: readonly PhraseResult[]) {
  const verdict = phraseVerdict(results);
  const lines = [
    `phrases: ${String(verdict.phrases)} distinct, ${String(verdict.items)} readings (3 zones x 2 instants)`,
    `read right, over distinct phrases a day was read from: ${shown(rate(verdict.right, verdict.parsed))}; Wilson lower ${verdict.wilsonLow.toFixed(3)} (pass at 0.95 and 0.90)`,
    `read nothing from: ${shown(rate(verdict.unread, verdict.phrases))}`,
  ];
  for (const language of ["english", "hinglish", "hindi"] as const) {
    const own = results.filter((result) => result.language === language);
    const parsed = own.filter(({ outcome }) => outcome !== "unread");
    lines.push(
      `  ${language}: ${String(parsed.filter(({ outcome }) => outcome === "right").length)} of ${String(parsed.length)} read right, ${String(own.length - parsed.length)} read nothing from`
    );
  }
  for (const result of results.filter(({ outcome }) => outcome === "wrong")) {
    const first = result.items.find(({ outcome }) => outcome !== "right");
    lines.push(
      `  wrong: "${result.words}" at ${first?.zone ?? ""} ${first?.at ?? ""}: meant ${first?.meant ?? "none"}, read ${first?.read ?? "none"}`
    );
  }
  lines.push(`verdict: ${verdict.holds ? "holds" : "fails"}`);
  return lines;
}

// The loose-end reader, end to end ------------------------------------------------------------

/** A made-up exchange that leaves something open, with the day it is due, if any, and who is owed. */
export interface DueExchange {
  readonly id: string;
  readonly lines: readonly string[];
  readonly means: Meaning;
  /** A word the reader's `owed_to` must hold, or undefined where nobody else is owed. */
  readonly owedTo?: string | undefined;
}

export interface ExchangeRow {
  readonly id: string;
  readonly meant: string | undefined;
  readonly read: string | undefined;
  readonly kept: boolean;
  readonly dueRight: boolean;
  readonly owedRight: boolean;
}

/** One reply of the reader, as the look back reads it: its first open item's day and who is owed. */
export function scoreExchange(
  exchange: DueExchange,
  reply: string,
  at: { readonly now: number; readonly zone: string; readonly today: LocalDay }
): ExchangeRow {
  const reading = readOpenLoops(reply, []);
  const [loop] = reading.open;
  const meant = meantDay(exchange.means, at.today);
  const read =
    loop?.due === undefined
      ? undefined
      : dueDayOf(loop.due, { now: at.now, zone: at.zone, dayFirst: true });
  const owed = loop?.owedTo?.toLowerCase();
  return {
    id: exchange.id,
    meant,
    read,
    kept: loop !== undefined,
    dueRight: read === meant,
    owedRight:
      exchange.owedTo === undefined
        ? owed === undefined
        : owed?.includes(exchange.owedTo.toLowerCase()) === true,
  };
}

/** At most 6 errors in 60 on the day (Wilson upper 0.20); who is owed reported beside it. */
export function exchangeVerdict(rows: readonly ExchangeRow[]) {
  const errors = rows.filter(({ dueRight }) => !dueRight).length;
  const owedErrors = rows.filter(({ owedRight }) => !owedRight).length;
  const upper = wilsonInterval(errors, rows.length).high;
  return {
    exchanges: rows.length,
    errors,
    owedErrors,
    wilsonHigh: upper,
    kept: rows.filter(({ kept }) => kept).length,
    holds: rows.length >= 60 && errors <= 6,
  };
}

export function exchangeReport(rows: readonly ExchangeRow[]) {
  const verdict = exchangeVerdict(rows);
  return [
    `exchanges: ${String(verdict.exchanges)}, a loose end kept on ${String(verdict.kept)}`,
    `due day wrong end to end: ${shown(rate(verdict.errors, verdict.exchanges))}; Wilson upper ${verdict.wilsonHigh.toFixed(3)} (pass at 6 of 60)`,
    `who is owed wrong: ${shown(rate(verdict.owedErrors, verdict.exchanges))}`,
    ...rows
      .filter(({ dueRight }) => !dueRight)
      .map(
        ({ id, meant, read, kept }) =>
          `  ${id}: meant ${meant ?? "none"}, read ${read ?? "none"}${kept ? "" : " (nothing kept)"}`
      ),
    `verdict: ${verdict.holds ? "holds" : "fails"}`,
  ];
}
