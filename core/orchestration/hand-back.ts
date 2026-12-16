/**
 * What a worker's hand-back still owes, and what its record holds when it is stopped before it hands
 * back, read by code off the evidence we wrote as its tools ran. A shopping job ends in a card of
 * picks and a store's photo (decisions SC5, SC10), so a worker near a limit is left enough calls to
 * make them (SC11), and one stopped on a limit still sends what it had made (SC12).
 */
import { cardModel, optionOfOffer, pickListText } from "../cards/options";
import type { CardKind } from "../cards/options";
import { cardText } from "../cards/text";
import { pageVerdict } from "../browser/stage";
import { storePageOf } from "../commerce/fine-print";
import { readSiteOf } from "../research/read-set";
import { codeKind } from "./kinds";
import { stepCostMicros } from "./limits";
import { choiceOwed } from "./pick";
import { keptOptionsSchema, readKinds } from "./report";
import type { comparedKinds, EvidenceItem, KeptOptions } from "./report";

/** Options kept in one `options` item. Two or more make a card; one kept option is a line. */
function keptCount(text: string) {
  return keptOptionsOf(text)?.offers.length ?? 0;
}

function keptOptionsOf(text: string): KeptOptions | undefined {
  try {
    return keptOptionsSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/** A card of two kept picks or more is on the record. */
function hasCard(evidence: readonly EvidenceItem[]) {
  return evidence.some(
    ({ kind, text }) => kind === "options" && keptCount(text) >= 2
  );
}

/** A store's photo was kept for the result: `show_photo` writes this only once the photo is kept. */
function hasPhoto(evidence: readonly EvidenceItem[]) {
  return evidence.some(({ source }) => source === "show_photo");
}

interface HandBackOwed {
  /** The card of picks is still to make. */
  readonly card: boolean;
  /** The store's photo is still to make. */
  readonly photo: boolean;
  /**
   * A code job's run is still to come back: no reply of `run_code`'s is on its record as our code
   * settled it, so whatever the relay hands back is its own words and nothing its code did (QC2,
   * RPL30).
   */
  readonly reply: boolean;
  /**
   * A code job's reply came back and nothing ran on its machine: no run of its own, no file
   * brought in, no figure checked, so nothing it says rests on its work (RPL30): its claims, a gap
   * that says it could not verify what it never opened, or a question for a file it never tried to
   * bring in (S04: "Could you attach sheet-8bc1aa9220.csv again?", with the CSV in its brief). A
   * question that needs them, such as a locked file's password, comes after the file is brought
   * in, which is a mark of its machine's. Never our own stop line.
   */
  readonly run: boolean;
  /** Model calls the hand-back still needs, one tool a call as the tools ask: these and `finish_task`. */
  readonly calls: number;
}

/**
 * What our code kept of a code job's run (CH-AS-SETTLED): `run_code`'s last reply as settled, or
 * undefined while none has come back.
 */
interface SettledRun {
  /**
   * It is our own line for a run that stopped or was held (`stoppedLines`, HX44, GU2): no go of
   * the relay's changes a budget, a deadline or the screen's hold.
   */
  readonly ownStop: boolean;
}

/** Anything the job's own machine did on its record: a run, a file brought in or read back. */
function ranOnMachine(evidence: readonly EvidenceItem[]) {
  return evidence.some(
    ({ kind }) => kind === "execution" || kind === "file_readback"
  );
}

/**
 * What a worker's hand-back still needs, the one place each kind's debt is read (RPL30). A shopping
 * job owes its card and its photo: research may make them and need not. A code job owes its run's
 * reply, from a run on its machine: the relay only hands that reply back. A tool it was not granted
 * is never owed. Read off the job's own record, never its words.
 */
export function handBackOwed(input: {
  readonly kind: string;
  readonly granted: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  /** A code job's settled reply, where one is on its record. */
  readonly settled?: SettledRun | undefined;
}): HandBackOwed {
  const shopping = input.kind === "shopping";
  const code = input.kind === codeKind && input.granted.includes("run_code");
  const card =
    shopping &&
    input.granted.includes("report_options") &&
    !hasCard(input.evidence);
  const photo =
    shopping &&
    input.granted.includes("show_photo") &&
    !hasPhoto(input.evidence);
  const reply = code && input.settled === undefined;
  const run =
    code &&
    input.settled !== undefined &&
    !input.settled.ownStop &&
    !ranOnMachine(input.evidence);
  return {
    card,
    photo,
    reply,
    run,
    calls: 1 + (card ? 1 : 0) + (photo ? 1 : 0),
  };
}

/** The two times a shopping hand-back can be sent back. Either one sent back means the next is taken. */
export const handBackAskedIds = {
  card: "finish-card-asked",
  photo: "finish-photo-asked",
  wider: "finish-wider-asked",
  options: "finish-options-asked",
  /** An option's worker of a planned comparison, sent back once for its rows (SXSY2-14). */
  rows: "finish-rows-asked",
  /** A research worker every page of which turned the reader away, sent back once to read elsewhere (DDD8). */
  elsewhere: "finish-elsewhere-asked",
  /** A worker that named no pick they asked for, with the options read, sent back once (STY24). */
  pick: "finish-pick-asked",
  /** A code job whose reply came back with no run on its machine, sent back once (RPL30). */
  run: "finish-run-asked",
} as const;

/**
 * The mark `run_code` writes on a code job's record when it is called (RPL30): with it, a relay with
 * no reply yet is told to wait for the one at work; without it, to call it.
 */
export const codeRunStartedId = "run-code-started";

/**
 * The registry's words for each thing a code job's hand-back is sent back for (RPL30): to call
 * `run_code` where nothing on its record says it was, to wait for the call at work, or to run on its
 * machine. The first keeps QC2's direct words, which brought the call 3 times in 3 on record, where
 * one note for both ("if you have not called run_code ...; if you have ...") brought it once in 3.
 */
export const codeOwedNotes = {
  start: "note/code.run-first",
  wait: "note/code.wait-reply",
  run: "note/code.run-owed",
} as const;

/** A product search's own send-backs, one of which takes the next hand-back whatever it holds. */
const shoppingAskedIds: ReadonlySet<string> = new Set([
  handBackAskedIds.card,
  handBackAskedIds.photo,
  handBackAskedIds.wider,
]);

/** What `optionsOwed` reads of a hand-back: its own side-by-side rows and the claims they rest on. */
interface ComparedHandBack {
  readonly claims: readonly { readonly evidence: readonly string[] }[];
  readonly compared?:
    | {
        /** What the rows are, as the worker says (CBK10); left out, nothing is owed. */
        readonly kind?: (typeof comparedKinds)[number] | undefined;
        readonly rows: readonly { readonly claim: number }[];
      }
    | undefined;
}

/**
 * The kinds of option a card shows (CBK10): things a person chooses between that have a look of
 * their own. A comparison of rules, facts or prices of one service (`other`), or one with no kind,
 * never owes a card: the founders asked for cards only "logically where they might be required".
 */
const lookKinds: ReadonlySet<string> = new Set<(typeof comparedKinds)[number]>([
  "place",
  "stay",
  "event",
  "product",
]);

/**
 * Whether a hand-back that is not a shopping job's names options it read on their own pages and has
 * no card of them (CBK2): read off the worker's own structured output, never its words. Its
 * `compared` has two rows or more, each stated by a claim that cites a page this job read, it
 * holds `report_options`, no card of two kept options is on its record, it was not sent back for
 * this before, and it has room for the card and the hand-back again. The founders' coworking
 * comparison and Goa weekend of 2026-11-23 came back as words alone, with a card's tools held.
 */
export function optionsOwed(input: {
  readonly kind: string;
  readonly granted: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  readonly report: ComparedHandBack;
  readonly room?: WorkerRoom | undefined;
}) {
  if (input.kind === "shopping" || input.kind === "flight") return false;
  // Only options that have a look, as the worker's own `compared.kind` says (CBK10).
  if (!lookKinds.has(input.report.compared?.kind ?? "")) return false;
  if (!input.granted.includes("report_options")) return false;
  if (hasCard(input.evidence)) return false;
  // Once for the card, and only its own send-back counts (JN2): a worker sent back to read
  // elsewhere (DDD8) or for its rows (SXSY2-14) that then compares options still owes their card.
  if (input.evidence.some(({ id }) => id === handBackAskedIds.options)) {
    return false;
  }
  if (input.room !== undefined && !roomFor(2, input.room)) return false;
  const pages = new Set(
    input.evidence.filter(({ kind }) => kind === "page").map(({ id }) => id)
  );
  const onPages = (input.report.compared?.rows ?? []).filter(({ claim }) =>
    (input.report.claims[claim]?.evidence ?? []).some((id) => pages.has(id))
  );
  return onPages.length >= 2;
}

/**
 * Whether a hand-back owes the pick they asked for before it is taken (decision STY24): it named
 * none where a pick is owed (`choiceOwed`, the very reading that makes the lead's "unsettled"), its
 * claims cite two things read or more, so the options were read and the choice is the worker's to
 * make from them, it was not sent back for this before, and it has room for one more go and its
 * hand-back (`roomForRetry`). Once only, so it never keeps a worker from finishing; the caller asks
 * it only on the decision layer's clear yes that they asked for one option. A code job's relay
 * copies its reply as settled and is never asked: what a code job owes before it may finish is
 * `codeSendBack`'s alone (RPL30), so a hand-back meets one of the two rules, never both. Pure.
 */
export function pickOwedBack(input: {
  readonly kind: string;
  readonly evidence: readonly EvidenceItem[];
  readonly report: Parameters<typeof choiceOwed>[0] & {
    readonly claims: readonly { readonly evidence: readonly string[] }[];
  };
  /** Their own words. */
  readonly request: string;
  readonly room?: WorkerRoom | undefined;
}) {
  if (input.kind === "shopping" || input.kind === codeKind) return false;
  if (input.evidence.some(({ id }) => id === handBackAskedIds.pick)) {
    return false;
  }
  if (input.room !== undefined && !roomForRetry(input.room)) return false;
  if (!choiceOwed(input.report, input.request)) return false;
  const read = new Set(
    input.evidence.filter(({ kind }) => readKinds.has(kind)).map(({ id }) => id)
  );
  const cited = new Set(
    input.report.claims.flatMap(({ evidence }) =>
      evidence.filter((id) => read.has(id))
    )
  );
  return cited.size >= 2;
}

function siteOfLink(url: string | undefined) {
  if (url === undefined || !URL.canParse(url)) return undefined;
  return readSiteOf(new URL(url).hostname);
}

/**
 * A card narrower than what the worker read (decision SH3): picks from one store when it read a
 * second store's product page too, or fewer than three picks when it read three store pages or
 * more. A full card holds 3 to 5 from two stores or more where they exist. Only what was read
 * counts, so a worker is never sent to read more, only to report again from its readings.
 */
/** The store product pages a worker read, each by its address, with its site. */
function storePagesOf(evidence: readonly EvidenceItem[]) {
  const storePages = new Map<string, string>();
  for (const item of evidence) {
    if (item.kind !== "page" || item.source !== "web_fetch") continue;
    if (item.url === undefined || storePages.has(item.url)) continue;
    const site = siteOfLink(item.url);
    if (site !== undefined && storePageOf(item.url, item.text) !== undefined) {
      storePages.set(item.url, site);
    }
  }
  return storePages;
}

/**
 * Whether a shopping worker sent back for its card should read more first (decision CC7): it read
 * fewer than three stores' product pages, or only one store's, so no card of 3 to 5 picks from two
 * stores can come of its readings alone. A live cot-shopping ask ("no cost limit, solid, auto
 * swing") came back as one product.
 */
export function readTooLittle(evidence: readonly EvidenceItem[]) {
  const storePages = storePagesOf(evidence);
  return storePages.size < 3 || new Set(storePages.values()).size < 2;
}

/** How many picks the last card kept, or 0 with none. */
function keptPicks(evidence: readonly EvidenceItem[]) {
  return (
    evidence
      .filter(({ kind }) => kind === "options")
      .map(({ text }) => keptOptionsOf(text))
      .findLast((options) => (options?.offers.length ?? 0) > 0)?.offers
      .length ?? 0
  );
}

export function cardIsNarrow(evidence: readonly EvidenceItem[]) {
  const last = evidence
    .filter(({ kind }) => kind === "options")
    .map(({ text }) => keptOptionsOf(text))
    .findLast((options) => (options?.offers.length ?? 0) > 0);
  if (last?.vertical !== "product" || last.offers.length < 2) {
    return false;
  }
  const storePages = storePagesOf(evidence);
  const keptSites = new Set(
    last.offers.flatMap((offer) => siteOfLink(offer.link) ?? [])
  );
  const anotherStore =
    keptSites.size === 1 &&
    [...storePages.values()].some((site) => !keptSites.has(site));
  const fewer = last.offers.length < 3 && storePages.size >= 3;
  return anotherStore || fewer;
}

/**
 * Whether a shopping worker's `finish_task` is sent back, and for what. Once only, whichever it was
 * for, so the second hand-back is taken whatever it holds and a worker is never wedged (SC5, SC10).
 * A card is owed once it has read two pages; the photo once it has a card and holds `show_photo`.
 */
/** What a worker has left, for whether a send-back to widen its card can still be finished. */
interface WorkerRoom {
  readonly stepsUsed: number;
  readonly stepLimit: number;
  readonly spentMicros: number;
  readonly budgetMicros: number;
  /** What its last step cost, where known: a growing context is priced as it now is (OJ-3). */
  readonly lastStepMicros?: number | undefined;
  /**
   * Whether one more step can run and end before the job's wrap-up, by its deadline (JN4,
   * `timeForAStep`): false, and no send-back or retry is room for it, whatever its steps and money.
   */
  readonly timeLeft?: boolean | undefined;
}

/**
 * A wider card costs two more calls, `report_options` and `finish_task`, and a third for luck, at
 * what its steps have cost so far. Without that room it is not asked: the live run of 2026-11-08
 * was sent back on its last steps and stopped on its limit before the hand-back, so the person got
 * "I hit my limit" in place of why each pick (SH3).
 */
function roomToWiden(room: WorkerRoom) {
  return roomFor(3, room);
}

/**
 * An option's worker's owed rows cost one more call, `finish_task`, and one for luck (SXSY2-14):
 * without that room it is not asked, so a send-back never leaves it no step to hand back in.
 */
export function roomForRows(room: WorkerRoom) {
  return roomFor(2, room);
}

/**
 * Reading elsewhere costs a search, a page and `finish_task` (DDD8): without that room a worker is
 * not sent back, so a send-back never leaves it no step to hand back in.
 */
export function roomToReadElsewhere(room: WorkerRoom) {
  return roomFor(3, room);
}

/**
 * Whether a worker read nothing because every page it opened turned the reader away (DDD8): one
 * refusal at least, and not one page read. The founder's deep dive had a worker whose seven reads
 * were all turned away hand back with half its steps unused. A worker that read something, or
 * that tried to read nothing, is no such worker. Read off the job's own record, never its words.
 */
export function turnedAwayEverywhere(evidence: readonly EvidenceItem[]) {
  return (
    evidence.some((item) => item.kind === "refused") &&
    !evidence.some((item) => readKinds.has(item.kind))
  );
}

/**
 * A worker the judge would send back once has room for that go only with two more calls at what
 * its steps have cost so far, the go and its hand-back, as an option's owed rows (decision LQC1).
 * Without it the hand-back it made is its last word, judged in full and said as judged: the live
 * job of 2026-12-02 handed back at 253,614 micros of a 200,000 budget, was sent back, was stopped
 * on its budget at the next step's gate, and the person got nothing of what it had finished.
 */
export function roomForRetry(room: WorkerRoom) {
  return roomFor(2, room);
}

/** Room for this many more calls, at what its steps have cost so far. */
function roomFor(calls: number, room: WorkerRoom) {
  const step = stepCostMicros({ ...room, stepMarginMicros: 0 });
  return (
    room.timeLeft !== false &&
    room.stepLimit - room.stepsUsed >= calls &&
    room.budgetMicros - room.spentMicros >= calls * step
  );
}

/**
 * A search and a round of product pages, the card and `finish_task`, and one for luck: what reading
 * more before the card takes (CC7).
 */
const callsToReadMore = 5;

/**
 * Whether a code job's hand-back is sent back, and for what (QC2, RPL30): for its run's reply while
 * none has come back, as often as a go and its hand-back can still be paid for and run by the
 * deadline (`roomForRetry`, LQC9), since a relay that hands back before `run_code` answers ends the
 * job on nothing its code did (the cold check's S04: finish_task, run_code, finish_task with the
 * code agent still at work, 12 s in, and "couldn't back up anything" with their CSV attached); and
 * once, with the same room, for a run on its machine where its reply came back and nothing ran
 * there (the replay's S12 after this round's first fix: a reply of no claims and one gap, "The
 * clauses ... could not be verified", with no file brought in). Without room the hand-back is taken as it is, so a job is never wedged.
 */
export function codeSendBack(input: {
  readonly kind: string;
  readonly granted: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  /** A code job's settled reply, where one is on its record. */
  readonly settled?: SettledRun | undefined;
  /** What the worker has left. Without it nothing is sent back. */
  readonly room?: WorkerRoom | undefined;
}): "start" | "wait" | "run" | undefined {
  if (input.kind !== codeKind) return undefined;
  if (input.room === undefined || !roomForRetry(input.room)) return undefined;
  const owed = handBackOwed(input);
  if (owed.reply) {
    return input.evidence.some(({ id }) => id === codeRunStartedId)
      ? "wait"
      : "start";
  }
  if (
    owed.run &&
    !input.evidence.some(({ id }) => id === handBackAskedIds.run)
  ) {
    return "run";
  }
  return undefined;
}

export function sendBackFor(input: {
  readonly kind: string;
  readonly granted: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  /** What the worker has left. Without it a card is never sent back to be widened. */
  readonly room?: WorkerRoom | undefined;
}): "card" | "card_more" | "photo" | "wider" | undefined {
  if (input.kind !== "shopping") return undefined;
  // Once for the card, its photo or its width, whichever it was (SC5, SC10): only these count (JN2).
  if (input.evidence.some(({ id }) => shoppingAskedIds.has(id))) {
    return undefined;
  }
  const owed = handBackOwed(input);
  // A card it cannot make 3 to 5 picks from two stores of, with room to read more, reads more
  // first (CC7): no card yet, or a card of two kept picks (F09; a card of 2 went out on a read of
  // two store pages, since "wider" asks only from what was read).
  const readMore =
    input.room !== undefined &&
    readTooLittle(input.evidence) &&
    roomFor(callsToReadMore, input.room);
  if (owed.card) {
    const pages = input.evidence.filter(({ kind }) => kind === "page").length;
    if (pages < 2) return undefined;
    return readMore ? "card_more" : "card";
  }
  if (
    readMore &&
    input.granted.includes("report_options") &&
    keptPicks(input.evidence) === 2
  ) {
    return "card_more";
  }
  if (
    input.granted.includes("report_options") &&
    input.room !== undefined &&
    roomToWiden(input.room) &&
    cardIsNarrow(input.evidence)
  ) {
    return "wider";
  }
  return owed.photo ? "photo" : undefined;
}

// What a stopped worker had found ----------------------------------------------------------------

const kindOfVertical: Readonly<Record<KeptOptions["vertical"], CardKind>> = {
  flight: "flight",
  stay: "stay",
  table: "place",
  place: "place",
  ride: "other",
  event: "other",
  product: "product",
};

interface PageRead {
  readonly title?: string | undefined;
  readonly host: string;
}

export interface FoundInRecord {
  /** The last options it kept, checked against its pages by code (RV3), if any. */
  readonly options?: KeptOptions | undefined;
  /** Pages it read, by their own title and site, in the order read. */
  readonly pages: readonly PageRead[];
  /**
   * The last page its browser read, by the page's own title and site: how far a browser job got,
   * as code read it (decision BR8). Undefined when no browser read a page.
   */
  readonly reached?: PageRead | undefined;
}

function hostOf(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** A shop's title often runs on after a bar with words for search engines, never for people. */
function plainTitle(title: string | undefined) {
  const head = title?.split(/\s+[|｜]\s+/u)[0];
  return cardText(head !== undefined && head.length >= 6 ? head : title, 80);
}

/** How many options a card is drawn for: one is said in words and has no card (CT1). */
const cardFrom = 2;

/**
 * The options their card was drawn from, out of all a job kept, in order: the last that had a card
 * of two or more, since that is the card they saw last, or else the last with any. A later, shorter
 * set never stands in for it: the live cot run's card showed two cradles from one store, a last
 * report of one pick from another store went on as the offer, and "number 1" named a pick the card
 * never showed (XB7).
 */
export function cardOptionsOf(
  sets: readonly (KeptOptions | undefined)[]
): KeptOptions | undefined {
  const withAny = sets.filter(
    (set): set is KeptOptions => set !== undefined && set.offers.length > 0
  );
  return (
    withAny.findLast((set) => set.offers.length >= cardFrom) ?? withAny.at(-1)
  );
}

/**
 * The options one `options` record holds, by its id: the set a kept card of options was drawn from,
 * which its file names (OFC1). Undefined where the job holds no such record, it cannot be read, or
 * it holds fewer than a card is drawn for, so no card goes beside an offer it cannot be shown to
 * match (OFC2).
 */
export function optionsOfRecord(
  evidence: readonly EvidenceItem[],
  id: string | undefined
): KeptOptions | undefined {
  if (id === undefined) return undefined;
  const item = evidence.find((one) => one.id === id && one.kind === "options");
  const options = item === undefined ? undefined : keptOptionsOf(item.text);
  return options !== undefined && options.offers.length >= cardFrom
    ? options
    : undefined;
}

/** What a worker's record holds of what it found: its kept options and the pages it read. */
export function foundInRecord(
  evidence: readonly EvidenceItem[],
  mostPages = 4
): FoundInRecord {
  const kept = evidence
    .filter(({ kind }) => kind === "options")
    .flatMap(({ text }) => keptOptionsOf(text) ?? []);
  const options = cardOptionsOf(kept);
  const seen = new Set<string>();
  const pages: PageRead[] = [];
  for (const item of evidence) {
    if (item.kind !== "page" || item.source !== "web_fetch") continue;
    const host = hostOf(item.url);
    if (host === undefined || item.url === undefined || seen.has(item.url)) {
      continue;
    }
    seen.add(item.url);
    // `web_fetch` writes the page's title as its first line.
    pages.push({ title: plainTitle(item.text.split("\n")[0]), host });
    if (pages.length >= mostPages) break;
  }
  // The browser's own readings write the page's title as their first line too (BR8). A site's
  // block, its error page or a check is never how far it got: BookMyShow's "Attention Required!"
  // went out as "My browser got as far as Attention Required!" on the live audit of 2026-11-10,
  // beside its own refusal (FS8).
  const last = evidence.findLast(
    (item) =>
      item.kind === "page" &&
      item.source === "browser_snapshot" &&
      hostOf(item.url) !== undefined &&
      pageVerdict({
        url: item.url ?? "",
        title: item.text.split("\n")[0] ?? "",
        text: item.text,
      }).verdict === "ok"
  );
  const reachedHost = hostOf(last?.url);
  const reached =
    last === undefined || reachedHost === undefined
      ? undefined
      : { title: plainTitle(last.text.split("\n")[0]), host: reachedHost };
  return { options, pages, reached };
}

/** The kept options as the numbered list that goes under their card, the same words. */
export function keptPickList(options: KeptOptions) {
  return pickListText(
    cardModel({
      kind: kindOfVertical[options.vertical],
      heading: options.heading,
      options: options.offers.map((offer) =>
        optionOfOffer({
          ...offer,
          vertical: options.vertical,
          completion: "link",
        })
      ),
    })
  );
}

/** "Title (site); Title (site)", for the pages a stopped worker had read. */
export function pagesReadText(pages: readonly PageRead[]) {
  return pages
    .map(({ title, host }) => (title ? `${title} (${host})` : host))
    .join("; ");
}
