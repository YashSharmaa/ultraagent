/**
 * A job's card: one message that says where the work is, changed in place as it moves (decisions
 * LM5 and LM6, so nobody has to ask whether it froze). It shows the stage, the time so far,
 * what has been read and found so far, the next step, a question when there is one, and how it
 * ended. Every word is code's own, from rows and fixed copy: a stage line is the work's own fixed
 * words ("Looking on cradleworks.example."), never a model's or a page's, and the found-so-far line is
 * made by code from what was checked. Each line has to be true whenever it goes, so an ending says
 * how it ended and promises nothing about what comes after it. Pure.
 */
import { z } from "zod";
import { hostOfAddress, siteOf } from "../browser/domains";
import { keptOptionsSchema } from "../orchestration/report";
import type { TaskStatus } from "../orchestration/task";
import { currencyDigits, priceText } from "../turn/disclosure";

/** What a card is drawn from, read off the job's rows. */
export interface JobView {
  /** A few of their own words naming the job. */
  readonly label: string;
  readonly kind: string;
  readonly status: TaskStatus;
  readonly stopReason?: string | undefined;
  /** Epoch ms. */
  readonly createdAt: number;
  readonly finishedAt?: number | undefined;
  /** The newest step the work named, in code's own fixed words. */
  readonly stage?: string | undefined;
  /** The site its browser is on now, read off its last page by code. */
  readonly on?: string | undefined;
  readonly pagesRead: number;
  /** For a job of several parts run side by side. */
  readonly parts?:
    | { readonly done: number; readonly total: number }
    | undefined;
  /** What has been found so far, as code put it: "3 options, from ₹9,298". */
  readonly found?: string | undefined;
  /** What it is waiting on them for, while it waits. */
  readonly question?: string | undefined;
}

/** The fixed words a card is made of, from `copy.tasks` (config). */
export interface JobCardCopy {
  readonly cardHeader: string;
  readonly cardWaiting: string;
  readonly cardQueued: string;
  readonly cardStarting: string;
  readonly cardSearching: string;
  readonly cardChecking: string;
  readonly cardOn: string;
  readonly cardPages: string;
  readonly cardPage: string;
  readonly cardParts: string;
  readonly cardFound: string;
  readonly cardNext: string;
  readonly cardNextShopping: string;
  readonly cardNextFlight: string;
  readonly cardNextBrowser: string;
  readonly cardNextResearch: string;
  readonly cardNextAnswer: string;
  readonly cardAsking: string;
  readonly cardNoButtons: string;
  readonly cardDone: string;
  readonly cardStopped: string;
  readonly cardUnanswered: string;
  readonly cardOutOfTime: string;
  readonly cardOverBudget: string;
  readonly cardBroke: string;
  readonly cardLeft: string;
  readonly cardLeftAsking: string;
  readonly cardFoundOptions: string;
  readonly cardFoundOption: string;
  readonly cardFoundUnpriced: string;
  readonly cardFoundAt: string;
}

interface JobCard {
  /** What the person sees. */
  readonly text: string;
  /** The same without the clock: a change here is news, and a change only there is not (C-10). */
  readonly content: string;
  /** Stop and What's left? go under it while it runs. */
  readonly controls: boolean;
  /** It has ended, and this is the last it shows. */
  readonly settled: boolean;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** "0:42", "12:05", "1:02:10": time so far, as a clock on a card reads. */
export function elapsedClock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${String(minutes)}:${rest}`;
}

/** The placeholder the content hash takes in place of the clock. */
const noClock = "·";

const endedStatuses: ReadonlySet<TaskStatus> = new Set([
  "done",
  "failed",
  "cancelled",
]);

function isSentence(text: string) {
  return /[.!?…]$/u.test(text.trim());
}

function asSentence(text: string) {
  const trimmed = text.trim();
  return isSentence(trimmed) ? trimmed : `${trimmed}.`;
}

/** Every part has handed back, and what they found is being checked and put together. */
function allPartsBack(view: JobView) {
  return view.parts !== undefined && view.parts.done >= view.parts.total;
}

/** What the job is doing now, in one short sentence. */
function stageLine(view: JobView, copy: JobCardCopy) {
  if (view.status === "queued") return copy.cardQueued;
  if (view.status === "judging" || allPartsBack(view)) return copy.cardChecking;
  if (view.stage !== undefined && view.stage.trim() !== "") {
    return asSentence(view.stage);
  }
  if (view.on !== undefined) return fill(copy.cardOn, { site: view.on });
  // A search names no step of its own, so it says what it is doing.
  return view.kind === "research" || view.kind === "shopping"
    ? copy.cardSearching
    : copy.cardStarting;
}

/** How far it has got: pages read, and parts done where it has parts. */
function countsLine(view: JobView, copy: JobCardCopy) {
  const counts = [
    view.pagesRead > 0
      ? fill(view.pagesRead === 1 ? copy.cardPage : copy.cardPages, {
          count: String(view.pagesRead),
        })
      : undefined,
    view.parts !== undefined && view.parts.total > 1
      ? fill(copy.cardParts, {
          done: String(view.parts.done),
          total: String(view.parts.total),
        })
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return counts.length === 0 ? undefined : counts.join(" · ");
}

function nextStep(view: JobView, copy: JobCardCopy) {
  if (view.status === "judging" || allPartsBack(view)) {
    return copy.cardNextAnswer;
  }
  switch (view.kind) {
    case "shopping":
      return copy.cardNextShopping;
    case "flight":
      return copy.cardNextFlight;
    case "browser":
      return copy.cardNextBrowser;
    default:
      return copy.cardNextResearch;
  }
}

/** How it ended, in one line that is true whatever comes after it. */
function endingLine(view: JobView, copy: JobCardCopy, clock: string) {
  const values = { label: view.label, elapsed: clock };
  if (view.status === "done") return fill(copy.cardDone, values);
  if (view.status === "cancelled") {
    return fill(
      view.stopReason === "no_answer" ? copy.cardUnanswered : copy.cardStopped,
      values
    );
  }
  switch (view.stopReason) {
    case "deadline":
      return fill(copy.cardOutOfTime, values);
    case "budget":
    case "steps":
      return fill(copy.cardOverBudget, values);
    default:
      return fill(copy.cardBroke, values);
  }
}

function lines(
  view: JobView,
  copy: JobCardCopy,
  clock: string,
  options: { readonly buttons: boolean }
) {
  if (endedStatuses.has(view.status)) {
    const counts = countsLine(view, copy);
    return [
      endingLine(view, copy, clock),
      counts === undefined ? undefined : asSentence(counts),
    ];
  }
  const values = { label: view.label, elapsed: clock };
  if (view.status === "waiting_approval") {
    return [
      fill(copy.cardWaiting, values),
      view.question === undefined
        ? undefined
        : fill(copy.cardAsking, { question: view.question }),
      options.buttons ? undefined : copy.cardNoButtons,
    ];
  }
  const counts = countsLine(view, copy);
  return [
    fill(copy.cardHeader, values),
    stageLine(view, copy),
    counts,
    view.found === undefined
      ? undefined
      : fill(copy.cardFound, { found: view.found }),
    fill(copy.cardNext, { next: nextStep(view, copy) }),
    options.buttons ? undefined : copy.cardNoButtons,
  ];
}

/** The card as it stands now. */
export function jobCard(
  view: JobView,
  now: number,
  copy: JobCardCopy,
  options: { readonly buttons: boolean }
): JobCard {
  const settled = endedStatuses.has(view.status);
  const until = settled ? (view.finishedAt ?? now) : now;
  const clock = elapsedClock(until - view.createdAt);
  const shown = (time: string) =>
    lines(view, copy, time, options)
      .filter((line): line is string => line !== undefined && line !== "")
      .join("\n");
  return {
    text: shown(clock),
    // A settled card's clock is fixed, so it is part of what it says.
    content: settled ? shown(clock) : shown(noClock),
    controls: !settled,
    settled,
  };
}

/** The one line "What's left?" gets: where it is, and what comes next. */
export function jobLeftLine(view: JobView, now: number, copy: JobCardCopy) {
  if (endedStatuses.has(view.status)) {
    return endingLine(
      view,
      copy,
      elapsedClock((view.finishedAt ?? now) - view.createdAt)
    );
  }
  if (view.status === "waiting_approval" && view.question !== undefined) {
    return fill(copy.cardLeftAsking, {
      label: view.label,
      question: view.question,
    });
  }
  const counts = countsLine(view, copy);
  return fill(copy.cardLeft, {
    label: view.label,
    stage: stageLine(view, copy).replace(/[.!?…]+$/u, ""),
    counts: counts === undefined ? "" : `, ${counts}`,
    next: nextStep(view, copy),
    elapsed: elapsedClock(now - view.createdAt),
  });
}

/** A price as the card of picks shows it: real cents kept, ".00" dropped (CT1). */
function shownPrice(price: {
  readonly amountMinor: number;
  readonly currency: string;
}) {
  return priceText(price).replace(/[.,]00(?=\D*$)/u, "");
}

/**
 * What has been found so far, from the newest options code kept as the work read them (an
 * `options` item, `core/browser/read-options.ts`): how many, and the lowest price among them in
 * one currency. Nothing when there is nothing kept yet, or what is there cannot be read.
 */
export function foundSoFarLine(
  optionsText: string | undefined,
  copy: Pick<
    JobCardCopy,
    "cardFoundOptions" | "cardFoundOption" | "cardFoundUnpriced"
  >
) {
  if (optionsText === undefined) return undefined;
  let kept: unknown;
  try {
    kept = JSON.parse(optionsText);
  } catch {
    return undefined;
  }
  const parsed = keptOptionsSchema.safeParse(kept);
  if (!parsed.success || parsed.data.offers.length === 0) return undefined;
  const { offers } = parsed.data;
  const prices = offers.flatMap((offer) => offer.price ?? []);
  const [first] = prices;
  const lowest = prices
    .filter((price) => price.currency === first?.currency)
    .toSorted((left, right) => left.amountMinor - right.amountMinor)[0];
  if (lowest === undefined) {
    return fill(copy.cardFoundUnpriced, { count: String(offers.length) });
  }
  return fill(
    offers.length === 1 ? copy.cardFoundOption : copy.cardFoundOptions,
    {
      count: String(offers.length),
      price: shownPrice(lowest),
    }
  );
}

/** A price a store's page stated, as code kept it for the job's progress (SXSY3-7). */
const priceSeenSchema = z.object({
  amount: z.number().nonnegative().max(1e12),
  currency: z.string().regex(/^[A-Z]{3}$/u),
});

/** The most stores a progress line names, newest first. */
const mostPricesSaid = 3;

/**
 * What a shopping job has found so far before its card is made (SXSY3-7): the price each store's
 * own page stated, newest first, one a store, "₹24,990 at croma.com, ₹24,989 at flipkart.com".
 * From what code kept off each page's markup (`price` items), never a model's words; nothing when
 * there is none, or none can be read.
 */
export function pricesSoFarLine(
  seen: readonly { readonly url: string; readonly text: string }[],
  copy: Pick<JobCardCopy, "cardFoundAt">
) {
  const bySite = new Map<string, string>();
  for (const item of seen) {
    const site = siteOfAddress(item.url);
    if (site === undefined || bySite.has(site)) continue;
    let kept: unknown;
    try {
      kept = JSON.parse(item.text);
    } catch {
      continue;
    }
    const price = priceSeenSchema.safeParse(kept).data;
    if (price === undefined) continue;
    const amountMinor = Math.round(
      price.amount * 10 ** currencyDigits(price.currency)
    );
    bySite.set(
      site,
      fill(copy.cardFoundAt, {
        price: shownPrice({ amountMinor, currency: price.currency }),
        site,
      })
    );
  }
  const said = [...bySite.values()].slice(0, mostPricesSaid);
  return said.length === 0 ? undefined : said.join(", ");
}

/** The site an address is on, as a person would say it: "cradleworks.example". */
export function siteOfAddress(address: string | undefined) {
  const host = address === undefined ? undefined : hostOfAddress(address);
  return host === undefined ? undefined : siteOf(host);
}
