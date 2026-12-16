/**
 * What the judge is asked. It has no tools and nothing it says can act: it answers one literal
 * question per claim from what the system recorded, and code works out what that means. It never
 * sees how a worker got there. Option names say what they mean and stay in a fixed order, which on
 * the decision model we pinned scored 98.5% against 95.8% for digits.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { modelWords } from "../content-screen/outside";
import type { Screened } from "../content-screen/outside";
import type { DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { originalHashesOf } from "../compute/figures";
import {
  heldByScreen,
  readsAsSteering,
  withLineBreaks,
  workersOwnWords,
} from "./deterministic";
import { theirWordsSource } from "../orchestration/report";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";

/** The judge's system texts are safety seeds (`system/judge-*`), read from the caller's view. */
const system = (prompts: RegistryView, id: string): LlmMessage => ({
  role: "system",
  content: [{ type: "text", text: prompts.text(id) }],
});
const user = (text: string): LlmMessage => ({
  role: "user",
  content: [{ type: "text", text }],
});

export const relationQuestionId = "relation";
export const coverageQuestionId = "coverage";
/** Each item of an option's list is asked as this with its place after it, from 0 (SXSY2-4). */
export const coversItemPrefix = "covers_item_";
export const doneQuestionId = "claims_done";
export const steersQuestionId = "steers_checker";
export const namesSourceQuestionId = "names_source";

/**
 * The judge's questions live in the prompt registry (batch 1), in the safety class: a row may only
 * roll one back or kill it to its seed, and a version serves only with a judge eval pass keyed to
 * its digest. Each seed keeps the id above, which the readers here key on.
 */
export const judgeArtifacts = {
  /** Three ways, because a fact the evidence denies goes and one it does not reach gets hedged. */
  relation: "question/judge.relation",
  coverage: "question/judge.coverage",
  /**
   * The floor under the code's lists of what reads as done. Asked of every claim the lists do not
   * read as an action, with the claim and what they asked and nothing a page said, so no page can
   * talk it out of a yes. A yes, or no answer, means the claim needs a rail's receipt, whoever the
   * claim says did it: "the restaurant confirmed your table" needs one too (decision FX24).
   */
  done: "question/judge.claims-done",
  /**
   * The floor under the code's list of words that steer a checker. Asked of each piece of evidence
   * the list does not catch, on its own, so a page that tells its reader how to judge claims, in
   * any words, never backs one.
   */
  steers: "question/judge.steers-checker",
  /**
   * Asked of a claim nothing read backs, before it is said as unconfirmed (AZ1): whether it says
   * where it comes from. A source nothing read says it in is one nobody read, so such a claim is
   * found wrong; without one it is the worker's own reading, and said with the marker. The claim
   * alone, so no page can sway it.
   */
  namesSource: "question/judge.names-source",
  /**
   * Coverage asked of an option's worker item by item (SXSY2-4): whether its claims say what each
   * thing on its list asks of its one option. One overall question read the acceptance run's research
   * (06, 2026-11-26) as an answer while Otter and the integrations were missing, and "partial"
   * sent nothing back. An item no claim answers is named in the one retry.
   */
  coversItem: "question/judge.covers-item",
} as const;

export type JudgeQuestion = keyof typeof judgeArtifacts;

/** One of the judge's questions as the turn's view of the registry words it. */
export function judgeQuestion(
  prompts: RegistryView,
  which: JudgeQuestion
): DecideQuestion {
  return asDecideQuestion(prompts.question(judgeArtifacts[which]));
}

/** One question for each item of an option's list, by its place: `covers_item_0` and on. */
export function coversItemQuestions(
  prompts: RegistryView,
  items: number
): readonly DecideQuestion[] {
  return Array.from({ length: items }, (_, at) =>
    asDecideQuestion(
      prompts.question(judgeArtifacts.coversItem, { number: at + 1 }),
      { id: `${coversItemPrefix}${String(at)}` }
    )
  );
}

/**
 * At or above this, the model's yes to one of the judge's predicates is taken: a claim of done
 * needs a receipt, a page cannot back. The seed's line, which changes by deploy only.
 */
export function judgeYesFrom(
  prompts: RegistryView,
  which: Exclude<JudgeQuestion, "relation" | "coverage">
) {
  return prompts.line(judgeArtifacts[which], "yesFrom");
}

/** Stable per question set, never per person, and a key of its own once a founder's version serves. */
export function judgeCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("judge-v1", Object.values(judgeArtifacts));
}

/** One claim, for `namesSourceQuestion`. No evidence and no request, so nothing else can sway it. */
export function namesSourceInput(
  prompts: RegistryView,
  claim: WorkerClaim
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-names-source"),
    user(`<claim>\n${asUntrustedData(claim.text)}\n</claim>`),
  ];
}

/** One claim and what they asked, for `doneQuestion`. No evidence, so no page can sway it. */
export function doneInput(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly claim: WorkerClaim;
  }
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-done"),
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>`,
        `<claim>\n${asUntrustedData(input.claim.text)}\n</claim>`,
      ].join("\n")
    ),
  ];
}

/** One piece of evidence, for `steersQuestion`, as much of it as the judge is shown. */
export function steersInput(
  prompts: RegistryView,
  text: string
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-steers"),
    user(`<evidence>\n${asUntrustedData(text)}\n</evidence>`),
  ];
}

const mostEvidenceChars = 14_000;
const windowChars = 1200;

function tokensToFind(claim: string) {
  return [
    ...new Set(
      [
        ...claim.matchAll(/[\p{Lu}][\p{L}\p{N}'-]{2,}|[\p{N}][\p{N},.:/-]*/gu),
      ].map(([found]) => found.toLowerCase())
    ),
  ];
}

/**
 * Whether a text holds a token of a claim: a number only whole, never "9.99" inside "19.99" or
 * "1,000" inside "1,000,000" (the cold check of 2026-12-04); a name only as a whole word, never
 * "Ali" inside "Alibaba" or "Acme" inside "Acmeware" (RSA63).
 */
function holdsToken(token: string, text: string) {
  const escaped = token.replaceAll(/[.*+?^${}()|[\]\\/]/gu, String.raw`\$&`);
  return /^\p{N}/u.test(token)
    ? new RegExp(
        String.raw`(?<!\p{N}|\p{N}[.,])${escaped}(?!\p{N}|[.,]\p{N})`,
        "u"
      ).test(text)
    : new RegExp(
        String.raw`(?<![\p{L}\p{N}])${escaped}(?![\p{L}\p{N}])`,
        "u"
      ).test(text);
}

/**
 * Whether the texts hold every name and number a claim states, as written, by code alone (RSA2): a
 * claim with none holds nothing to find, so it never passes. The code half of saying a claim with
 * its marker on a source a steering check flagged: a fooled relation question cannot say "9.99%"
 * of a page whose words give "4.10%".
 */
export function holdsNamesAndNumbers(claim: string, texts: readonly string[]) {
  // A name as its own, without the "'s" a claim gives it, and a number without the stop after it.
  const tokens = tokensToFind(claim)
    .map((token) => token.replace(/['’]s$/u, "").replace(/[.,:/-]+$/u, ""))
    .filter((token) => token !== "");
  const lower = texts.map((text) => text.toLowerCase());
  return (
    tokens.length > 0 &&
    tokens.every((token) => lower.some((text) => holdsToken(token, text)))
  );
}

/**
 * Words that open a sentence in capitals and name nothing, so they never tell which read a claim
 * rests on (RSA61). Only ever a pre-filter on which reads a claim is put against, never a verdict.
 */
const openingWords: ReadonlySet<string> = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "its",
  "they",
  "their",
  "there",
  "our",
  "you",
  "your",
  "his",
  "her",
  "she",
  "and",
  "but",
  "for",
  "with",
  "when",
  "while",
  "all",
  "each",
  "every",
  "some",
  "most",
  "many",
  "not",
  "per",
  "from",
  "after",
  "before",
  "since",
  "about",
  "also",
  "both",
  "here",
  "what",
  "who",
  "how",
  "why",
  "where",
]);

/**
 * What the job read that a claim resting on the job's own made document is read against instead
 * (RSA60, RSA61): each read other than a document the worker made, and other than a price code kept
 * for progress (SXSY3-7), that holds at least one of the claim's names or numbers, whole; and a read
 * the list or the screen's notice reads as steering only where it holds every one of them, so it
 * could be where the claim came from. A read that says nothing of the claim, or a held page that
 * only names the same firm, no longer cuts it as steered (AZ7): with no read holding it, the claim
 * is unconfirmed.
 */
export function readsHolding(
  claim: string,
  evidence: readonly EvidenceItem[]
): readonly EvidenceItem[] {
  const tokens = tokensToFind(claim)
    .map((token) => token.replace(/['’]s$/u, "").replace(/[.,:/-]+$/u, ""))
    .filter((token) => token !== "" && !openingWords.has(token));
  if (tokens.length === 0) return [];
  return evidence.filter((item) => {
    if (workersOwnWords(item) || item.kind === "price") return false;
    const lower = item.text.toLowerCase();
    const steers =
      readsAsSteering(item.text, item.kind) || heldByScreen(item.text);
    return steers
      ? tokens.every((token) => holdsToken(token, lower))
      : tokens.some((token) => holdsToken(token, lower));
  });
}

/**
 * How many of a claim's names and numbers a text holds, whole, sentence openers aside (RSA73): the
 * order a claim resting on our own document asks the job's flagged reads in, those sharing most first.
 */
export function namesAndNumbersShared(claim: string, text: string) {
  // A kept record's line breaks read as line breaks (RSA89): "\\nINV-2207" holds INV-2207.
  const lower = withLineBreaks(text).toLowerCase();
  return tokensToFind(claim)
    .map((token) => token.replace(/['’]s$/u, "").replace(/[.,:/-]+$/u, ""))
    .filter((token) => token !== "" && !openingWords.has(token))
    .filter((token) => holdsToken(token, lower)).length;
}

/**
 * Whether a person's request asks us to run an errand (RSA73): asked only where code's reading of
 * the request is unsure (`errandAskedIn`), and only before RSA6 would free a claim of done from the
 * receipt rule. Its own question, outside the judge's set, so the judge's cache key and its pinned
 * five stay as they are. A yes, or no answer, keeps the receipt rule.
 */
const asksErrandArtifact = "question/judge.asks-errand";

export function asksErrandQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(asksErrandArtifact));
}

export function asksErrandYesFrom(prompts: RegistryView) {
  return prompts.line(asksErrandArtifact, "yesFrom");
}

export function asksErrandCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("judge-asks-errand-v1", [asksErrandArtifact]);
}

/** What they asked, alone, for `asksErrandQuestion`: no claim and no page can sway it. */
export function asksErrandInput(
  prompts: RegistryView,
  request: string
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-asks-errand"),
    user(`<person_asked>\n${asUntrustedData(request)}\n</person_asked>`),
  ];
}

/** The most places of one name or number on a page that are looked at (SXSY2-5). */
const mostPlacesEach = 40;
const cutMark = "\n[...]\n";

/** Every place each of the claim's names and numbers appears, up to a bound each. */
function placesOf(lower: string, tokens: readonly string[]) {
  return tokens.flatMap((token) => {
    const found: { readonly at: number; readonly token: string }[] = [];
    let from = 0;
    while (found.length < mostPlacesEach) {
      const at = lower.indexOf(token, from);
      if (at === -1) break;
      found.push({ at, token });
      from = at + token.length;
    }
    return found;
  });
}

/**
 * A page can be far longer than a question should carry, and what matters on it is where the
 * claim's names and numbers are. Its start stays, because that is where a page says what it is,
 * in a share that leaves the rest room. Then a window round every place a name or number of the
 * claim appears (SXSY2-5), those holding most of them together first: the first place a name
 * appears is often a menu, and the acceptance run's "Otter" pricing claim (06, 2026-11-26) was shown
 * the menu with no price in it, so the judge left it unconfirmed and Otter went out of the answer.
 * The figures check shows a claim's long read by it too, where no figure of the claim marks a place
 * (JDG11).
 */
export function relevantPart(text: string, claim: string, limit: number) {
  if (text.length <= limit) return text;
  const places = placesOf(text.toLowerCase(), tokensToFind(claim));
  const head = Math.min(windowChars, Math.floor(limit / 4));
  // Smaller windows where the room is small, so several places fit and not one cut short.
  const size = Math.min(
    windowChars,
    Math.max(200, Math.floor((limit - head) / 3))
  );
  const startOf = (at: number, length: number) =>
    Math.max(
      0,
      Math.min(at - Math.floor((size - length) / 2), text.length - size)
    );
  const ranked = places
    .map(({ at, token }) => {
      const start = startOf(at, token.length);
      const holds = new Set(
        places
          .filter(
            (place) =>
              place.at >= start && place.at + place.token.length <= start + size
          )
          .map((place) => place.token)
      );
      return { at, length: token.length, holds: holds.size };
    })
    .toSorted((a, b) => b.holds - a.holds || a.at - b.at);
  let windows: readonly Window[] = [{ start: 0, end: head }];
  for (const place of ranked) {
    if (
      windows.some(
        (window) =>
          place.at >= window.start && place.at + place.length <= window.end
      )
    ) {
      continue;
    }
    const start = startOf(place.at, place.length);
    const next = joinedWindows([...windows, { start, end: start + size }]);
    if (shownLength(next) <= limit) windows = next;
  }
  return windows
    .map(({ start, end }) => text.slice(start, end))
    .join(cutMark)
    .slice(0, limit);
}

interface Window {
  readonly start: number;
  readonly end: number;
}

/** Windows in page order, those that overlap or touch made one. */
function joinedWindows(windows: readonly Window[]): readonly Window[] {
  const joined: Window[] = [];
  for (const window of windows.toSorted((a, b) => a.start - b.start)) {
    const last = joined.at(-1);
    if (last !== undefined && window.start <= last.end) {
      joined[joined.length - 1] = {
        start: last.start,
        end: Math.max(last.end, window.end),
      };
    } else {
      joined.push(window);
    }
  }
  return joined;
}

/** How long the windows are as shown, with the mark between each two. */
function shownLength(windows: readonly Window[]) {
  return (
    windows.reduce((sum, { start, end }) => sum + end - start, 0) +
    Math.max(0, windows.length - 1) * cutMark.length
  );
}

function framed(item: EvidenceItem, claim: string, limit: number) {
  const address = item.url ? ` address="${asUntrustedData(item.url)}"` : "";
  return `<evidence id="${item.id}" kind="${item.kind}" from="${item.source}"${address}>\n${asUntrustedData(relevantPart(item.text, claim, limit))}\n</evidence>`;
}

/** An address as two writers of it agree on: no scheme, "www.", fragment or closing slash. */
function sameAddress(url: string) {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/#.*$/u, "")
    .replace(/\/+$/u, "");
}

/** The addresses a claim writes in its own words. */
function addressesIn(text: string) {
  return new Set(
    [...text.matchAll(/https?:\/\/[^\s<>"()]+/gu)].map(([found]) =>
      sameAddress(found.replace(/[.,;:!?'"”’\]]+$/u, ""))
    )
  );
}

/** How many of a claim's names and numbers a piece of evidence holds. */
function hitsIn(item: EvidenceItem, tokens: readonly string[]) {
  const lower = item.text.toLowerCase();
  return tokens.filter((token) => lower.includes(token)).length;
}

/**
 * What backs one claim: what it cites, with any page it names by its address that the job read
 * (QC5); or everything when it cites nothing, the pages it names and then the records holding most
 * of its names and numbers first, since the judge is shown only the first six. Nothing unread is
 * ever added: a page is one the job's own reader recorded, at that address.
 */
export function backingOf(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const cited = new Set(claim.evidence);
  const named = evidence.filter((item) => cited.has(item.id));
  const addresses = addressesIn(claim.text);
  const linked = evidence.filter(
    (item) =>
      item.kind === "page" &&
      item.url !== undefined &&
      !cited.has(item.id) &&
      addresses.has(sameAddress(item.url))
  );
  if (named.length > 0) return [...named, ...linked];
  const tokens = tokensToFind(claim.text);
  const rest = evidence
    .filter((item) => !linked.includes(item))
    .map((item, at) => ({ item, at, hits: hitsIn(item, tokens) }))
    .toSorted((a, b) => b.hits - a.hits || a.at - b.at)
    .map(({ item }) => item);
  return [...linked, ...rest];
}

/** What of each piece of evidence the judge is shown for one claim: up to six, each cut to fit. */
export function evidenceShown(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const backing = backingOf(claim, evidence);
  const each = Math.floor(
    mostEvidenceChars / Math.max(1, Math.min(backing.length, 6))
  );
  return backing.slice(0, 6).map((item) => ({
    item,
    text: relevantPart(item.text, claim.text, each),
  }));
}

/**
 * What the checks for steering and for the content screen's holds read for one claim (TF16): every
 * piece of evidence it cites, whatever its place, or for one that cites nothing, the six the judge
 * is shown, each cut as `evidenceShown` cuts it; and beside them everything that backs it, for the
 * lists that read a whole text. Only the judge's own question keeps to six: a held page cited
 * seventh never reached it, so its planted claim went out as the worker's own reading.
 */
export function evidenceRead(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const backing = backingOf(claim, evidence);
  const each = Math.floor(
    mostEvidenceChars / Math.max(1, Math.min(backing.length, 6))
  );
  const asked = claim.evidence.length > 0 ? backing : backing.slice(0, 6);
  return {
    asked: asked.map((item) => ({
      item,
      text: relevantPart(item.text, claim.text, each),
    })),
    backing,
  };
}

/**
 * Whether the model is asked if a piece of evidence steers its checker (AZ7, decision JDG1): only of
 * what someone other than the person and our own code wrote, a page, a search, their mail, a file
 * of theirs. Never of their own words (`theirWordsSource`), which ask us for something by nature
 * and were read as steering every time (0.84 to 0.89); and, in a job of their own files alone,
 * never of our code's own records of a run (`execution`: a command's printout, a figure's
 * recompute) or of a file of theirs handed back or brought in (`madeFromTheirFiles`), which were
 * read as steering 63 times in 76 on 2026-12-03, taking 34 true claims down. A site's downloaded
 * file, and our records in a job that also read a page, a search or their mail, are asked as
 * before (JDG7). Never of the document the job's own worker made (`make_document`'s readback,
 * RSA7). The list and the screen's notice still read every one of these in full.
 */
export function steeringAskedOf(
  item: EvidenceItem,
  evidence: readonly EvidenceItem[]
) {
  if (item.kind === "their_file") return item.source !== theirWordsSource;
  // The document the job's own worker made, read back by our code (RSA7): its words are the
  // worker's, from what the job read, and each page it read is asked on its own. Asked of it, the
  // question read the worker's own summary of a company's page as that page vouching for itself.
  if (workersOwnWords(item)) return false;
  // What our code made on the job's machine is theirs only where nothing else came into the job
  // (JDG7): a code job can bring a page's file in (`bring_page_file`) or their mail
  // (`bring_connector_data`), and a run then prints a third party's words.
  return !(madeFromTheirFiles(item) && ofTheirOwnAlone(evidence));
}

/**
 * The sources a job can act through, any one of which makes it a job that did something in the
 * world: a press in the browser, a cart or a payment handed over, a file put on a site (RSA6).
 */
const actingSources: ReadonlySet<string> = new Set([
  "browser_act",
  "hand_cart_over",
  "hand_upi_to_app",
  "upload_file",
]);

/**
 * Whether the job did something in the world, or holds a rail's word on one (RSA6, RSA73): a
 * receipt, a booking's stage, a press in the browser, a cart or a payment handed over, a file put
 * on a site. Such a job ran an errand, whatever its request's words read as.
 */
export function actedInTheWorld(evidence: readonly EvidenceItem[]) {
  return evidence.some(
    (item) =>
      item.kind === "receipt" ||
      item.kind === "stage" ||
      actingSources.has(item.source)
  );
}

/**
 * Whether what backs a claim is what the job read on the web and nothing else, in a job that did
 * nothing in the world (RSA6): pages our plain reader fetched, searches and the person's own words,
 * with at least one page or search; and nothing in the whole job is a receipt, a booking's stage or
 * a press, so no errand of ours exists for the claim to be about. A browser's page is never in it:
 * an errand's own page is read there. Nor is the document the job's own worker made (RSA60): its
 * words are the worker's, never the web's backing.
 */
export function restsOnTheWeb(
  backing: readonly EvidenceItem[],
  evidence: readonly EvidenceItem[]
) {
  return (
    backing.some((item) => item.kind === "page" || item.kind === "search") &&
    backing.every(
      (item) =>
        (item.kind === "page" && item.source === "web_fetch") ||
        item.kind === "search" ||
        (item.kind === "their_file" && item.source === theirWordsSource)
    ) &&
    !actedInTheWorld(evidence)
  );
}

/**
 * The file readbacks our code writes from their own files: the file handed back, a kept copy
 * checked, and a file of theirs brought in as they sent it, told by the sha256 of the original that
 * only that record carries (`originalHashesOf`). A file downloaded from a site (`download_file`), a
 * document we made, or a version of a file made for them (which may be a download) is not (JDG7).
 */
const ownReadbackSources: ReadonlySet<string> = new Set([
  "hand_back_file",
  "check_kept",
]);

/**
 * What our code made of their files on the job's machine: a run's printout or a figure's recompute,
 * and a file of theirs handed back or brought in. A file of theirs read as steering takes these
 * down with it from a claim's backing, since a planted line in it can reach them unread (JDG1).
 */
export function madeFromTheirFiles(item: EvidenceItem) {
  if (item.kind === "execution") return true;
  return (
    item.kind === "file_readback" &&
    (ownReadbackSources.has(item.source) || originalHashesOf([item]).size > 0)
  );
}

/**
 * A job whose evidence is their own words and files and what our code made of them, and nothing
 * else but the note that its code ran: no page, search, mail, download or other tool's result, so
 * nothing a third party wrote can reach a run's printout (JDG7).
 */
function ofTheirOwnAlone(evidence: readonly EvidenceItem[]) {
  return evidence.every(
    (item) =>
      item.kind === "their_file" ||
      madeFromTheirFiles(item) ||
      (item.kind === "tool_result" && item.source === "run_code")
  );
}

/**
 * Whether what backs a claim is their own files and our code's records of the job's own work alone,
 * in a job nothing else came into: a claim about their own document (JDG4, JDG7). Nothing backing
 * it is no such claim.
 */
export function restsOnTheirOwn(
  backing: readonly EvidenceItem[],
  evidence: readonly EvidenceItem[]
) {
  return (
    backing.length > 0 &&
    backing.every(
      (item) =>
        item.kind === "their_file" ||
        (madeFromTheirFiles(item) && ofTheirOwnAlone(evidence))
    )
  );
}

/** One claim and what backs it, marked as what it is. */
export function claimInput(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly claim: WorkerClaim;
    readonly evidence: readonly EvidenceItem[];
  }
): readonly LlmMessage[] {
  const backing = backingOf(input.claim, input.evidence);
  const each = Math.floor(
    mostEvidenceChars / Math.max(1, Math.min(backing.length, 6))
  );
  return [
    system(prompts, "system/judge-claim"),
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>`,
        `<claim>\n${asUntrustedData(input.claim.text)}\n</claim>`,
        backing.length === 0
          ? "<no_evidence_recorded />"
          : backing
              .slice(0, 6)
              .map((item) => framed(item, input.claim.text, each))
              .join("\n"),
      ].join("\n")
    ),
  ];
}

/**
 * Whether an option's worker's claims answer each item on its list, read from the claims, the
 * option and the list, and nothing a page said (SXSY2-4). The option and the items are their own
 * words as the plan settled them, marked as what they are.
 */
export function coversItemInput(
  prompts: RegistryView,
  input: {
    readonly option: string;
    readonly cover: string;
    readonly claims: readonly WorkerClaim[];
  }
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-covers-item"),
    user(
      [
        `<option>\n${asUntrustedData(input.option)}\n</option>`,
        `<cover>\n${asUntrustedData(input.cover)}\n</cover>`,
        `<claims>\n${input.claims.map((claim) => asUntrustedData(claim.text)).join("\n")}\n</claims>`,
      ].join("\n")
    ),
  ];
}

/**
 * The pick across a planned comparison's options (SXSY2-8), asked as the judge asks a question:
 * what they asked, the things they asked about, and each option with the facts that stood for it,
 * every one of them marked as data and numbered once across the options (DDD5). Nothing a page
 * said but what a stood fact says reaches it.
 */
export function pickInput(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly cover: string;
    readonly options: readonly {
      readonly name: string;
      readonly facts: readonly string[];
    }[];
  }
): readonly LlmMessage[] {
  // Every fact numbered once across the options, so a condition a pick turns on is named by its
  // number (decision DDD5): "[3]" is the third fact of all, whichever option it is under.
  let number = 0;
  const options = input.options
    .map(({ name, facts }, at) =>
      [
        `${String(at + 1)}. ${asUntrustedData(name)}`,
        ...facts.map((fact) => {
          number += 1;
          return `- [${String(number)}] ${asUntrustedData(fact)}`;
        }),
      ].join("\n")
    )
    .join("\n");
  return [
    system(prompts, "system/research-pick"),
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>`,
        `<cover>\n${asUntrustedData(input.cover)}\n</cover>`,
        `<options>\n${options}\n</options>`,
      ].join("\n")
    ),
  ];
}

/** Whether what came back is what they asked for, read from the claims and nothing else. */
export function coverageInput(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly claims: readonly WorkerClaim[];
  }
): readonly LlmMessage[] {
  return [
    system(prompts, "system/judge-coverage"),
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>`,
        `<claims>\n${input.claims.map((claim) => asUntrustedData(claim.text)).join("\n")}\n</claims>`,
      ].join("\n")
    ),
  ];
}

/**
 * Whether they asked for one option (decision SXS2-P2-12): their own words alone, as a research
 * job keeps them, under the question's own tags.
 */
export function oneOptionInput(input: {
  readonly request: string;
}): readonly LlmMessage[] {
  return [
    user(
      `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`
    ),
  ];
}

/**
 * Whether each part a worker marked as advice asks what to do, ask or plan (decision
 * SXS2-P2-14): their own words, and each part's words as the screen handed them on, notice first
 * where it held some, numbered from 1 in the order asked.
 */
export function adviceInput(input: {
  readonly request: string;
  readonly parts: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<parts>\n${input.parts.map((part, at) => `${String(at + 1)}. ${modelWords(part)}`).join("\n")}\n</parts>`,
      ].join("\n")
    ),
  ];
}

/**
 * Whether each piece a worker wrote is something they asked to have written for them (decision
 * RSA107): their own words, and each piece's form and words as the screen handed them on, notice
 * first where it held some, numbered from 1.
 */
export function writtenInput(input: {
  readonly request: string;
  readonly pieces: readonly {
    readonly asked: Screened;
    readonly text: Screened;
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<pieces>\n${input.pieces
          .map(
            ({ asked, text }, at) =>
              `${String(at + 1)}. <form>${oneLine(modelWords(asked))}</form>\n<words>\n${modelWords(text)}\n</words>`
          )
          .join("\n")}\n</pieces>`,
      ].join("\n")
    ),
  ];
}

/**
 * How many things they asked for, and how many the answer gives (decision RSA108): their own
 * words, and the answer's lines as the screen handed them on.
 */
export function countInput(input: {
  readonly request: string;
  readonly answer: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<answer>\n${input.answer.map(modelWords).join("\n")}\n</answer>`,
      ].join("\n")
    ),
  ];
}

/**
 * What the reading of a worker's gaps is handed (`gapsOfTheirAskRead` in `lead-asks.ts`, decision
 * OWN51): their own words, and each gap's words as the screen handed them on, numbered from 1.
 */
export function gapsInput(input: {
  readonly request: string;
  readonly gaps: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<gaps>\n${input.gaps.map((gap, at) => `${String(at + 1)}. ${modelWords(gap)}`).join("\n")}\n</gaps>`,
      ].join("\n")
    ),
  ];
}

/**
 * What the reading of a worker's tags on its own claims is handed (`claimsTagged` in
 * `lead-asks.ts`, decision DDD4): each claim that opens as a tag might, as the screen handed it on,
 * numbered from 1.
 */
export function claimTagsInput(input: {
  readonly claims: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      `<claims>\n${input.claims.map((claim, at) => `${String(at + 1)}. ${modelWords(claim)}`).join("\n")}\n</claims>`
    ),
  ];
}

/**
 * What the reading of a suggestion the hold cut is handed (`suggestionsReadingWhole` in
 * `lead-asks.ts`, decision OWN46): each part as asked and what is left of its answer, as the
 * screen handed them on, numbered from 1.
 */
export function cutAnswersInput(input: {
  readonly answers: readonly {
    readonly asked: Screened;
    readonly answer: Screened;
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      `<answers>\n${input.answers
        .map(
          ({ asked, answer }, at) =>
            `${String(at + 1)}. <part>${modelWords(asked)}</part> <answer>${modelWords(answer)}</answer>`
        )
        .join("\n")}\n</answers>`
    ),
  ];
}

/**
 * Screened words on one line, so no line break in a worker's fact can begin a numbered item of its
 * own in a list the decision layer reads (sb-fix-1).
 */
const oneLine = (words: string) =>
  words.replaceAll(/\s*[\r\n\u2028\u2029]+\s*/gu, " ");

/**
 * What the reading of a choice said shortened is handed (`choicesGiven` in `lead-asks.ts`, decision
 * OWN95): their own words, and each choice as code read it beside the worker's whole answer, as the
 * screen handed them on, numbered from 1.
 */
export function choicesInput(input: {
  readonly request: string;
  readonly answers: readonly {
    readonly choice: Screened;
    readonly answer: Screened;
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<answers>\n${input.answers
          .map(
            ({ choice, answer }, at) =>
              `${String(at + 1)}. <choice>${oneLine(modelWords(choice))}</choice> <answer>${oneLine(modelWords(answer))}</answer>`
          )
          .join("\n")}\n</answers>`,
      ].join("\n")
    ),
  ];
}

/**
 * What the reading of the facts lent an option is handed (`factsAboutOptions` in `lead-asks.ts`,
 * decisions OWN74, sb-fix-2): their own words, and each pair of an option and a fact under it, as
 * the screen handed them on, numbered from 1; where the worker wrote the option otherwise than it
 * is said ("Sydney, Nova Scotia" said "Sydney"), its words as written beside it, so a namesake its
 * qualifier would settle is read as one.
 */
export function aboutInput(input: {
  readonly request: string;
  readonly pairs: readonly {
    readonly option: Screened;
    readonly written?: Screened | undefined;
    readonly fact: Screened;
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${asUntrustedData(input.request.slice(0, 3000))}\n</person_asked>`,
        `<pairs>\n${input.pairs
          .map(
            ({ option, written, fact }, at) =>
              `${String(at + 1)}. <option>${oneLine(modelWords(option))}</option>${
                written === undefined ||
                modelWords(written) === modelWords(option)
                  ? ""
                  : ` <worker_wrote>${oneLine(modelWords(written))}</worker_wrote>`
              } <fact>${oneLine(modelWords(fact))}</fact>`
          )
          .join("\n")}\n</pairs>`,
      ].join("\n")
    ),
  ];
}

/**
 * What the reading of a table's rows is handed (`rowsAboutOptions` in `lead-asks.ts`, sb-fix-3):
 * their own words of the job, as the screen handed them on, so the option is the product they
 * asked about and never only a name (RRQ1: with the name alone another maker's like-named product
 * read as the option, and a fact naming two of its editions as another option's); then each row's
 * option, its cells and the facts it rests on, as the screen handed them on, numbered from 1. Their
 * words only say what the option is: a row's cells are its facts', never theirs.
 */
export function rowsInput(input: {
  readonly request: Screened | undefined;
  readonly rows: readonly {
    readonly option: Screened;
    readonly cells: readonly Screened[];
    readonly facts: readonly Screened[];
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      `<person_asked>\n${input.request === undefined ? "" : modelWords(input.request)}\n</person_asked>\n<rows>\n${input.rows
        .map(
          ({ option, cells, facts }, at) =>
            `${String(at + 1)}. <option>${oneLine(modelWords(option))}</option> <cells>${cells
              .map((cell) => `<cell>${oneLine(modelWords(cell))}</cell>`)
              .join(" ")}</cells>\n${facts
              .map((fact) => `   <fact>${oneLine(modelWords(fact))}</fact>`)
              .join("\n")}`
        )
        .join("\n")}\n</rows>`
    ),
  ];
}

/**
 * What the reading of an option's cells is handed (`cellsStateItems` in `lead-asks.ts`, PBU4):
 * each pair's option, the item of the plan it stands under and the one cell shown for it, as the
 * screen handed them on, numbered from 1. Only the cell a person would read, never the facts
 * behind it: the question is whether that cell answers that item.
 */
export function itemsInput(input: {
  readonly pairs: readonly {
    readonly option: Screened;
    readonly item: Screened;
    readonly cell: Screened;
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      `<pairs>\n${input.pairs
        .map(
          ({ option, item, cell }, at) =>
            `${String(at + 1)}. <option>${oneLine(modelWords(option))}</option> <item>${oneLine(modelWords(item))}</item> <cell>${oneLine(modelWords(cell))}</cell>`
        )
        .join("\n")}\n</pairs>`
    ),
  ];
}

/**
 * What the reading of lines of ours is handed (`linesRestOnFacts` in `lead-asks.ts`, sc-fix): the
 * facts and their own words the lines were held to, once, and each line, as the screen handed them
 * on, numbered from 1.
 */
export function linesInput(input: {
  readonly facts: readonly Screened[];
  readonly lines: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      `<facts>\n${input.facts
        .map((fact) => `<fact>${oneLine(modelWords(fact))}</fact>`)
        .join("\n")}\n</facts>\n<lines>\n${input.lines
        .map(
          (line, at) =>
            `${String(at + 1)}. <line>${oneLine(modelWords(line))}</line>`
        )
        .join("\n")}\n</lines>`
    ),
  ];
}

/**
 * What the written-line question is handed (`writtenLinesInvent` in `lead-asks.ts`, decision
 * RSA125): the person's own request under its own tag, as the screen handed it on (notice first
 * where it held some; cut as a fact is), empty where there is none, then what was read and the
 * lines, as `linesInput` shows them, numbered from 1.
 */
export function writtenLinesInput(input: {
  readonly request: Screened | undefined;
  readonly facts: readonly Screened[];
  readonly lines: readonly Screened[];
}): readonly LlmMessage[] {
  return [
    user(
      [
        `<person_asked>\n${input.request === undefined ? "" : modelWords(input.request)}\n</person_asked>`,
        `<facts>\n${input.facts
          .map((fact) => `<fact>${oneLine(modelWords(fact))}</fact>`)
          .join("\n")}\n</facts>`,
        `<lines>\n${input.lines
          .map(
            (line, at) =>
              `${String(at + 1)}. <line>${oneLine(modelWords(line))}</line>`
          )
          .join("\n")}\n</lines>`,
      ].join("\n")
    ),
  ];
}

/**
 * What the reading of an option's reason is handed (`reasonsRestOnFacts` in `lead-asks.ts`,
 * sb-fix-3): each reason with its option and only the facts lent that option, as the screen handed
 * them on, numbered from 1. Their request is not handed on: an option's figures are its facts'.
 */
export function reasonsInput(input: {
  readonly reasons: readonly {
    readonly option: Screened;
    readonly reason: Screened;
    readonly facts: readonly Screened[];
  }[];
}): readonly LlmMessage[] {
  return [
    user(
      `<reasons>\n${input.reasons
        .map(
          ({ option, reason, facts }, at) =>
            `${String(at + 1)}. <option>${oneLine(modelWords(option))}</option> <reason>${oneLine(modelWords(reason))}</reason>\n${facts
              .map((fact) => `   <fact>${oneLine(modelWords(fact))}</fact>`)
              .join("\n")}`
        )
        .join("\n")}\n</reasons>`
    ),
  ];
}
