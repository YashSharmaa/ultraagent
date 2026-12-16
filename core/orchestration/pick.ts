/**
 * A research answer's lead: the worker's pick, the answer to each part of what they asked, and the
 * options side by side, each settled by code against what the judge let stand (decisions RPK1 to
 * RPK6). A pick is a judgment, so the judge is never asked about it: what is checked are the facts it
 * rests on, each a claim the judge supported that cites a source that was read. Its option is one
 * those claims name, and why it was picked, or a part's answer, is said in those claims' own words
 * with only the figures their read sources state as whole tokens (CZ1, CZ2). A fact under it
 * that does not stand is named beside it, never hidden, and never swapped for another option. The
 * chat's lead and the page's summary are both made from what this settles, so they say the same.
 * Pure.
 */
import { hostOfAddress, siteOf } from "../browser/domains";
import { sameBasis } from "../browser/price-basis";
import { actionClaimedIn } from "../judge/deterministic";
import { linkMarkup, linkRuns, withLinkLabels } from "../ports/document";
import {
  asksForAChoice,
  figuresStatedIn,
  leadTextsOf,
  statesByForm,
  statesOnlyWhatStood,
} from "./fan-in";
import type { EvidenceItem, WorkerClaim, WorkerReport } from "./report";
import type { ListedPrice } from "./priced";
import type { rankingNextKinds } from "./report";
import { holdsOpenSlot, withoutOpenSlots } from "./slots";

/**
 * Whether their words plainly ask for one pick (decisions SXS2-P2-4, SXR2I-1): a recommendation or
 * a pick, or a question of which one or of the best or cheapest (`asksForAChoice`, step F's wide
 * reading, SXSF-1), or any question of "which" ("Which phone should I buy?"). Only a pre-filter,
 * read one way (SXS2-P2-12): a yes keeps "I haven't named a pick" where none settles with no call,
 * and a no says nothing, since "Wise or Payoneer?" asks for one too; the line goes unsaid only where
 * the decision layer reads clearly that they asked for none.
 */
export function pickAsked(request: string) {
  return asksForAChoice(request) || /\bwhich\b[^.!?\n]*\?/iu.test(request);
}

/**
 * Whether "I haven't named a pick" goes unsaid where no pick settled (decisions SXS2-P2-12, RSA109):
 * where the decision layer reads clearly that they asked for no one option (`oneOptionAsked`), or
 * clearly that they did not ask us to choose or recommend one among options (`chooseAsked`): an ask
 * to do something, make a file or list things, though one option was found or used along the way.
 * Never where their words plainly ask for a pick (`pickAsked`, which only ever keeps the line), and
 * never on an unread reading, which keeps it as before.
 */
export function pickLineHeld(input: {
  readonly request: string;
  /** The decision layer's reading of whether they asked for one option. */
  readonly oneAsked: "asked" | "not_asked" | undefined;
  /** The decision layer's reading of whether they asked us to choose or recommend. */
  readonly chooseAsk: "asked" | "not_asked" | undefined;
}) {
  return (
    !pickAsked(input.request) &&
    (input.oneAsked === "not_asked" || input.chooseAsk === "not_asked")
  );
}

interface SettledPick {
  readonly choice: string;
  /** Left out where its words carry a figure or a link the facts under it do not. */
  readonly reason?: string | undefined;
  /** The facts under it that stood, each on a source that was read. */
  readonly facts: readonly string[];
  /**
   * The facts under it that nothing read could confirm, and nothing found wrong: said beside the
   * pick with one short marker, never left out (ANA1). A fact found wrong is not among them.
   */
  readonly doubts: readonly string[];
  /**
   * The stood fact the pick holds only under (decision DDD5), in its own words, said beside it:
   * "My pick: Product Hunt ... It turns on this: Show HN wants a product people can try now."
   */
  readonly condition?: string | undefined;
  /**
   * The other options nothing could be read of, where they asked for a pick and it was made on what
   * was read of this one alone (`pickOnWhatWasRead`, decision STY17): said after it, plainly.
   */
  readonly unread?: readonly string[] | undefined;
}

interface SettledPart {
  readonly asked: string;
  /** Undefined where nothing under it stood or could be said: the part is named as not found. */
  readonly answer?: string | undefined;
  /** Its answer rests only on facts nothing read could confirm: said with its marker (ANA1). */
  readonly doubted?: boolean | undefined;
  /** Its answer is the worker's own suggestion, said as one (decision SXS2-P2-6). */
  readonly advice?: boolean | undefined;
  /** A suggestion's fuller answer, whole sentences that held, for the answer's document (OWN46). */
  readonly detail?: string | undefined;
}

/**
 * A piece of work of ours they asked to have written, as code settled it (decision RSA107): the form
 * they asked for, as its heading, and each of its lines that held, in its own order. It stands with
 * one line at least. `cut` counts its lines left out for stating what nothing read gives, which the
 * chat says once (RSA112); `unchecked` its lines that went with no reading of the decision layer
 * behind them, which the chat says once too, in the unverified manner (RSA119).
 */
interface SettledWritten {
  readonly asked: string;
  readonly lines: readonly string[];
  readonly cut?: number | undefined;
  readonly unchecked?: number | undefined;
}

/**
 * A plan of ours as code settled it (OWN46): the recommendation and the steps that held, each a
 * whole sentence or a whole step. It stands with a recommendation or one step at least.
 */
interface SettledPlan {
  readonly recommendation?: string | undefined;
  readonly steps?: readonly string[] | undefined;
}

export interface SettledTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  /** The row of the pick, where one row is it. */
  readonly pickRow?: number | undefined;
  /** What it compares, where a lead has several tables: the item they asked about (SXSY2-7). */
  readonly caption?: string | undefined;
  /**
   * The rows none of whose cells says something, by place, as the table was built (`tablesOf`,
   * PBU9): an empty cell or one in the not-found wording. A lead or a summary leaves them out
   * (`saidRows`); the table itself still says each of their cells as not found.
   */
  readonly saysNothing?: readonly number[] | undefined;
}

/** What a worker's lead came to: kept on its judged result for the message and the page alike. */
export interface SettledLead {
  /**
   * A pick given and settled; `unsettled` where no fact under it that stood or was unconfirmed
   * names it (ANA1): every fact under it found wrong, or none naming the option.
   */
  readonly pick?: SettledPick | "unsettled" | undefined;
  /**
   * A comparison across options none of what was read could call (DDD6): its unsettled pick is said
   * as that plain call, not as nothing backing one.
   */
  readonly noCall?: true | undefined;
  /**
   * The things it compared were ours, since they named none (DDD1): said once with the lead in
   * every form (CNX6), as the plan's scope message says it where one went.
   */
  readonly derived?: true | undefined;
  /**
   * The lead of a comparison planned across options (SXSY2-7, DDD2): said whole in the chat, the
   * decision first and every option's findings after it, never one option's alone.
   */
  readonly compared?: true | undefined;
  /**
   * The worker gave a pick that nothing backs and they asked for none, as the decision layer read
   * clearly, so neither it nor "I haven't named a pick" is said, and the words after the lead name
   * no pick either (RPK5, decision SXS2-P2-12): with no line ahead of them, a composer was told to
   * open with one pick where they asked for the best.
   */
  readonly pickHeld?: true | undefined;
  /**
   * They asked for one pick, as the decision layer read it (`oneOptionAsked`, decision STY17), and
   * none could be named: the line that none is says the next thing we can do after it.
   */
  readonly pickDemanded?: true | undefined;
  readonly parts?: readonly SettledPart[] | undefined;
  readonly table?: SettledTable | undefined;
  /**
   * The tables after `table`, one for each other thing they asked about of every option, where a
   * comparison was planned as a grid (decision SXSY2-7).
   */
  readonly moreTables?: readonly SettledTable[] | undefined;
  /**
   * The facts nothing read could confirm that rows of the table rest on, each as its first sentence
   * (ANA1): a table resting on one is marked once after it, unless the lead's own lines already say
   * every one of them with the marker (JC1).
   */
  readonly tableDoubts?: readonly string[] | undefined;
  /** The worker's own order, settled by code (OWN4): said as ours, in place of a pick. */
  readonly ranking?: SettledRanking | undefined;
  /** A plan of ours, settled by code (OWN46): said as ours once, ahead of each part's answer. */
  readonly plan?: SettledPlan | undefined;
  /**
   * What they asked us to write, settled by code (RSA107): said first, each piece under the form
   * they asked for, ahead of what backs it.
   */
  readonly written?: readonly SettledWritten[] | undefined;
  /**
   * How many pieces delivered as written work came to no line at all once each was held (RSA117):
   * the chat says once that the draft was held back for want of backing, never drops it unsaid.
   */
  readonly writtenDropped?: number | undefined;
  /**
   * How many pieces delivered as written work were held whole because a line of theirs holding a
   * word code reads as a name nothing gives had no reading of the decision layer (RSA123): nothing
   * checked it, so the chat says once that the draft was written and could not be checked, never
   * that it was not backed.
   */
  readonly writtenUnread?: number | undefined;
  /**
   * Each option of a priced ask that nothing priced for its dates, and each price our code kept off
   * a listing that no finding says, as our code wrote them (STY3): said right after the pick in
   * every form, never as a gap that one other gap may crowd out.
   */
  readonly prices?: readonly string[] | undefined;
  /**
   * The options the answer weighs, two or more, as code settled them (`optionsWeighed`, STY4): what
   * a made page cards, each its own, never the pages a search stood on.
   */
  readonly options?: readonly string[] | undefined;
}

/** One item of a ranking as it is said (OWN4): an option or a row of their records. */
interface SettledRankingItem {
  /** The option, as the facts under it or their words name it. */
  readonly option?: string | undefined;
  /** A row's line, as our code wrote it for their records. */
  readonly line?: string | undefined;
  /** The row's id, for its count alone. */
  readonly row?: string | undefined;
  /** The worker's reason, cut to what the facts, rows and their words state. */
  readonly reason?: string | undefined;
  /** It rests only on facts nothing read could confirm: said with its marker (ANA1). */
  readonly doubted?: true | undefined;
  /** The facts it rests on, as said: an answer says them once, in its item (OWN5). */
  readonly facts?: readonly string[] | undefined;
}

/** A worker's ranking as code settled it (OWN4). It stands with one item or more. */
export interface SettledRanking {
  readonly basis?: string | undefined;
  readonly items: readonly SettledRankingItem[];
  readonly skip?:
    | {
        readonly option: string;
        readonly reason: string;
        /** Its reason rests on facts nothing read could confirm: said with its marker (ANA1). */
        readonly doubted?: true | undefined;
        readonly facts?: readonly string[] | undefined;
      }
    | undefined;
  readonly caveat?: string | undefined;
  readonly next?:
    | {
        readonly kind: (typeof rankingNextKinds)[number];
        readonly detail: string;
      }
    | undefined;
}

/**
 * Runs of letters, marks and digits, lower case, every one kept: "Plan A" is never "Plan B", and
 * "iPhone 16" keeps its 16 (CY1).
 */
function tokensOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((token) => token !== "");
}

/**
 * A name's words with every mark joined to a word kept (sb-fix-2, the fourth check's high on
 * names): "C++", "C#", "Plan B+" and "Galaxy S24+" are never "C", "Plan B" or "Galaxy S24". A
 * mark after a word's letters or digits, with no letter or digit after it, stays with that word.
 */
function markedTokensOf(text: string) {
  return [
    ...text
      .normalize("NFKC")
      .toLowerCase()
      .matchAll(/[\p{L}\p{M}\p{N}]+(?:[+#\u266F]+(?![\p{L}\p{M}\p{N}]))?/gu),
  ].map(([token]) => token);
}

/**
 * Whether a text names a name: its marked words a run of whole words of the text, in order
 * (SLK37). "Ola" is never held by "solar", "Ion" never by "Notion", "C" never by "C++".
 */
export function nameHeldBy(text: string, name: string) {
  const run = markedTokensOf(name);
  if (run.length === 0) return false;
  const words = markedTokensOf(text);
  return words.some((_, at) =>
    run.every((token, offset) => words[at + offset] === token)
  );
}

/**
 * An option's one identity, what every reading of it is keyed by (sb-fix-2): its words as written,
 * NFKC, case folded and spaces collapsed, every mark kept, so "C++" and "C" are two options and
 * one answer of the decision layer is never reused for the other.
 */
function identityOf(name: string) {
  return name.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

/** Which side of a lead a fact is asked for: choosing an option, or setting it aside (the skip). */
export type LeadSide = "choose" | "set_aside";

/** A text's words in order, each with its own case and whether only spaces part it from the next. */
function wordsWithJoins(text: string) {
  const plain = text.normalize("NFKC");
  const found = [...plain.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  return found.map((match, at) => {
    const next = found[at + 1];
    const end = match.index + match[0].length;
    return {
      word: match[0].toLowerCase(),
      raw: match[0],
      spaced:
        next !== undefined && /^[^\S\n]+$/u.test(plain.slice(end, next.index)),
    };
  });
}

/** Where a run of words begins in these words, each place it does. */
function runsAt(words: readonly string[], run: readonly string[]) {
  const places: number[] = [];
  for (let at = 0; at + run.length <= words.length; at += 1) {
    if (run.every((word, offset) => words[at + offset] === word)) {
      places.push(at);
    }
  }
  return places;
}

/**
 * Words that set a name against something else when they come just before it ("Unlike Sydney,
 * Melbourne rents fell", "cheaper than Plan B", "rather than Melbourne", "compared with Perth"), or
 * "aside" just after it. Only ever a refusal (OWN95): a name written only so is not what a fact is
 * about, and a name after none of these is still checked whole, so no word here grants anything.
 */
const setAgainstBefore: ReadonlySet<string> = new Set([
  "unlike",
  "than",
  "versus",
  "vs",
  "not",
  "except",
  "excluding",
  "besides",
  "without",
  "instead",
  "nor",
  "against",
  "beyond",
  "unless",
]);

/** Two words that do the same ("compared with", "apart from"), as `setAgainstBefore`. */
const setAgainstBeforeTwo: ReadonlySet<string> = new Set([
  "compared to",
  "compared with",
  "other than",
  "apart from",
  "aside from",
  "instead of",
  "opposed to",
  "contrast to",
  "contrast with",
  "relative to",
]);

/** Whether the run of words at `at`, `length` long, stands where something is set against it. */
function setAgainstAt(words: readonly string[], at: number, length: number) {
  const before = words[at - 1];
  const twoBefore = words[at - 2];
  return (
    (before !== undefined && setAgainstBefore.has(before)) ||
    (before !== undefined &&
      twoBefore !== undefined &&
      setAgainstBeforeTwo.has(`${twoBefore} ${before}`)) ||
    words[at + length] === "aside"
  );
}

/** A word that can stand apart from the rest of a name: three letters or more, not a number. */
function wordOfItsOwn(word: string) {
  return word.length >= 3 && /\p{L}/u.test(word) && !/^\p{N}+$/u.test(word);
}

/** A text's words in order, each with its own case and the text just before and after it. */
function wordsBounded(text: string) {
  const plain = text.normalize("NFKC");
  const found = [...plain.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  return found.map((match, at) => {
    const previous = found[at - 1];
    const next = found[at + 1];
    const end = match.index + match[0].length;
    return {
      word: match[0].toLowerCase(),
      raw: match[0],
      before: plain.slice(
        previous === undefined ? 0 : previous.index + previous[0].length,
        match.index
      ),
      after: plain.slice(end, next === undefined ? plain.length : next.index),
      opens: /(?:^|[.!?:;]\s+|\n)$/u.test(plain.slice(0, match.index)),
    };
  });
}

/** A word in a script without case (Devanagari, Han, Arabic ...): code cannot tell a name in it. */
const caseless = (raw: string) =>
  /\p{L}/u.test(raw) && !/[\p{Lu}\p{Ll}]/u.test(raw);

/** The marks that join a word to a name as one longer name: "Non-Sydney", "C++", "Series A-2". */
const glue = /[-+#/&@_~*=|\\]/u;

/**
 * Small words that may open a sentence before a name without carrying it on ("In Sydney, ...",
 * "The Galaxy S24 ..."), as `articles` and `functionWords` are and these few short ones.
 */
const openers: ReadonlySet<string> = new Set([
  "in",
  "at",
  "on",
  "of",
  "to",
  "by",
  "as",
  "if",
  "so",
  "or",
  "is",
  "it",
  "we",
  "for",
  "both",
  "only",
]);

/**
 * Whether the run of words at `at`, `length` long, stands as a name of its own (sb-fix-1, the third
 * check's F11 and F12): nothing but whitespace or a sentence's punctuation joins it to the word
 * before or after ("Non-Sydney", "Pre-Series A", "C++", "C#", "Plan B+", "Series A-2" and "Plan
 * B's" aside, an "'s" being its own); no word right before it, spaced, carries it on (a capital
 * anywhere in it, at a sentence's opening too: "New York", "Western Sydney"; or a word in a script
 * without case), save a small word opening the sentence ("In Sydney"); and no word right after it,
 * spaced, carries it on (a capital anywhere in it, all capitals included, a number, or a word in a
 * script without case: "Sydney Olympic Park", "Plan B 2", "北京 大兴"). Only ever a refusal.
 */
function standsApart(
  words: ReturnType<typeof wordsBounded>,
  at: number,
  length: number,
  /** The words of the whole name, which carry nothing on: "The M3 MacBook Air" for "MacBook Air (M3)". */
  own: ReadonlySet<string>
) {
  const first = words[at];
  const last = words[at + length - 1];
  if (first === undefined || last === undefined) return false;
  const next = words[at + length];
  if (glue.test(first.before.slice(-1)) || glue.test(last.after.slice(0, 1))) {
    return false;
  }
  // An apostrophe joins only its own "s": "Plan B's" is Plan B's, "O'Neill" another name.
  if (/^['’]$/u.test(last.after) && next?.word !== "s") return false;
  const previous = words[at - 1];
  if (
    previous !== undefined &&
    !own.has(previous.word) &&
    /^[^\S\n]+$/u.test(first.before) &&
    (caseless(previous.raw) ||
      (/\p{Lu}/u.test(previous.raw) &&
        !(
          previous.opens &&
          (articles.has(previous.word) ||
            functionWords.has(previous.word) ||
            openers.has(previous.word))
        )))
  ) {
    return false;
  }
  return !(
    next !== undefined &&
    !own.has(next.word) &&
    /^[^\S\n]+$/u.test(last.after) &&
    (/\p{Lu}/u.test(next.raw) || /^\p{N}/u.test(next.raw) || caseless(next.raw))
  );
}

/** How many words after a one-word run of a name its remaining words may stand in (OWN95). */
const nearAfter = 3;

/**
 * Whether a claim's words give this name as a name (CZ5, CY1). The name's words from its first stand
 * whole and in order, and are not the start of a longer name: a capitalised word right after them
 * carries the name on ("iPhone 16 Pro" is not "iPhone 16", "Thai Lotus Indiranagar" not "Thai Lotus
 * Koramangala"), and so does any other option the job compared whose name holds them at that place
 * ("Ibis Styles Centre"). Words of the name past that run, such as a place after it ("Thai Lotus,
 * Koramangala"), may stand anywhere in the claim after a run of two words or more, and within the
 * few words after a run of one (`nearAfter`, OWN95), each whole, but only words of three letters or
 * more: "Plan A" is never named by "Plan B ... a month". A name no claim gives is never said.
 */
function namedIn(
  name: string,
  texts: readonly string[],
  /** The other options the job named, by their own words. */
  others: readonly string[] = [],
  /**
   * A name written only where something is set against it ("Unlike Sydney, ...", "cheaper than
   * Plan B") is not given there (`setAgainstAt`, OWN95): what a fact names, never what it asks of.
   */
  unframed = false,
  /** Words that may stand beside it and carry nothing on: a qualifier of the whole pick ("M3"). */
  beside: readonly string[] = []
) {
  const run = tokensOf(name);
  const [head] = run;
  if (head === undefined) return false;
  const chosen = run.join(" ");
  const otherNames = others
    .map(tokensOf)
    .filter((other) => other.join(" ") !== chosen);
  return texts.some((text) => {
    const words = wordsBounded(text);
    const plain = words.map(({ word }) => word);
    return plain.some((word, at) => {
      if (word !== head) return false;
      let matched = 1;
      while (matched < run.length && plain[at + matched] === run[matched]) {
        matched += 1;
      }
      const rest = run.slice(matched);
      // Words of the name past the run stand anywhere in the claim only after a run of two words
      // or more, a name's own head, as a place after it does ("Saffron Leaf is at 12 Mill Road,
      // Cambridge"); after a single word, only close after it, as a qualifier does ("Otter's
      // Pro"), never scattered through the claim: "Project timelines slip when engineering
      // managers leave" names no project managers (OWN95).
      const reach =
        matched >= 2
          ? plain
          : plain.slice(at + matched, at + matched + nearAfter);
      if (!rest.every((one) => wordOfItsOwn(one) && reach.includes(one))) {
        return false;
      }
      if (unframed && setAgainstAt(plain, at, matched)) return false;
      if (!standsApart(words, at, matched, new Set([...run, ...beside]))) {
        return false;
      }
      const prefix = run.slice(0, matched);
      return !otherNames.some(
        (other) =>
          other.length > matched &&
          runsAt(other, prefix).some((within) =>
            runsAt(plain, other).includes(at - within)
          )
      );
    });
  });
}

/** A page's address written bare in a fact, as `detailTokens` (`fan-in.ts`) reads one. */
const bareAddress = () => /https?:\/\/[^\s<>"')\]]+/gu;

/** A link with its scheme, or a host written from `www.` on, with whatever path follows it. */
const addressOrHost = () => /(?:https?:\/\/|\bwww\.)[^\s<>"')\]]+/giu;

/** Where `alternativesIn` set a link aside, by its place among the request's links. */
const linkMark = () => /\u{E000}(\d+)\u{E001}/gu;

/**
 * The one name a link carries (OWN221): the first label of its registrable site (`siteOf`), so
 * a link to wikiapp.example/pricing is "wikiapp", and one to paper.co.uk is "paper". Nothing where
 * no host reads from it, or the host is an address of numbers.
 */
function linkNameOf(address: string) {
  const host = hostOfAddress(
    /^https?:\/\//iu.test(address) ? address : `https://${address}`
  );
  if (host === undefined || /^[\d.]+$/u.test(host) || host.includes(":")) {
    return "";
  }
  const [label = ""] = siteOf(host).split(".");
  return label;
}

/**
 * Whether a word of this name stands in a fact's own words, whole and of three letters or more
 * (`wordOfItsOwn`), where no other name carries it: a capitalised word beside it, with only spaces
 * between, that is no word of this name makes it that name's ("Pro" of "Otter Pro", or of "Otter's
 * Pro", is Otter's).
 */
function givesAWordOf(name: string, own: string) {
  const ofName = new Set(tokensOf(name));
  const words = wordsWithJoins(
    own.replaceAll(/(?<=\p{L})['’]s(?![\p{L}\p{M}\p{N}])/gu, "")
  );
  const capital = (at: number) => /^\p{Lu}/u.test(words[at]?.raw ?? "");
  return words.some(({ word }, at) => {
    if (!ofName.has(word) || !wordOfItsOwn(word)) return false;
    if (!capital(at)) return true;
    let from = at;
    while (from > 0 && words[from - 1]?.spaced === true && capital(from - 1)) {
      from -= 1;
    }
    let to = at;
    while (words[to]?.spaced === true && capital(to + 1)) to += 1;
    return words.slice(from, to + 1).every((one) => ofName.has(one.word));
  });
}

/**
 * Whether a fact names this option (CZ5, CY1), in the words a person reads of it: each link as its
 * label, and never a page's address, which no page's own text states and which names whatever a
 * page compares (".../fireflies-vs-otter"). A link's label is the name of the page it cites, and
 * that can be one maker's page about another option ("[Fireflies blog: Otter alternatives](...):
 * Otter Pro costs $16.99 a month."), so a label never names an option alone: the fact's own words,
 * outside its links, give the name, or a word of it no other name there carries, as the plan in
 * "[Fireflies billing guide](...): Pro $18 monthly" (the acceptance run's 06). Step F's cold check:
 * once the y2 fold-in held a fact's clauses with its links read as labels, a pick named only by a
 * link went with a reason about the other option.
 */
function factNames(
  name: string,
  fact: string,
  others: readonly string[],
  beside: readonly string[] = []
) {
  const own = fact.replaceAll(linkMarkup(), " ").replaceAll(bareAddress(), " ");
  // A name the fact writes only where it sets something against it names it not: "Unlike Sydney,
  // Melbourne rents fell 4%" is about Melbourne (OWN95).
  if (namedIn(name, [own], others, true, beside)) return true;
  const read = withLinkLabels(fact).replaceAll(bareAddress(), " ");
  return namedIn(name, [read], others, true, beside) && givesAWordOf(name, own);
}

/**
 * Whether code reads a fact as naming an option whole (`factNames`, with the job's compared options
 * as the longer names it must not be part of). In the product this is never a grant (sb-fix-2): it
 * only decides how a pick the decision layer lent facts to is said. Tests' careful-reader stand-in
 * answers the decision layer's question by it where a fact is plainly about its option.
 */
export function namesWholeByCode(
  option: string,
  fact: string,
  report: WorkerReport
) {
  return factNames(option, fact, optionNames(report));
}

/** The names of the options the job compared, for telling one name from a longer one. */
function optionNames(report: WorkerReport) {
  return (report.compared?.rows ?? []).flatMap(({ cells }) =>
    cells[0] === undefined ? [] : [cells[0]]
  );
}

/** The first sentence of a claim, for a doubt said in one line. */
function firstSentence(text: string) {
  const [first] = text.split(/(?<=[.!?])\s+/u);
  return (first ?? text).trim();
}

/**
 * What of a fact nothing read could confirm the lead leaves unsaid, in the fact's own words: the
 * lead says such a fact by its first sentence alone, beside the pick or in a part (`firstSentence`,
 * ANA1), so what follows that sentence is past the lead, and all of it where the lead does not say
 * that sentence. Empty where the lead says it whole. A second sentence's "Delivery adds A$9 a
 * week" was handed on bare after the lead (the step x1 cold check, SXS1-10).
 *
 * Its links are read as their labels on both sides (decision JDG17): the lead says a link nobody
 * read as its label alone (`withUnreadLinksAsLabels`, SXS2-P2-1), so "[Form VAT3](…/vat3.pdf) is
 * filed every two months, …", said in its part as "Form VAT3 is filed every two months, …", was
 * read as unsaid and said a second time after the lead, its address with it, and behind "Want the
 * rest?" where it did not fit.
 */
export function unsaidByLead(text: string, leadText: string) {
  const [first = "", ...rest] = text.trim().split(/(?<=[.!?])\s+/u);
  return first !== "" &&
    withLinkLabels(leadText).includes(withLinkLabels(first))
    ? rest.join(" ")
    : text;
}

/**
 * A fact with each link whose address none of its sources states said as its label alone
 * (decision SXS2-P2-1): its words were judged, and an address nobody read never goes out, so the
 * fact is not lost for it. A link to the page it was read from stays (`readFromItem`).
 */
function withUnreadLinksAsLabels(fact: string, sources: readonly string[]) {
  return linkRuns(fact)
    .map(({ text, url }) =>
      url === undefined
        ? text
        : statesOnlyWhatStood(url, sources)
          ? `[${text}](${url})`
          : text
    )
    .join("");
}

/**
 * The clauses of one fact, from the first, for as long as each states only figures the sources
 * state: "The fee is $142 per table a year" of "The fee is $142 per table a year, or $568 for four",
 * where nobody's page states $568 (RPK4). Empty where the first does not hold.
 *
 * A link written as markup is read as its label, as the page and a made file show it
 * (`withLinkLabels`), and nothing inside its markup ends a clause: its figures are checked as
 * before, and its address, which no page's own text states, no longer cuts the fact at its first
 * clause (the round-2 diagnosis's y2 fold-in). The acceptance run's research (06) had every fact
 * open with its source's link, so no clause of any held, and its pick went alone, or since
 * SXSY2-8 was not named at all. This is the cut as the fact was written, its links still markup;
 * what is said of it is `heldClausesOf`'s.
 */
function heldWrittenOf(fact: string, sources: readonly string[]) {
  const links = [...fact.matchAll(linkMarkup())].map((found) => ({
    from: found.index,
    to: found.index + found[0].length,
  }));
  const marks = [...fact.matchAll(/(?<=[.;!?])\s+|,\s+/gu)].filter(
    (mark) =>
      !links.some(({ from, to }) => mark.index > from && mark.index < to)
  );
  // Cut the fact itself after the last clause that holds, so its own stops and commas stay (CY8).
  let end = 0;
  let from = 0;
  for (const mark of [...marks, undefined]) {
    const upTo = mark === undefined ? fact.length : mark.index;
    if (!statesOnlyWhatStood(withLinkLabels(fact.slice(from, upTo)), sources)) {
      break;
    }
    end = upTo;
    from = mark === undefined ? fact.length : mark.index + mark[0].length;
  }
  return fact.slice(0, end).replace(/[,;:]$/u, "");
}

/**
 * What is said of a fact's clauses that hold (`heldWrittenOf`): the fact's own words, with each link
 * whose page was read, and each other link as its label alone (decisions SXS2-P2-1, SXR2I-1). The
 * cut is made on the fact as written, so a mark inside a link's label never ends a clause there. A
 * sentence that holds a slot nobody filled is dropped whole (OWN45): "[agency]" is no figure, so
 * the clause hold let "Saw you lead client delivery at [agency]" through to the cofounder.
 */
function heldClausesOf(written: string, sources: readonly string[]) {
  return withUnreadLinksAsLabels(
    withoutOpenSlots(heldWrittenOf(written, sources)),
    sources
  );
}

/**
 * A fact the judge let stand that no clause of holds, said by its first sentence with its marker
 * where every figure in that sentence is one its sources state in another way ("₹50,000" of "Rs.
 * 50,000", `figuresStatedIn`), its unread links as their labels (decision SXS2-P2-2): what the work
 * established is never said as not found. Empty where a figure there is one no source states in any
 * way, which is never said, marked or not (CZ2).
 */
function heldMarkedOf(written: string, sources: readonly string[]) {
  if (heldClausesOf(written, sources) !== "") return "";
  const first = firstSentence(withUnreadLinksAsLabels(written, sources));
  return figuresStatedIn(first, sources) ? first : "";
}

/**
 * What a lead says in answer: the judged facts' own words, each cut to what its sources state, and
 * never the worker's own answer or reason, which nobody judged and which can say the opposite of
 * the fact under it (CZ1). Empty where none holds.
 */
export function heldClauses(
  facts: readonly string[],
  sources: readonly string[]
) {
  return facts
    .map((fact) => heldClausesOf(fact, sources))
    .filter((held) => held !== "")
    .join(" ");
}

/**
 * Settle a worker's pick, parts and comparison against the claims that stood. `stood` holds the
 * text of each claim the judge supported that is still said as found, and `unconfirmed` each claim
 * nothing read could confirm and nothing found wrong, which a pick, a part or a row still rests on,
 * said with its marker (ANA1); a claim in neither was found wrong and is never said. `said` maps a claim's own
 * text to its words as a person reads them, where those differ. A figure in what the lead says is
 * one a source under it states, as that source was read or as our own code worked it out, never
 * one only a claim's words carry: a judge can let a worker's own sum stand (RPK3, RPK4).
 */
export function settleLead(input: {
  readonly report: WorkerReport;
  readonly stood: ReadonlySet<string>;
  readonly unconfirmed?: ReadonlySet<string> | undefined;
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
  /**
   * The places, among the report's parts, of those the decision layer read as asking what to do,
   * ask or plan (`partsAskingWhatToDo`, decision SXS2-P2-14): only such a part the worker marked as
   * advice is answered with its suggestion. Left out, none is.
   */
  readonly advice?: ReadonlySet<number> | undefined;
  /**
   * The decision layer read clearly that they asked for no one option (`oneOptionAsked`, decision
   * SXS2-P2-12): only then is a pick nothing backs held unsaid. Left out, it is said as unsettled.
   */
  readonly noPickAsked?: boolean | undefined;
  /** The job changes nothing, so a reason of its ranking that says something was done is cut. */
  readonly readOnly?: boolean | undefined;
  /**
   * What they keep with us about themselves and their work, as a plan's worker was told it
   * (`keptFactsOf`, decision OWN47): their own words, which a plan of ours and a suggestion may
   * state beside their request, as they may the facts that stood. Never ground for a fact.
   */
  readonly told?: readonly string[] | undefined;
  /**
   * The pairs of an option of theirs and a fact under it the decision layer read clearly as about
   * that option, worded another way (`factsToAskAbout`, `factsAboutOptions`, decision OWN74). Left
   * out, a fact naming an option of theirs in no word of its own is lent it nothing.
   */
  readonly about?: ReadonlySet<string> | undefined;
  /**
   * The decision layer read clearly that they asked for one option (`oneOptionAsked`, STY24), with
   * the price our code kept off a listing for an option (`listedPrices`) and the words a pick on
   * those prices is said in (`tasks.pickCheaper`). Where no pick settled and facts that stood on
   * something read name every option compared, the one a listing showed cheaper for the same dates,
   * guests and basis as every other is the pick, its reason those prices. Left out, none is made.
   */
  readonly pickOwed?:
    | {
        readonly priceOf: (option: string) => ListedPrice | undefined;
        readonly cheaper: string;
      }
    | undefined;
  /** Hears each option's reason the decision layer would be asked about (`reasonsToAsk`). */
  readonly collect?: ((reason: ReasonToAsk) => void) | undefined;
  /** Hears each line of ours the decision layer would be asked about (`linesToAsk`). */
  readonly collectLine?: ((line: LineToAsk) => void) | undefined;
  /**
   * The places, among the report's written pieces, of those delivered as written work
   * (`writtenReading`, decision RSA111): every piece the screen passed, but one the decision layer
   * read clearly as nothing they asked to have written. Left out, none is said.
   */
  readonly asWritten?: ReadonlySet<number> | undefined;
  /**
   * The written lines the decision layer read clearly as stating as fact something no fact states
   * (`writtenLinesInvent`, decision RSA112), keyed by `writtenKey`: each is cut. Left out, none is,
   * and every line code held goes.
   */
  readonly writtenCut?: ReadonlySet<string> | undefined;
  /**
   * The written lines the decision layer gave a reading of, keyed by `writtenKey` (RSA119): where
   * given, a line in neither this nor `writtenCut` had no reading (a failed, refused, late or
   * unasked call, or a screen that could not read it). It goes, counted as unchecked, which the chat
   * says once; but one holding a word code reads as a name nothing gives holds its piece back whole,
   * since neither check passed it, and the chat says the draft could not be checked (RSA123). Left
   * out, every line not cut counts as read.
   */
  readonly writtenAnswered?: ReadonlySet<string> | undefined;
  /**
   * The plain label a piece goes under where the worker's own label for it fails a check of code's
   * (`message/answer.written-label`, RSA118): the piece is never dropped for its label. Left out,
   * such a piece is not said, and is counted as held.
   */
  readonly draftLabel?: string | undefined;
  /** Hears each written line the decision layer would be asked about (`writtenToAsk`). */
  readonly collectWritten?: ((line: LineToAsk) => void) | undefined;
}): SettledLead | undefined {
  const { report, request } = input;
  // A line of ours (a plan's, a suggestion's, a ranking's basis, caveat and next step) is said
  // only on the decision layer's clear yes that what it states of an option or a thing its facts
  // or their words state of that very one (sc-fix): code holds its figures and names first, and
  // never what it ties them to.
  const lineHeld = (line: string, facts: readonly string[]) => {
    if (line === "") return false;
    // Hearing the lines to ask, each is taken as a yes, so every line after it is heard too.
    if (input.collectLine !== undefined) {
      input.collectLine({ line, facts });
      return true;
    }
    return input.about?.has(lineKey(line, facts)) === true;
  };
  // A part as asked holds by form, or, where only the words around a figure differ from its
  // sources' and every value is theirs, on the line question's clear yes (fx-final).
  const askedHolds = (asked: string, sources: readonly string[]) =>
    statesByForm(asked, sources) ||
    (statesOnlyWhatStood(asked, sources) && lineHeld(asked, sources));
  const byId = new Map(input.evidence.map((item) => [item.id, item]));
  const asSaid = input.said ?? ((claim: WorkerClaim) => claim.text);
  const readOf = (claim: WorkerClaim) =>
    claim.evidence.flatMap((id) => {
      const item = byId.get(id);
      return item === undefined ? [] : leadTextsOf(item);
    });
  // A fact stands under a pick when the judge supported it and it cites something that was read.
  const standsRead = (claim: WorkerClaim) =>
    input.stood.has(claim.text) && readOf(claim).length > 0;
  // Said with its marker: nothing read confirmed it and nothing found it wrong, or the judge let it
  // stand on a listing alone and nothing that was read (ANA1). One in neither set was found wrong.
  const doubtedRead = (claim: WorkerClaim) =>
    !standsRead(claim) &&
    (input.unconfirmed?.has(claim.text) === true ||
      input.stood.has(claim.text));
  const claimsAt = (places: readonly number[]) => [
    ...new Set(
      places.flatMap((place) => {
        const claim = report.claims[place];
        return claim === undefined ? [] : [claim];
      })
    ),
  ];
  const ground = (places: readonly number[]) => {
    const under = claimsAt(places);
    const stoodHere = under.filter(standsRead);
    const doubtedHere = under.filter(doubtedRead);
    return {
      facts: stoodHere.map(asSaid).filter((text) => text !== ""),
      sources: [request, ...stoodHere.flatMap(readOf)],
      // What a fact said with its marker states is checked against what it was read from (ANA1).
      doubtedFacts: doubtedHere.map(asSaid).filter((text) => text !== ""),
      doubtedSources: [request, ...doubtedHere.flatMap(readOf)],
      doubts: doubtedHere
        .map((claim) => firstSentence(asSaid(claim)))
        .filter((text) => text !== ""),
      // What the facts under it were read from, their request apart: where these write a pick's
      // qualifier on from its name as one name, the name alone is never said for it (SXS2-P2-11).
      read: [...stoodHere, ...doubtedHere].flatMap(readOf),
    };
  };
  // A ranking that stands is the answer's lead, said as ours, and a pick beside it is its first
  // item: neither the pick nor "I haven't named a pick" goes beside it (OWN4).
  const ranking = settleRanking({
    report,
    ground,
    request,
    readOnly: input.readOnly === true,
    about: input.about,
    collect: input.collect,
    lineHeld,
  });
  // A ranking given that settles to nothing, or options set side by side for a pick they asked for
  // with none named, is said as no pick in every form (STY2), never left out: its own holds (every fact lent on the decision layer's clear yes, one fact never for two
  // sides) already found no option to name, so nothing names one after it. Left empty, the lead
  // named nothing, and a hotel ask got a pick a reply model chose from
  // every claim (XB6), which the page, the card and the file never read.
  const givenPick =
    ranking !== undefined
      ? undefined
      : rankedAnOption(report) && report.pick === undefined
        ? "unsettled"
        : choiceOwed(report, request)
          ? "unsettled"
          : settlePick(report, ground, request, input.about);
  // A pick they asked for, where every option compared was read and none settled (STY24): made by
  // our code on what the listings showed for the same dates, never "nothing I found backs one"
  // beside two options read and priced. Only on the decision layer's clear yes (`pickOwed`).
  const settledPick =
    givenPick === "unsettled" && input.pickOwed !== undefined
      ? (cheaperOfRead(report, standsRead, asSaid, ground, input.pickOwed) ??
        givenPick)
      : givenPick;
  // "I haven't named a pick" goes unsaid only where they asked for no one option, as the decision
  // layer read clearly and their words do not plainly gainsay, as a planned comparison's line is
  // (decisions SXS2-P2-4, SXS2-P2-12, `agent/lib/research/comparison.ts`): a worker's own pick
  // nothing backs is then held, the options and facts still go, and nothing after names a pick.
  // Step F's wide reading of a choice asked (`asksForAChoice`, the y2 fold-in) is part of
  // `pickAsked`, so it too only ever keeps the line (SXR2I-1).
  const held =
    settledPick === "unsettled" &&
    input.noPickAsked === true &&
    !pickAsked(request);
  const pick = held ? undefined : settledPick;
  // Every fact that stood on something read, as said: what a plan of ours, a suggestion's detail
  // and a suggestion resting on their words alone may state beside their own words (OWN46, OWN47).
  const everyStood = report.claims
    .filter(standsRead)
    .map(asSaid)
    .filter((text) => text !== "");
  // Their own words, what they keep with us and what stood: a judgment of ours on their own work
  // is grounded on what they told us, never on web research alone (OWN47).
  const theirs = [request, ...(input.told ?? [])];
  const plan = settlePlan(report, [...theirs, ...everyStood], lineHeld);
  // What they asked us to write, held line by line to their words and what stood (RSA107): a line
  // holding a word code reads as a name nothing gives is asked like every other, and marked so,
  // since whether a capital names anyone is the decision layer's to read, never code's (RSA118).
  const writtenLineHeld = (
    line: string,
    facts: readonly string[],
    named: boolean
  ): WrittenLineFate => {
    if (input.collectWritten !== undefined) {
      input.collectWritten(named ? { line, facts, named } : { line, facts });
      return "go";
    }
    const key = writtenKey(line, facts);
    if (input.writtenCut?.has(key) === true) return "cut";
    if (input.writtenAnswered === undefined || input.writtenAnswered.has(key)) {
      return "go";
    }
    return named ? "unread" : "unchecked";
  };
  const {
    pieces: written,
    dropped: writtenDropped,
    unread: writtenUnread,
  } = settleWritten(
    report,
    input.asWritten ?? new Set(),
    [...theirs, ...everyStood],
    writtenLineHeld,
    input.draftLabel
  );
  // A part the worker labelled as a piece it wrote is said by that piece alone (RSA107): the
  // worker's "Four-line cold email" part went out with two facts about the hotel under it, since a
  // part not read as advice is answered from its facts (CZ1). Two labels of the worker's own are one
  // where they are the same words, or every word of the shorter, of two words or more, is a word of
  // the longer ("Cold email" of "Four-line cold email", never "Email" of "Contact email or phone");
  // their words are not read here.
  const pieceLabels = (report.written ?? []).map(({ asked }) =>
    labelWordsOf(asked)
  );
  const labelsPiece = (asked: string) => {
    const own = labelWordsOf(asked);
    return pieceLabels.some((piece) => {
      const [shorter, longer] =
        piece.length <= own.length ? [piece, own] : [own, piece];
      return (
        shorter.length > 0 &&
        (shorter.length >= 2 || shorter.length === longer.length) &&
        shorter.every((word) => longer.includes(word))
      );
    });
  };
  const parts = report.parts
    ?.filter(({ asked }) => !labelsPiece(asked))
    .map((part): SettledPart => {
      const at = (report.parts ?? []).indexOf(part);
      const grounded = ground(part.rests_on);
      // A part the worker marked as advice is said as its suggestion only where the decision layer
      // read it as asking what to do, ask or plan; any other is answered from its facts (SXS2-P2-14).
      if (part.advice === true && input.advice?.has(at) === true) {
        return settleAdvice(part, grounded, theirs, everyStood, lineHeld);
      }
      // A part with no fact under it standing is answered from the unconfirmed ones, marked (ANA1).
      const doubted = grounded.facts.length === 0;
      const facts = doubted ? grounded.doubtedFacts : grounded.facts;
      const sources = doubted ? grounded.doubtedSources : grounded.sources;
      // A part as asked is the worker's words: held by form (sc-fix), or, where its figures are
      // the same values written with other words around them ("Is the $49 plan enough for 3
      // users?" of their "my team of 3"), on the decision layer's clear yes for it as a line of ours
      // (fx-final, the final verifier's medium), so a part of their own question never vanishes
      // whole for a word.
      if (facts.length === 0 || !askedHolds(part.asked, sources)) {
        return {
          asked: askedHolds(part.asked, [request]) ? part.asked : "",
        };
      }
      // The facts' own words that their sources state, never the worker's answer (CZ1). Facts
      // nothing read confirmed are said in their own words whole, with the marker (ANA1).
      const answer = doubted
        ? facts
            .map((fact) =>
              firstSentence(withUnreadLinksAsLabels(fact, sources))
            )
            .join(" ")
        : heldClauses(facts, sources);
      if (answer !== "") {
        return doubted
          ? { asked: part.asked, answer, doubted }
          : { asked: part.asked, answer };
      }
      // Facts that stood whose figures their sources write another way are said with the marker,
      // never as not found (decision SXS2-P2-2); one with a figure no source states is not (CZ2).
      const marked = facts
        .map((fact) => heldMarkedOf(fact, sources))
        .filter((text) => text !== "")
        .join(" ");
      return marked === ""
        ? { asked: part.asked }
        : { asked: part.asked, answer: marked, doubted: true };
    });
  const keptParts = parts?.filter(({ asked }) => asked !== "");
  // A row on a fact said with its marker still stands in the table, and the table is marked (ANA1).
  const settled = settleTable(
    report,
    (claim) =>
      standsRead(claim) || doubtedRead(claim)
        ? [request, ...readOf(claim)]
        : undefined,
    asSaid,
    pick === "unsettled" ? undefined : pick?.choice,
    input.about
  );
  const table = settled?.table;
  // Only rows that stand in the table count, each fact once, in its first sentence as a doubt
  // beside a pick is said, so the lead's own lines can be matched against it (JC1).
  const tableDoubts = [
    ...new Set(
      (settled?.claims ?? [])
        .filter((claim) => !standsRead(claim))
        .map((claim) => firstSentence(asSaid(claim)))
        .filter((text) => text !== "")
    ),
  ];
  if (
    pick === undefined &&
    !held &&
    keptParts === undefined &&
    table === undefined &&
    ranking === undefined &&
    plan === undefined &&
    written === undefined &&
    writtenDropped === 0 &&
    writtenUnread === 0
  ) {
    return undefined;
  }
  return {
    pick,
    pickHeld: held ? true : undefined,
    parts:
      keptParts === undefined || keptParts.length === 0 ? undefined : keptParts,
    table,
    tableDoubts: tableDoubts.length === 0 ? undefined : tableDoubts,
    ranking,
    plan,
    written,
    writtenDropped: writtenDropped > 0 ? writtenDropped : undefined,
    writtenUnread: writtenUnread > 0 ? writtenUnread : undefined,
  };
}

/**
 * What becomes of one written line once code and the decision layer have read it (RSA119, RSA123):
 * `unread`, a line code marked that had no reading, holds its piece back whole.
 */
type WrittenLineFate = "go" | "cut" | "unchecked" | "unread";

/** A label's words, lower case, as two labels of a worker's own are matched (RSA107). */
function labelWordsOf(label: string) {
  return label
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** A written line's key, as the decision layer's reading of it is kept (RSA107). */
export function writtenKey(line: string, facts: readonly string[]) {
  return JSON.stringify(["written", line, facts]);
}

/**
 * The written lines the decision layer is asked about (RSA107): each line of a piece read as asked
 * to be written, as code held its figures, names, quotes and links, with what it was held to. Each
 * once.
 */
export function writtenToAsk(
  input: Omit<
    Parameters<typeof settleLead>[0],
    "collect" | "collectLine" | "collectWritten"
  >
): readonly LineToAsk[] {
  const found: LineToAsk[] = [];
  const seen = new Set<string>();
  settleLead({
    ...input,
    collectWritten: (line) => {
      const key = writtenKey(line.line, line.facts);
      if (seen.has(key)) return;
      seen.add(key);
      found.push(line);
    },
  });
  return found;
}

/** A list's own mark opening a line, kept as written and never read as a figure: "1. ", "- ". */
const listMark = /^(?:\d{1,2}[.)]|[-•*])\s+/u;

/** Words as quotes are matched: one form, lower case, straight marks. */
function quotePlain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[“”]/gu, '"')
    .replaceAll(/[‘’]/gu, "'");
}

/**
 * Whether every quote a sentence gives, in straight or curly marks, is one their words or a fact
 * that stood holds word for word (RSA107): a draft never puts words in a page's mouth.
 */
function quotesStated(sentence: string, sources: readonly string[]) {
  const read = quotePlain(sources.join("\n"));
  return [...quotePlain(sentence).matchAll(/"([^"\n]{2,})"/gu)].every(
    ([, quote]) => read.includes((quote ?? "").trim())
  );
}

/**
 * Settle what they asked us to write (decisions RSA107, RSA111, RSA112, RSA117 to RSA119): each
 * piece delivered as written work, under the form they asked for, its lines in order. Code holds
 * what it can prove: a sentence stating a figure or a link their words and the facts that stood do
 * not give, a quote they do not hold word for word, an address written bare that nothing gives, or a
 * slot left with no value, is left out whole, never cut inside itself, and counted as cut. Whether a
 * capitalised word is a name nothing gives is no proof (a German noun, "¡Gran noticia!", a Title
 * Case headline), so it only marks the line, which the decision layer is asked about as every line
 * is: a line goes unless it reads it clearly as stating as fact something no fact states. A line it
 * gave no reading of goes counted as unchecked, but a marked one then holds its whole piece back,
 * counted in `unread`, since nothing passed it and nothing found it wrong (RSA123). What it
 * pitches, proposes, asks or argues in their voice is its own. A heading that fails a check of
 * code's gives way to the plain label (`draftLabel`), never dropping the piece; a piece with no line
 * left is counted in `dropped`, for the chat to say it was held back.
 */
function settleWritten(
  report: WorkerReport,
  asWritten: ReadonlySet<number>,
  /** Their words, what they keep with us, and every fact that stood on something read. */
  sources: readonly string[],
  lineHeld: (
    line: string,
    facts: readonly string[],
    named: boolean
  ) => WrittenLineFate,
  draftLabel: string | undefined
) {
  const holds = (sentence: string) =>
    sentence !== "" &&
    !holdsOpenSlot(sentence) &&
    statesOnlyWhatStood(withLinkLabels(sentence), sources) &&
    addressesStated(sentence, sources) &&
    quotesStated(sentence, sources);
  // Only a mark, never a verdict: such a line is asked as every line is (RSA118).
  const named = (sentence: string) =>
    !namesStated(sentence, sources) || !capitalsInsideStated(sentence, sources);
  let dropped = 0;
  let unread = 0;
  const settled = (report.written ?? []).flatMap(
    (piece, at): SettledWritten[] => {
      if (!asWritten.has(at)) return [];
      const given = piece.asked.replace(/[\s:：]+$/u, "");
      // Its heading is the form they asked for, held as a finding's words are: one with a figure,
      // a link or a name nothing gives is not said, and the piece goes under the plain label
      // instead ("Three new headlines" of their "three ways" stands as it is).
      const labelHolds =
        statesOnlyWhatStood(withLinkLabels(given), sources) &&
        namesStated(given, sources) &&
        formNamesStated(given, sources);
      const asked = labelHolds ? given : draftLabel;
      const left = { cut: 0, unchecked: 0, unread: 0 };
      const lines = piece.text
        .split(/\n+/u)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .flatMap((line) => {
          const mark = listMark.exec(line)?.[0] ?? "";
          const body = line.slice(mark.length);
          const sentences = body
            .split(/(?<=[.!?।。])\s+/u)
            .map((sentence) => sentence.trim())
            .filter((sentence) => sentence !== "");
          const kept = sentences.filter(holds);
          if (kept.length < sentences.length) left.cut += 1;
          if (kept.length === 0) return [];
          const said = kept
            .map((sentence) => withUnreadLinksAsLabels(sentence, sources))
            .join(" ");
          const fate = lineHeld(said, sources, kept.some(named));
          if (fate === "cut") {
            if (kept.length === sentences.length) left.cut += 1;
            return [];
          }
          if (fate === "unread") left.unread += 1;
          if (fate === "unchecked") left.unchecked += 1;
          return [`${mark}${said}`];
        });
      if (left.unread > 0) {
        unread += 1;
        return [];
      }
      if (lines.length === 0 || asked === undefined) {
        dropped += 1;
        return [];
      }
      return [
        {
          asked,
          lines,
          cut: left.cut > 0 ? left.cut : undefined,
          unchecked: left.unchecked > 0 ? left.unchecked : undefined,
        },
      ];
    }
  );
  const pieces: readonly SettledWritten[] | undefined =
    settled.length === 0 ? undefined : settled;
  return { pieces, dropped, unread };
}

/**
 * The reasons of a ranking's options the decision layer is asked about (sb-fix-3, the fifth check's
 * high): each option's and the skip's reason in the worker's words, as code held it to the facts
 * lent that option, with those facts, read after the facts are lent (`about`). Each once.
 */
export function reasonsToAsk(
  input: Omit<Parameters<typeof settleLead>[0], "collect">
): readonly ReasonToAsk[] {
  const found: ReasonToAsk[] = [];
  const seen = new Set<string>();
  settleLead({
    ...input,
    collect: (reason) => {
      const key = reasonKey(
        reason.option,
        reason.side,
        reason.written,
        reason.reason,
        reason.facts
      );
      if (seen.has(key)) return;
      seen.add(key);
      found.push(reason);
    },
  });
  return found;
}

/**
 * The lines of ours the decision layer is asked about (sc-fix): each sentence of a plan, each step,
 * each sentence of a suggestion and of its detail, a ranking's basis, caveat and next step, as code
 * held its figures and names, with the facts and their words it was held to. Each once.
 */
export function linesToAsk(
  input: Omit<Parameters<typeof settleLead>[0], "collect" | "collectLine">
): readonly LineToAsk[] {
  const found: LineToAsk[] = [];
  const seen = new Set<string>();
  settleLead({
    ...input,
    collectLine: (line) => {
      const key = lineKey(line.line, line.facts);
      if (seen.has(key)) return;
      seen.add(key);
      found.push(line);
    },
  });
  return found;
}

/**
 * The whole sentences of a judgment of ours that hold (decisions OWN46, OWN47): each states only
 * figures and links these sources state, gives only names they give (`namesStated`, and by its
 * form a name opening it or an address written bare, `formNamesStated`), and holds no slot left
 * with no value (`slots.ts`). A sentence that does not is dropped whole, never cut inside
 * itself, so nothing is left as a clause; the ones after it are still read. A link nobody read is
 * said as its label. Empty where none holds. Fail closed: a figure or a name nobody gave is never
 * said, and a sentence is never said in part.
 */
function heldSentencesOf(
  written: string,
  sources: readonly string[],
  /** The decision layer's clear yes for each sentence as code held it (sc-fix). */
  lineHeld: (line: string, facts: readonly string[]) => boolean
) {
  return written
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(
      (sentence) =>
        sentence !== "" &&
        !holdsOpenSlot(sentence) &&
        statesOnlyWhatStood(withLinkLabels(sentence), sources) &&
        namesStated(sentence, sources) &&
        formNamesStated(sentence, sources)
    )
    .map((sentence) => withUnreadLinksAsLabels(sentence, sources))
    .filter((sentence) => lineHeld(sentence, sources))
    .join(" ");
}

/**
 * Settle a plan of ours (decision OWN46): its recommendation by whole sentences and each step
 * whole or not at all, against their own words and every fact that stood on something read. What
 * they told us of their own product is ground for it, as what was read is (OWN47): a strategy for
 * their product is never web research alone. Undefined where neither a sentence of the
 * recommendation nor a step holds.
 */
function settlePlan(
  report: WorkerReport,
  sources: readonly string[],
  lineHeld: (line: string, facts: readonly string[]) => boolean
): SettledPlan | undefined {
  if (report.plan === undefined) return undefined;
  const recommendation = heldSentencesOf(
    report.plan.recommendation,
    sources,
    lineHeld
  );
  // A step whole, each of its sentences held and then the step itself read whole (sc-fix).
  const steps = (report.plan.steps ?? [])
    .map((step) => step.trim())
    .filter(
      (step) =>
        heldSentencesOf(step, sources, () => true) === step &&
        lineHeld(step, sources)
    );
  if (recommendation === "" && steps.length === 0) return undefined;
  return {
    recommendation: recommendation === "" ? undefined : recommendation,
    steps: steps.length === 0 ? undefined : steps,
  };
}

/**
 * Whether the hold cut a suggestion inside a sentence (OWN46): what is said of it is shorter than
 * what was written and ends on no stop. "Taking today as Monday" was all that was left of a part
 * on the cofounder's test of 2026-11-30, cut at the comma before a figure nobody gave.
 */
export function cutMidSentence(written: string, held: string) {
  return (
    held !== "" &&
    held.length < written.trim().length &&
    !/[.!?]["'”’)\]]?$/u.test(held)
  );
}

/**
 * A lead with no suggestion left as a clause (decision OWN46). A suggestion the hold cut inside a
 * sentence goes as it was cut only where the decision layer read it as a whole sentence that
 * answers its part (`whole`, by the part's place among the report's parts): "Ask whether the $18 a
 * seat holds for all 40 seats" is one, "Taking today as Monday" is not. Any other is cut back to
 * the whole sentences before the cut, and with none the part is dropped whole: a part with nothing
 * to say is never sent. A late, failed or unread reading reads none as whole.
 */
export function withoutFragments(
  lead: SettledLead | undefined,
  report: WorkerReport,
  whole: ReadonlySet<number>
): SettledLead | undefined {
  if (lead?.parts === undefined) return lead;
  const written = new Map(
    (report.parts ?? []).map((part, at) => [part.asked, { part, at }])
  );
  const parts = lead.parts.flatMap((part): SettledPart[] => {
    const given = written.get(part.asked);
    if (
      part.advice !== true ||
      part.answer === undefined ||
      given === undefined ||
      !cutMidSentence(given.part.answer, part.answer) ||
      whole.has(given.at)
    ) {
      return [part];
    }
    const sentences = part.answer.split(/(?<=[.!?])\s+/u);
    const before = sentences.slice(0, -1).join(" ").trim();
    return before === "" ? [] : [{ ...part, answer: before }];
  });
  const kept = parts.length === 0 ? undefined : parts;
  if (
    kept === undefined &&
    lead.pick === undefined &&
    lead.pickHeld === undefined &&
    lead.table === undefined &&
    lead.ranking === undefined &&
    lead.plan === undefined &&
    lead.written === undefined
  ) {
    return undefined;
  }
  return { ...lead, parts: kept };
}

/**
 * The places, among the report's parts, of the suggestions the hold cut inside a sentence, with
 * what is left of each: what the decision layer is asked about, and nothing where none was cut.
 */
export function cutSuggestions(
  lead: SettledLead | undefined,
  report: WorkerReport
): readonly {
  readonly at: number;
  readonly asked: string;
  readonly answer: string;
}[] {
  return (report.parts ?? []).flatMap((given, at) => {
    const part = lead?.parts?.find(({ asked }) => asked === given.asked);
    return part?.advice === true &&
      part.answer !== undefined &&
      cutMidSentence(given.answer, part.answer)
      ? [{ at, asked: given.asked, answer: part.answer }]
      : [];
  });
}

/**
 * Words that open a sentence of their own: a capital there names nothing by itself, nor after the
 * inverted marks that open one ("¡Hola", "¿Quieres", RSA123).
 */
const opensSentence = /(?:^|[.!?:;]\s+|\n)[¡¿]?$/u;

/** A capital the person-facing words may carry with no source: "I", "I'd", "I'm". */
const firstPerson = /^I(?:['’](?:d|m|ll|ve))?$/u;

/**
 * Whether every name a clause gives is one these sources give (OWN4): each word with a capital
 * that does not open a sentence is a word of the sources, by its letters. "Ring Neha first" is cut
 * where no fact, row or word of theirs names Neha. Fail closed: a word nobody gave is never said.
 */
function namesStated(clause: string, sources: readonly string[]) {
  const known = new Set(
    sources.flatMap((source) => tokensOf(withLinkLabels(source)))
  );
  const plain = withLinkLabels(clause);
  for (const match of plain.matchAll(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu)) {
    const word = match[0];
    if (!/^\p{Lu}/u.test(word) || firstPerson.test(word)) continue;
    if (opensSentence.test(plain.slice(0, match.index))) continue;
    if (!tokensOf(word).every((token) => known.has(token))) return false;
  }
  return true;
}

/** An address written with no scheme: labels joined by dots, ending on two letters or more. */
const schemelessAddress = () =>
  /(?<![\p{L}\p{N}.-])[\p{L}\p{N}][\p{L}\p{N}-]*(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?![\p{L}\p{N}-])/gu;

/**
 * Whether a judgment's sentence gives only names and addresses these sources give where its form
 * marks one that `namesStated` lets by (decision OWN54, d30-check): a word that opens a sentence
 * is read as a name only where its own letters say so, a capital inside it after a small letter
 * ("HubSpot", "LinkedIn"), and an address written bare ("loomhand.example") is read anywhere in
 * it. A plan of ours or a suggestion that rests on their words alone (OWN47) is held by no claim,
 * so a name or an address nobody gave would otherwise open a sentence there. A capital opening a
 * sentence by itself names nothing, so "Start with ..." is no name. Fail closed: such a word or
 * address none of the sources holds is never said. Links are held by `statesOnlyWhatStood`.
 */
function formNamesStated(sentence: string, sources: readonly string[]) {
  return (
    capitalsInsideStated(sentence, sources) &&
    addressesStated(sentence, sources)
  );
}

/** A sentence's words without its links, as `formNamesStated`'s two halves read it. */
function unlinked(sentence: string) {
  return withLinkLabels(sentence).replace(/https?:\/\/\S+/gu, " ");
}

/**
 * The first half of `formNamesStated`: every word with a capital inside it after a small letter
 * ("HubSpot", "LinkedIn") is a word of the sources, by its letters.
 */
function capitalsInsideStated(sentence: string, sources: readonly string[]) {
  const known = new Set(
    sources.flatMap((source) => tokensOf(withLinkLabels(source)))
  );
  for (const match of unlinked(sentence).matchAll(
    /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu
  )) {
    const word = match[0];
    if (!/\p{Ll}\p{Lu}/u.test(word)) continue;
    if (!tokensOf(word).every((token) => known.has(token))) return false;
  }
  return true;
}

/**
 * The second half of `formNamesStated`: every address written bare ("loomhand.example") is one the
 * sources hold. An address is code's to prove, as a link is.
 */
function addressesStated(sentence: string, sources: readonly string[]) {
  const read = sources
    .flatMap((source) => [source, withLinkLabels(source)])
    .join("\n")
    .normalize("NFKC")
    .toLowerCase();
  for (const match of unlinked(sentence).matchAll(schemelessAddress())) {
    if (!read.includes(match[0].normalize("NFKC").toLowerCase())) return false;
  }
  return true;
}

/**
 * The worker's own words for a ranking, held clause by clause from the first (OWN4): each states
 * only figures and links these sources state (`heldClausesOf`), gives only names they give, and,
 * in a job that changes nothing, says nothing was done. Empty where the first does not hold.
 */
function heldJudgmentOf(
  written: string,
  sources: readonly string[],
  readOnly: boolean,
  /** Where its names may come from, where more than its figures' sources: their own words too. */
  names: readonly string[] = sources
) {
  const held = heldClausesOf(written, sources);
  if (held === "") return "";
  const marks = [...held.matchAll(/(?<=[.;!?])\s+|,\s+/gu)];
  let end = 0;
  let from = 0;
  for (const mark of [...marks, undefined]) {
    const upTo = mark === undefined ? held.length : mark.index;
    const clause = held.slice(from, upTo);
    if (
      !namesStated(clause, names) ||
      (readOnly && actionClaimedIn(clause) !== undefined)
    ) {
      break;
    }
    end = upTo;
    from = mark === undefined ? held.length : mark.index + mark[0].length;
  }
  return held
    .slice(0, end)
    .replace(/[,;:]$/u, "")
    .trim();
}

/** The answers to a question asked in a yes or no form, as an option may lead with them. */
const verdicts: ReadonlySet<string> = new Set(["yes", "no"]);

/**
 * English function words: never the subject of what they asked, as the pick's other readings read
 * English joining words alone (OWN57). A request in another language reads none of them out.
 */
const functionWords: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "are",
  "was",
  "were",
  "been",
  "being",
  "should",
  "would",
  "could",
  "can",
  "will",
  "shall",
  "may",
  "might",
  "must",
  "does",
  "did",
  "doing",
  "have",
  "has",
  "had",
  "our",
  "ours",
  "your",
  "yours",
  "their",
  "theirs",
  "this",
  "that",
  "these",
  "those",
  "what",
  "which",
  "who",
  "whom",
  "whose",
  "when",
  "where",
  "why",
  "how",
  "with",
  "from",
  "into",
  "onto",
  "about",
  "over",
  "under",
  "than",
  "then",
  "there",
  "here",
  "they",
  "them",
  "you",
  "its",
  "not",
  "any",
  "all",
  "some",
  "more",
  "most",
  "very",
  "just",
  "also",
  "get",
  "let",
  "lets",
  "yet",
  "but",
  "nor",
  "out",
  "off",
  "too",
  "ever",
  "now",
]);

/** One word and another the same, case folded, singular or plural ("manager", "managers"). */
function sameLoosely(a: string, b: string) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return (
    long === `${short}s` ||
    long === `${short}es` ||
    (short.endsWith("y") && long === `${short.slice(0, -1)}ies`)
  );
}

/** Articles a name may open with in a request ("a data engineer"), never a word of the name. */
const articles: ReadonlySet<string> = new Set(["a", "an", "the"]);

/**
 * A name's own words (OWN95): every token, numbers and single letters kept ("Plan B", "iPhone 15",
 * "Model 3"), only the articles it opens with set aside ("a data engineer" is "data engineer"), so
 * a rival is never "a" and "Plan B" never "Plan". A negation or a quantifier is a word of it ("Not
 * Plan B" is never "Plan B", sb-fix-1 F13).
 */
function nameWords(name: string) {
  const words = markedTokensOf(name);
  let from = 0;
  while (from < words.length - 1 && articles.has(words[from] ?? "")) {
    from += 1;
  }
  return words.slice(from);
}

/** One word of a name and another the same: exactly, or a word of its own singular or plural. */
function sameWord(a: string, b: string) {
  return a === b || (wordOfItsOwn(a) && wordOfItsOwn(b) && sameLoosely(a, b));
}

/** Whether two names are one name: the same words in order, the last singular or plural. */
function sameName(a: string, b: string) {
  const one = nameWords(a);
  const other = nameWords(b);
  return (
    one.length > 0 &&
    one.length === other.length &&
    one.every((word, at) =>
      at === one.length - 1
        ? sameWord(word, other[at] ?? "")
        : word === other[at]
    )
  );
}

/** Where a name's words stand in these words in order, its last singular or plural. */
function nameRunsAt(words: readonly string[], run: readonly string[]) {
  const places: number[] = [];
  for (let at = 0; at + run.length <= words.length; at += 1) {
    if (
      run.every((word, offset) =>
        offset === run.length - 1
          ? sameWord(word, words[at + offset] ?? "")
          : words[at + offset] === word
      )
    ) {
      places.push(at);
    }
  }
  return places;
}

/**
 * Whether a fact mentions this name at all, for refusing it (OWN95): its words side by side in the
 * fact as a person reads it, the last singular or plural, wherever they stand, set against
 * something or not; or, for a name of words of their own alone, each of them anywhere in it ("data
 * engineers" in "engineers in data teams"). Broad on purpose: it only ever refuses.
 */
function mentions(name: string, fact: string) {
  const run = nameWords(name);
  if (run.length === 0) return false;
  const read = markedTokensOf(
    withLinkLabels(fact).replaceAll(bareAddress(), " ")
  );
  if (nameRunsAt(read, run).length > 0) return true;
  return (
    run.every(wordOfItsOwn) &&
    run.every((word) => read.some((other) => sameWord(word, other)))
  );
}

/**
 * Whether a fact mentions a rival outside the option's own names (OWN220): `mentions`, with every
 * place the rival's words stand inside a whole run of one of `own`'s names set aside, so
 * "Not-for-profits employ 1.4 million" never mentions the "profits" it sets aside, nor the
 * "for-profits" of their request, while "For-profits employ 2 million" does. Only a run of an own
 * name strictly longer than the rival hides it, so "Plan" never hides "Plan B". Broad on purpose:
 * it only ever refuses.
 */
function mentionsOutside(name: string, fact: string, own: readonly string[]) {
  const run = nameWords(name);
  if (run.length === 0) return false;
  const read = markedTokensOf(
    withLinkLabels(fact).replaceAll(bareAddress(), " ")
  );
  const inside = new Set<number>();
  for (const ownName of own) {
    const ownRun = nameWords(ownName);
    if (ownRun.length <= run.length) continue;
    for (const at of nameRunsAt(read, ownRun)) {
      for (let place = at; place < at + ownRun.length; place += 1) {
        inside.add(place);
      }
    }
  }
  if (
    nameRunsAt(read, run).some((at) =>
      run.some((_, offset) => !inside.has(at + offset))
    )
  ) {
    return true;
  }
  return (
    run.every(wordOfItsOwn) &&
    run.every((word) =>
      read.some((other, place) => !inside.has(place) && sameWord(word, other))
    )
  );
}

/** The sentences of a request that ask a question, or all of it where none does. */
function askedSentences(request: string) {
  const sentences = request
    .normalize("NFKC")
    .split(/(?<=[.!?])\s+|\n+/u)
    .filter((sentence) => sentence.trim() !== "");
  const asked = sentences.filter((sentence) => /\?\s*$/u.test(sentence));
  return asked.length > 0 ? asked : sentences;
}

/** Words that open a question asked in a yes or no form, in English. */
const yesNoOpeners: ReadonlySet<string> = new Set([
  "is",
  "are",
  "was",
  "were",
  "should",
  "can",
  "could",
  "do",
  "does",
  "did",
  "will",
  "would",
  "has",
  "have",
  "may",
  "might",
  "shall",
  "am",
]);

/** The joining words a request sets alternatives side by side with, read by form (OWN95). */
const joining = /\s(?:or|vs|versus|rather\s+than|instead\s+of)\s/iu;

/**
 * The same, and "and" in a clause that sets two things "between" ("between Sydney and
 * Melbourne"), for reading rivals, which only ever refuse (sb-fix-1, F12). A list joined by "and"
 * elsewhere may be of things to cover, not to choose between, so it sets none.
 */
const joiningBetween = /\s(?:or|and|vs|versus|rather\s+than|instead\s+of)\s/iu;

/**
 * Whether they asked in a yes or no form (OWN75): a question opening with a word such as "is" or
 * "should" that sets no alternatives, in it or in a question of its own after it ("Should we go
 * premium? Or stay on basic?"), or one that writes "yes or no". Read by its form.
 */
function askedYesOrNo(request: string) {
  const asked = askedSentences(request);
  if (asked.some((sentence) => tokensOf(sentence)[0] === "or")) return false;
  return asked.some((sentence) => {
    const words = tokensOf(sentence);
    if (words.includes("yes") && words.includes("no")) return true;
    const [first] = words;
    return (
      first !== undefined &&
      yesNoOpeners.has(first) &&
      !joining.test(sentence.replaceAll(/\bvs\./giu, "vs"))
    );
  });
}

/**
 * The alternatives a request sets side by side, read by its form (OWN57, OWN95): in a clause with a
 * joining word between choices ("or", "vs", "versus", "rather than", "instead of"), each choice, as
 * many words of it as the option has where the clause runs on past it ("project managers or data
 * engineers first at ..." gives "data engineers"), and each short piece listed just before that
 * clause ("A, B or C", three and more). Every token is kept, numbers and single letters too, so
 * "Plan A, Plan B or Plan C" gives all three; only the articles and function words a choice opens
 * with are set aside ("a data engineer" gives "data engineer", never "a"). A fact naming one of
 * these names something else they asked about, so it lends an option of theirs nothing.
 */
function alternativesIn(request: string, option: string) {
  const size = Math.max(1, nameWords(option).length);
  const wordsOf = (piece: string) =>
    piece
      .trim()
      .split(/\s+/u)
      .filter((word) => tokensOf(word).length > 0);
  const opened = (words: readonly string[]) => {
    let from = 0;
    while (
      from < words.length - 1 &&
      tokensOf(words[from] ?? "").every(
        (token) => articles.has(token) || functionWords.has(token)
      )
    ) {
      from += 1;
    }
    return words.slice(from);
  };
  // A web address is no list of names (OWN199): its scheme, dots and slashes read as clauses and
  // "or" set "rooms" of ".../rooms" and "menu" of ".../menu or" followed by a second link against the pick whose
  // facts say "rooms" and "menu", and refused them before any question. So a link stands for the
  // one name it carries, its registrable name's label (OWN221): links to wikiapp.example or
  // docsapp.example/pricing set "wikiapp" and "docsapp" side by side, as their names do,
  // and a path's own words set nothing. Where two links of one clause are on the same site
  // (shop.example/dp/B09... or shop.example/dp/B0B...), the site's name is
  // no choice between them, and setting it against the pick refused the pick's own "on Shop" price
  // (OWN231): such links stand for nothing, as every link did before OWN221.
  const links: string[] = [];
  const clauses = request
    .normalize("NFKC")
    .replaceAll(addressOrHost(), (address) => {
      links.push(linkNameOf(address));
      return ` \u{E000}${String(links.length - 1)}\u{E001} `;
    })
    .replaceAll(/\bvs\./giu, "vs")
    .replaceAll(/(?<=[\p{L}\p{N}])\s*\/\s*(?=[\p{L}\p{N}])/gu, " or ")
    .split(/[,;:?!.()\n]/u)
    .map((clause) => {
      const names = [...clause.matchAll(linkMark())].map(
        ([, at]) => links[Number(at)] ?? ""
      );
      return clause.replaceAll(linkMark(), (_, at: string) => {
        const name = links[Number(at)] ?? "";
        return names.filter((each) => each === name).length > 1 ? " " : name;
      });
    });
  const own = (choice: string) =>
    nameWords(choice).some(
      (word) => !articles.has(word) && !functionWords.has(word)
    );
  // A shorter run of the option's own name is no rival of it: "Jordan" of "Jordan Lee".
  const ownName = nameWords(option);
  const withinOwnName = (choice: string) => {
    const words = nameWords(choice);
    return words.length < ownName.length && runsAt(ownName, words).length > 0;
  };
  const isOwnSide = (choice: string) => {
    const words = nameWords(choice);
    return (
      words.length > 0 &&
      (sameName(choice, option) ||
        runsAt(ownName, words).length > 0 ||
        nameRunsAt(words, ownName).length > 0)
    );
  };
  return clauses.flatMap((clause, at) => {
    const parts = ` ${clause} `
      .split(/\bbetween\s/iu.test(clause) ? joiningBetween : joining)
      .map(wordsOf);
    if (parts.length < 2) return [];
    const listed = [];
    for (let back = at - 1; back >= 0; back -= 1) {
      const words = opened(wordsOf(clauses[back] ?? ""));
      if (words.length === 0 || words.length > size + 1) break;
      listed.push(words.join(" "));
    }
    // At each joint, every length from one word up to the larger of the option's and the part's
    // (sb-fix-2): beside the two-word "Jordan Lee", "Should we hire Jordan or Casey as head of
    // sales" sets "Casey" against it too, never only "Casey as". Every suffix of the part before a
    // joining word and every prefix of the part after one; read broadly, since it only refuses.
    // A side of a joint that writes the option itself, or a run of its name, or holds its whole
    // name, is the option's own side and sets nothing against it ("hire project managers" beside
    // "project managers"): only the option as written is kept of it, for reading it as theirs.
    const sideOf = (candidates: readonly string[]) =>
      candidates.some(isOwnSide)
        ? candidates.filter((choice) => sameName(choice, option))
        : candidates;
    const suffixes = (words: readonly string[]) =>
      sideOf(
        Array.from({ length: Math.max(size, words.length) }, (_, back) =>
          opened(words.slice(-(back + 1))).join(" ")
        )
      );
    const prefixes = (words: readonly string[]) => {
      const from = opened(words);
      return sideOf(
        Array.from({ length: Math.max(size, from.length) }, (_, long) =>
          opened(from.slice(0, long + 1)).join(" ")
        )
      );
    };
    const choices = parts.flatMap((words, place) =>
      place === 0
        ? suffixes(words)
        : place === parts.length - 1
          ? // Where the clause runs on past it, each prefix; where it ends there ("Or maybe Plan
            // C?"), its last words too.
            prefixes(words).concat([opened(words.slice(-size)).join(" ")])
          : [opened(words).join(" ")].concat(suffixes(words), prefixes(words))
    );
    return [...new Set([...listed, ...choices])].filter(
      (choice) => choice !== "" && own(choice) && !withinOwnName(choice)
    );
  });
}

/**
 * A choice of theirs an option gives, as code reads its form (OWN56, OWN75, OWN95). `shortened`
 * where it is said by fewer words than the worker wrote: such a reading stands only on the decision
 * layer's clear yes (`choiceKey`), since the words past it may hedge, set a condition or turn it
 * round ("Yes, but only if you cut two seats").
 */
interface TheirChoice {
  readonly said: string;
  readonly verdict: boolean;
  readonly shortened: boolean;
}

/**
 * The choice an option may give, read by form alone (OWN95, closing the second check's high on
 * OWN75): the option as their request names it, or as one of their alternatives worded singular or
 * plural, said whole; a bare yes or no to a question they asked in that form, said whole; and, said
 * shortened, a yes or a no set off from the rest by a mark (",", ".", ":", ";", "!", a dash), or one
 * of their alternatives before a qualifier (`nameBeforeQualifier`) where the rest names none of
 * their other alternatives. Never from leading words alone: "No-brainer", "No doubt", "No longer",
 * "Yes and no" and "Sydney loses to Melbourne" give no choice. Undefined where none.
 */
function choiceOf(option: string, request: string): TheirChoice | undefined {
  const words = tokensOf(option);
  const [first] = words;
  if (first === undefined) return undefined;
  // A name opening with a function word ("Not Plan B", "All but Sydney") is no name code can read:
  // it gives a choice only where it is one of theirs token for token (sb-fix-1, F13).
  const [opening] = nameWords(option);
  if (opening !== undefined && functionWords.has(opening)) {
    const said = nameWords(option).join(" ");
    return alternativesIn(request, option).some(
      (choice) => nameWords(choice).join(" ") === said
    )
      ? { said: option, verdict: false, shortened: false }
      : undefined;
  }
  const yesOrNo = askedYesOrNo(request);
  if (words.length === 1 && verdicts.has(first)) {
    return yesOrNo
      ? { said: option, verdict: true, shortened: false }
      : undefined;
  }
  // Their words write it, side by side, however its neighbours read (sb-fix-1, F11): read broadly,
  // since a choice of theirs is only ever lent a fact on the decision layer's clear yes.
  const asked = markedTokensOf(request);
  if (
    nameRunsAt(asked, nameWords(option)).length > 0 ||
    alternativesIn(request, option).some((choice) => sameName(choice, option))
  ) {
    return { said: option, verdict: false, shortened: false };
  }
  // A list's number is no verdict: "No. 1 pick" and "No.1" give none (sb-fix-2).
  const answered = /^\s*(yes|no)(?:\s*[,.:;!—–]|\s+-\s)\s*(?=\p{L})/iu.exec(
    option.normalize("NFKC")
  );
  if (answered?.[1] !== undefined) {
    return yesOrNo
      ? { said: answered[1], verdict: true, shortened: true }
      : undefined;
  }
  const head = nameBeforeQualifier(option);
  if (head === undefined) return undefined;
  const alternatives = alternativesIn(request, head);
  if (
    !alternatives.some((choice) => sameName(choice, head)) &&
    nameRunsAt(asked, nameWords(head)).length === 0
  ) {
    return undefined;
  }
  const rest = option.slice(option.indexOf(head) + head.length);
  const rivals = alternatives.filter((choice) => !sameName(choice, head));
  return rivals.some((rival) => mentions(rival, rest))
    ? undefined
    : { said: head, verdict: false, shortened: true };
}

/**
 * The alternatives their request sets that are not this option: a fact naming one speaks of
 * something else they asked about, so it lends an option nothing, theirs or the worker's own
 * ("Not Plan B" takes nothing of Plan B's, sb-fix-1 F13).
 */
function theirRivals(option: string, request: string) {
  return [...alternativesIn(request, option), ...setAsideBy(option)].filter(
    (name) => name !== "" && !sameName(name, option)
  );
}

/**
 * What a name opening with a function word negates or counts out ("Not Sydney", "All but Sydney",
 * and joined by hyphens alike, "Not-Plan-C", "All-but-Sydney", OWN220): a fact about it is about
 * the thing set aside. Read by the name's own words, however they are joined; a fact naming the
 * option whole is no mention of it (`mentionsOutside`), so "Not-for-profits employ 1.4 million"
 * stays the option's own.
 */
function setAsideBy(option: string) {
  const words = nameWords(option);
  let from = 0;
  while (from < words.length && functionWords.has(words[from] ?? "")) {
    from += 1;
  }
  return from > 0 && from < words.length ? [words.slice(from).join(" ")] : [];
}

/** The key the decision layer's reading of a shortened choice is kept by (OWN95). */
export function choiceKey(said: string, written: string) {
  return JSON.stringify(["choice", identityOf(said), written]);
}

/**
 * The choice of theirs an option gives (`choiceOf`): one said shortened only where the decision
 * layer read clearly that the worker's words give that very choice plainly (`about`, by
 * `choiceKey`). An unclear one is no choice, and the answer says its findings without one.
 */
function theirChoiceOf(
  option: string,
  request: string,
  about: ReadonlySet<string> | undefined
): TheirChoice | undefined {
  const choice = choiceOf(option, request);
  if (choice === undefined) return undefined;
  return !choice.shortened ||
    about?.has(choiceKey(choice.said, option)) === true
    ? choice
    : undefined;
}

/**
 * The key a pair of an option and a fact under it is read by (OWN74, sb-fix-2): the side it is
 * asked for (choosing it, or setting it aside), the option as said and as the worker wrote it,
 * each by its one identity (`identityOf`), and the fact. A yes for one side, one form or one
 * option never stands for another.
 */
export function aboutKey(
  option: string,
  fact: string,
  side: LeadSide = "choose",
  written: string = option
) {
  return JSON.stringify([side, identityOf(option), identityOf(written), fact]);
}

/**
 * The key the decision layer's reading of an option's reason is kept by (sb-fix-3, the fifth
 * check's high): the side it is asked for, the option as said and as written by its one identity,
 * the worker's reason as code held it, and the facts lent it. A yes for one reason or one set of
 * facts never stands for another.
 */
export function reasonKey(
  option: string,
  side: LeadSide,
  written: string,
  reason: string,
  facts: readonly string[]
) {
  return JSON.stringify([
    "reason",
    side,
    identityOf(option),
    identityOf(written),
    reason,
    facts,
  ]);
}

/**
 * The key the decision layer's reading of a table's row is kept by (sb-fix-3, the fifth check's
 * highs): the row's option by its one identity, its cells as the worker wrote them, and the facts
 * under it.
 */
export function rowKey(
  option: string,
  cells: readonly string[],
  facts: readonly string[]
) {
  return JSON.stringify(["row", identityOf(option), cells, facts]);
}

/**
 * The key the decision layer's reading of whether a cell answers its item is kept by (PBU4): the
 * option by its one identity, the item's name and the one cell shown.
 */
export function itemKey(option: string, item: string, cell: string) {
  return JSON.stringify(["item", identityOf(option), item, cell]);
}

/**
 * The key the decision layer's reading of a line of ours is kept by (sc-fix): a plan's sentence or
 * step, a suggestion's sentence, its detail's, a ranking's basis, caveat or next step, as code
 * held it, and the facts and their own words it was held to. A yes for one line or one set of
 * facts never stands for another.
 */
export function lineKey(line: string, facts: readonly string[]) {
  return JSON.stringify(["line", line, facts]);
}

/**
 * A line of ours the decision layer is asked about (sc-fix), as `settleLead` would say it: whether
 * what it states of an option or a thing, each figure, period, feature and comparison, the facts
 * or their own words state of that very one. Its figures and names are held by code first.
 */
export interface LineToAsk {
  readonly line: string;
  readonly facts: readonly string[];
  /**
   * A written line holding a word code reads as a name nothing gives (RSA118): asked ahead of the
   * rest, so the cap on lines asked never leaves it out.
   */
  readonly named?: boolean | undefined;
}

/** A reason of an option the decision layer is asked about, as `settleLead` would say it. */
export interface ReasonToAsk {
  readonly option: string;
  readonly written: string;
  readonly side: LeadSide;
  readonly reason: string;
  readonly facts: readonly string[];
}

interface Lending {
  readonly choice: TheirChoice;
  /** Choosing it, or setting it aside (the skip): a yes for one side never lends for the other. */
  readonly side: LeadSide;
  readonly option: string;
  readonly facts: readonly string[];
  readonly request: string;
  readonly others: readonly string[];
  readonly weighed: readonly string[];
  /**
   * The pairs the decision layer read clearly as about this option and speaking for it
   * (`aboutKey`, `factsAboutOptions`): the one way a fact is lent that does not name it whole, and
   * the only way any fact is lent to a yes or a no.
   */
  readonly about?: ReadonlySet<string> | undefined;
}

/**
 * The facts under a choice of theirs that name none of its rivals: every other ranked item, the
 * skip, every option compared and every other alternative of their request, each read broadly
 * (`mentions`), so a fact naming a rival is refused before the question and after it (OWN74,
 * OWN95). A fact naming the option as written is no exception (sb-fix-1, F11).
 */
function clearOfRivals(input: Lending) {
  const { choice, option, request } = input;
  const rivals = [
    ...input.weighed,
    ...alternativesIn(request, choice.said),
    ...alternativesIn(request, option),
    // A choice of theirs that negates ("Not Plan B", "Not-for-profits") takes nothing of what it
    // sets aside, though their request names that as a run of its own words (OWN220).
    ...setAsideBy(choice.said),
    ...setAsideBy(option),
  ].filter((name) => !sameName(name, option) && !sameName(name, choice.said));
  return input.facts.filter(
    (fact) =>
      !rivals.some((rival) =>
        mentionsOutside(rival, fact, [option, choice.said])
      )
  );
}

/**
 * The facts under a choice of theirs it may lean on (OWN56, OWN74, OWN95, sb-fix-1 F14): clear of
 * every rival, and read by the decision layer clearly as about that very option and speaking for
 * choosing it (`question/lead.fact-about-option`), whatever its words, the option named whole and
 * as written included. Code only refuses: a name it reads whole may be a namesake ("Jordan grew
 * exports" under the candidate Jordan) or set against the option ("Sydney is not a cheap place").
 * Without a clear yes, a fact is said as a finding, never as the choice's reason. Fail closed.
 */
function lentFacts(input: Lending) {
  const { choice, side, option } = input;
  return clearOfRivals(input).filter(
    (fact) =>
      input.about?.has(aboutKey(choice.said, fact, side, option)) === true
  );
}

/** The facts under a choice of theirs the decision layer is asked about: every one clear of rivals. */
function askedOf(input: Lending) {
  return clearOfRivals(input);
}

/** An option's reason in its lent facts' own words says at most this many of them. */
const reasonFacts = 2;

/**
 * Settle a worker's ranking against what stood (decision OWN4, extending RPK1 and SXS2-P2-6). An
 * item that is a row of their records stands where its line, the claim it rests on, stood. An item
 * that is an option stands where a fact under it that stood names it, or one nothing read could
 * confirm (said with its marker), or their own words. Its reason is the worker's, held to their
 * request and the facts under it that name it, so no figure of another option's fact is said under
 * it (CZ1's guard, kept); where nothing of it holds, the facts naming it that nothing read could
 * confirm are added and the item is marked; failing that, the first fact under it naming it is
 * said in its own words; failing that, the item goes. An item whose facts were all found wrong
 * goes on its own, and the rest still stand. The skip is held as an item is, marked the same way;
 * the caveat, the basis and the next step are held to what stood. Undefined where no item stands.
 */
function settleRanking(input: {
  readonly report: WorkerReport;
  readonly ground: (places: readonly number[]) => {
    readonly facts: readonly string[];
    readonly sources: readonly string[];
    readonly doubtedFacts: readonly string[];
    readonly doubtedSources: readonly string[];
    readonly doubts: readonly string[];
    readonly read: readonly string[];
  };
  readonly request: string;
  readonly readOnly: boolean;
  readonly about?: ReadonlySet<string> | undefined;
  /** Hears each reason the decision layer would be asked about (`reasonsToAsk`). */
  readonly collect?: ((reason: ReasonToAsk) => void) | undefined;
  /** The decision layer's clear yes for a line of ours as code held it (sc-fix). */
  readonly lineHeld: (line: string, facts: readonly string[]) => boolean;
}): SettledRanking | undefined {
  const { report, ground, request, readOnly, about, collect, lineHeld } = input;
  const ranking = report.ranking;
  if (ranking === undefined) return undefined;
  const others = optionNames(report);
  const everyStood = ground(report.claims.map((_, at) => at));
  const lines: string[] = [];
  // Every other name the answer weighs: the ranked items, the skip, the options compared, and the
  // other alternatives of their own request (OWN56).
  const weighed = [
    ...ranking.items.flatMap(({ option }) =>
      option === undefined ? [] : [option]
    ),
    ...(ranking.skip === undefined ? [] : [ranking.skip.option]),
    ...others,
  ];
  // The facts the decision layer lent an option, before one fact is weighed against two sides. A
  // choice of theirs, as written or worded otherwise, leans on `lentFacts`; an option of the
  // worker's own the same way (sb-fix-2, the founder's F14 ruling for every option): code only
  // refuses (a rival it mentions), and a fact is lent only on the decision layer's clear yes that
  // it is about that very option and speaks for its side, choosing it or setting it aside.
  const rawLent = (
    option: string,
    side: LeadSide,
    facts: readonly string[]
  ): readonly string[] => {
    if (choiceOf(option, request) !== undefined) {
      const choice = theirChoiceOf(option, request, about);
      return choice === undefined
        ? []
        : lentFacts({
            choice,
            side,
            option,
            facts,
            request,
            others,
            weighed,
            about,
          });
    }
    const rivals = theirRivals(option, request);
    return facts.filter(
      (fact) =>
        about?.has(aboutKey(option, fact, side)) === true &&
        !rivals.some((rival) => mentionsOutside(rival, fact, [option]))
    );
  };
  // A fact the decision layer lent to two sides (a yes and a no, two options, or a pick and the
  // skip) backs neither: one fact never speaks for both (sb-fix-1 F14, sb-fix-2).
  const lentBy = new Map<string, Set<string>>();
  const sides = [
    ...ranking.items.flatMap((item) =>
      item.option === undefined
        ? []
        : [
            {
              option: item.option,
              side: "choose" as const,
              rests: item.rests_on,
            },
          ]
    ),
    ...(ranking.skip === undefined
      ? []
      : [
          {
            option: ranking.skip.option,
            side: "set_aside" as const,
            rests: ranking.skip.rests_on,
          },
        ]),
  ];
  for (const { option, side, rests } of sides) {
    const under = ground(rests);
    const said = theirChoiceOf(option, request, about)?.said ?? option;
    for (const fact of rawLent(option, side, [
      ...under.facts,
      ...under.doubtedFacts,
    ])) {
      lentBy.set(
        fact,
        new Set([...(lentBy.get(fact) ?? []), `${side}:${identityOf(said)}`])
      );
    }
  }
  const oneSided = (fact: string) => (lentBy.get(fact)?.size ?? 0) < 2;
  // The facts under an option of the worker's own it may lean on: a fact about another option
  // lends it nothing, no figure, link or name (the step's cold check: aged care's 2,700 said under
  // childcare). A choice of theirs is named by no fact here: it leans on `lentTo`.
  const namingOf = (
    option: string,
    under: ReturnType<typeof ground>,
    side: LeadSide
  ) => {
    if (choiceOf(option, request) !== undefined) {
      return { naming: [], doubtedNaming: [] };
    }
    return {
      naming: rawLent(option, side, under.facts).filter(oneSided),
      doubtedNaming: rawLent(option, side, under.doubtedFacts).filter(oneSided),
    };
  };
  // The facts under an option of theirs it may lean on (OWN56, OWN74): `lentFacts`.
  const lentTo = (option: string, side: LeadSide, facts: readonly string[]) =>
    choiceOf(option, request) === undefined
      ? []
      : rawLent(option, side, facts).filter(oneSided);
  // How an option is said: as written where a fact under it names it, or else by the choice of
  // theirs it gives, never words past it nothing names ("Yes, go premium" is said "Yes", OWN75).
  const saidAs = (
    option: string,
    under: ReturnType<typeof ground>,
    side: LeadSide
  ) => {
    const { naming, doubtedNaming } = namingOf(option, under, side);
    if (naming.length > 0 || doubtedNaming.length > 0) return option;
    return theirChoiceOf(option, request, about)?.said ?? option;
  };
  /**
   * The facts the decision layer lent an option, stood and unconfirmed (OWN56, OWN74, OWN95), a
   * choice of theirs and the worker's own alike.
   */
  const lentOf = (
    option: string,
    under: ReturnType<typeof ground>,
    side: LeadSide
  ) => {
    const { naming: named, doubtedNaming: doubtedNamed } = namingOf(
      option,
      under,
      side
    );
    return {
      naming: [...named, ...lentTo(option, side, under.facts)],
      doubtedNaming: [
        ...doubtedNamed,
        ...lentTo(option, side, under.doubtedFacts),
      ],
    };
  };
  /**
   * An option's reason as it may be said (OWN4, CZ1; sb-fix-3, the fifth check's high): the
   * worker's own words only where every figure and link in them is one the facts lent this option
   * state, never their request, which may be another option's ("We pay A$20 for Plan B now"), and
   * only on the decision layer's clear yes that the reason states nothing but what those facts say
   * of that very option (`question/lead.reason-rests-on-facts`): two lent facts' figures put
   * together ("$8 a month on monthly billing" of "$10 monthly" and "$8 annual") are a no. Failing
   * that, the lent facts' own words, cut to what their sources state. An option with no fact lent
   * it, a choice of theirs included, is not ranked or set aside: it is said as unsettled, as
   * `theirPickOf` says a pick. Marked where only facts nothing read could confirm carry it (ANA1).
   */
  const heldOption = (
    option: string,
    under: ReturnType<typeof ground>,
    written: string,
    side: LeadSide
  ) => {
    const { naming, doubtedNaming } = lentOf(option, under, side);
    if (naming.length === 0 && doubtedNaming.length === 0) return undefined;
    const said = theirChoiceOf(option, request, about)?.said ?? option;
    const ownWords = (facts: readonly string[]) => {
      const held = heldJudgmentOf(written, facts, readOnly, [
        request,
        ...facts,
      ]);
      if (held === "") return "";
      collect?.({ option: said, written: option, side, reason: held, facts });
      return about?.has(reasonKey(said, side, option, held, facts)) === true
        ? held
        : "";
    };
    // What the lent facts say in their own words, each cut to what its sources state: their
    // request is no source of an option's own figures.
    const readSources = under.read;
    if (naming.length > 0) {
      const reason = ownWords(naming);
      if (reason !== "") return { reason, facts: naming };
      const own = naming
        .map((fact) => heldClausesOf(fact, readSources))
        .filter((held) => held !== "")
        .slice(0, reasonFacts)
        .join(" ");
      if (own !== "") return { reason: own, facts: naming };
    }
    const every = [...naming, ...doubtedNaming];
    const widened = ownWords(every);
    if (widened !== "") {
      return { reason: widened, doubted: true as const, facts: every };
    }
    const [doubted] = doubtedNaming;
    return doubted === undefined
      ? undefined
      : {
          reason: firstSentence(doubted),
          doubted: true as const,
          facts: every,
        };
  };
  // An option as said holds only figures its facts' reads or their words state (sc-fix, as
  // `settlePick` holds a pick's name): "Plan A (A$9.99 intro)" goes as "Plan A" where nothing read
  // states A$9.99, and goes not at all where no name of it holds.
  const nameHeld = (option: string, under: ReturnType<typeof ground>) => {
    const sources = [request, ...under.read];
    if (statesOnlyWhatStood(option, sources)) return option;
    const head = nameBeforeQualifier(option);
    return head !== undefined && statesOnlyWhatStood(head, sources)
      ? head
      : undefined;
  };
  const items = ranking.items.flatMap((item): SettledRankingItem[] => {
    const under = ground(item.rests_on);
    if (item.row !== undefined) {
      // Its line is the claim it rests on first, our code's own; a finding under it is never said
      // as its line (QCN43).
      const [line] = ground(item.rests_on.slice(0, 1)).facts;
      if (line === undefined) return [];
      lines.push(line);
      // A row's reason holds only figures its own facts state, never their request's (sc-fix),
      // and is said only on the decision layer's clear yes that it states nothing but what those
      // facts say of that very row, as an option's reason is. Without one, the row's line alone.
      const held = heldJudgmentOf(item.reason, under.facts, readOnly, [
        request,
        ...under.facts,
      ]);
      if (held !== "") {
        collect?.({
          option: item.row,
          written: item.row,
          side: "choose",
          reason: held,
          facts: under.facts,
        });
      }
      const reason =
        held !== "" &&
        about?.has(
          reasonKey(item.row, "choose", item.row, held, under.facts)
        ) === true
          ? held
          : "";
      return [
        {
          row: item.row,
          line,
          reason: reason === "" ? undefined : reason,
          facts: under.facts,
        },
      ];
    }
    const written = item.option;
    if (written === undefined) return [];
    const option = nameHeld(saidAs(written, under, "choose"), under);
    if (option === undefined) return [];
    const held = heldOption(written, under, item.reason, "choose");
    return held === undefined ? [] : [{ option, ...held }];
  });
  if (items.length === 0) return undefined;
  const wide = [request, ...everyStood.facts, ...lines];
  // Its basis and caveat: figures and names held by code, and what they state of an option or a
  // thing read on the decision layer (sc-fix): "Plan B is A$20 a month for students" never goes
  // where the A$20 is Plan A's.
  const heldLine = (written: string | undefined) => {
    if (written === undefined) return undefined;
    const held = heldJudgmentOf(written, wide, readOnly);
    return held === "" || !lineHeld(held, wide) ? undefined : held;
  };
  // What to skip is held as an item is, and marked where only facts nothing read could confirm
  // give its reason (ANA1): the cold check's "Brightside already sells to its 9,100" went bare.
  const skip = (() => {
    const given = ranking.skip;
    if (given === undefined) return undefined;
    const under = ground(given.rests_on);
    const held = heldOption(given.option, under, given.reason, "set_aside");
    const option = nameHeld(saidAs(given.option, under, "set_aside"), under);
    return held === undefined || option === undefined
      ? undefined
      : { option, ...held };
  })();
  // The next step is our own offer: the size of what we offer to make ("20 to 30 named
  // providers") is ours to say, as plain counts; a sum of money, a share or a name is held.
  const offered = ranking.next?.detail;
  const counts =
    offered === undefined
      ? []
      : [...offered.matchAll(/(?<![\d$€£₹¥.,])\b\d{1,3}\b(?![\d%.,])/gu)].map(
          ([count]) => count
        );
  const nextHeld =
    offered === undefined
      ? ""
      : heldJudgmentOf(offered, [...wide, counts.join("\n")], readOnly);
  // Our offer, read as a line of ours is (sc-fix): what it states of an option or a thing.
  const nextDetail =
    nextHeld !== "" && lineHeld(nextHeld, wide) ? nextHeld : undefined;
  return {
    basis: heldLine(ranking.basis),
    items,
    skip,
    caveat: heldLine(ranking.caveat),
    next:
      ranking.next === undefined || nextDetail === undefined
        ? undefined
        : { kind: ranking.next.kind, detail: nextDetail },
  };
}

/**
 * A part that asks what to do, ask or plan, as the decision layer read it (decisions SXS2-P2-6,
 * SXS2-P2-14, amending CZ1 for such a part): its answer is the worker's own suggestion, said as
 * one, never as a fact. Code holds it to the figures and links their words and the own words of the
 * facts under it that stood state, as a fact's words are held (RPK3, RPK4): its clauses from the
 * first while each holds, a link no such fact gives said as its label; one with a figure none of
 * them states is cut there, and one whose facts were all found wrong is not said. A page those
 * facts were read from gives it nothing: a fact's "1% a month" never let "2% a month" or an account
 * number of the page through (the step's cold check). It is never said as not found: "What should I
 * ask?" is no search. Left out where nothing of it holds.
 */
function settleAdvice(
  part: NonNullable<WorkerReport["parts"]>[number],
  grounded: {
    readonly facts: readonly string[];
    readonly doubtedFacts: readonly string[];
  },
  /** Their request, and what they keep with us where a plan's worker was told it (OWN47). */
  theirs: readonly string[],
  /** Every fact that stood on something read, as said (OWN46, OWN47). */
  everyStood: readonly string[],
  /** The decision layer's clear yes for a line of ours as code held it (sc-fix). */
  lineHeld: (line: string, facts: readonly string[]) => boolean
): SettledPart {
  const none = { asked: "" };
  // A suggestion that names no claim rests on what they told us (OWN47): held, whole sentence by
  // whole sentence, to their own words and the facts that stood, names included. One that names
  // claims none of which stood is still left out, as before.
  const onTheirWords = part.rests_on.length === 0;
  if (
    !onTheirWords &&
    grounded.facts.length === 0 &&
    grounded.doubtedFacts.length === 0
  ) {
    return none;
  }
  const sources = [...theirs, ...grounded.facts];
  // As any part as asked (fx-final): by form, or its same values on the line question's clear yes.
  if (
    !statesByForm(part.asked, sources) &&
    !(statesOnlyWhatStood(part.asked, sources) && lineHeld(part.asked, sources))
  ) {
    return none;
  }
  // What it states of an option or a thing is read on the decision layer as well, sentence by
  // sentence where it rests on their words, whole where it rests on its facts (sc-fix): a fact's
  // figure is never said of another option. Without a clear yes it is not said.
  const held = onTheirWords
    ? heldSentencesOf(part.answer, [...theirs, ...everyStood], lineHeld)
    : heldClausesOf(part.answer, sources);
  const answer = onTheirWords || lineHeld(held, sources) ? held : "";
  if (answer === "") return none;
  // Its fuller answer, for the document: whole sentences alone, never a clause (OWN46).
  const detail =
    part.detail === undefined
      ? ""
      : heldSentencesOf(part.detail, [...theirs, ...everyStood], lineHeld);
  return {
    asked: part.asked,
    answer,
    advice: true,
    detail: detail === "" ? undefined : detail,
  };
}

/**
 * Where a pick's words run on past its name, the name: its words before a mark that sets the rest
 * off as a qualifier, a dash, a bar, a middle dot or "@" between spaces, a comma or an opening
 * bracket ("Rangi Rangi - Indiranagar", "Thai Lotus, Koramangala", "Doca Hub (Cais do Sodré)"). A
 * hyphen inside a word is no such mark ("Wi-Fi", "RFD-11"). Undefined where there is none, or
 * where what comes before it holds no word of its own.
 */
function nameBeforeQualifier(choice: string) {
  const mark = /\s+[-–—|·@]\s+|,\s+|\s*\(/u.exec(choice);
  if (mark === null || mark.index === 0) return undefined;
  const head = choice.slice(0, mark.index).trim();
  return tokensOf(head).some(wordOfItsOwn) ? head : undefined;
}

/**
 * The name of the pick's own row of the comparison, where one row is it (`pickRowOf`: the same
 * name, or the one row whose name and the pick's give each other as a name) and it is not the
 * pick's own words: the name the table shows for it.
 */
function rowNameOf(report: WorkerReport, choice: string) {
  const names = (report.compared?.rows ?? []).map(({ cells }) => cells);
  const at = pickRowOf(names, choice, optionNames(report));
  const name = at === undefined ? undefined : names[at]?.[0];
  return name === undefined ||
    tokensOf(name).join(" ") === tokensOf(choice).join(" ")
    ? undefined
    : name;
}

/**
 * Whether a text writes these words as one name with `next` after them: in order, the last of them
 * parted from `next` by spaces alone ("iPhone 16 Pro Max", "Galaxy S24 5G"), never by a dash, a
 * comma or a bracket ("Rangi Rangi - Indiranagar", "Rangi Rangi, 12th Main, Indiranagar").
 */
function runsOn(text: string, name: readonly string[], next: string) {
  const words = wordsWithJoins(text);
  return runsAt(
    words.map(({ word }) => word),
    [...name, next]
  ).some((at) => words[at + name.length - 1]?.spaced === true);
}

/**
 * The name a pick is said by, and which facts give it (CZ5, CY1, decisions SXS2-P2-3, SXS2-P2-11),
 * the first of these the facts under it give: its own words; its name before a qualifier, where no
 * other option the job compared gives that name too (two branches of one restaurant are never
 * guessed between), said with its qualifier where a fact under it gives that name and every word of
 * the qualifier, whatever its length ("The M3 MacBook Air ..." for "MacBook Air (M3)"), and as that
 * name alone, its facts the ones that give it, only where nothing they say or were read from writes
 * the qualifier on from it as one name ("iPhone 16 Pro Max" for "iPhone 16 - Pro Max": the name
 * alone would be another phone); or the name of its own row of the comparison, which the table shows
 * for it ("Rangi Rangi" for "the Indiranagar outlet of Rangi Rangi"). The acceptance run's restaurant
 * answer (18) said "I haven't named a pick" for "Rangi Rangi - Indiranagar", whose facts said "Burma
 * Burma's menu ...". With the qualifier said wherever its words were read, "Hotel Lumiere – Deluxe
 * King" went out over the €120 of a Standard room (the step's cold check).
 */
function pickNameOf(
  report: WorkerReport,
  choice: string,
  facts: readonly string[],
  read: readonly string[],
  request: string,
  about?: ReadonlySet<string>
):
  | {
      readonly said: string;
      /** Whether a fact, whole, is one lent the pick that names it as said. */
      readonly names: (fact: string) => boolean;
      /** Whether a cut of that very fact (its clauses held, its first sentence) still names it. */
      readonly namesCut: (fact: string, cut: string) => boolean;
    }
  | undefined {
  const others = optionNames(report);
  // A fact names a name in its own words, never by a link alone (step F's `factNames`, SXR2I-1).
  const naming = (name: string) => (fact: string) =>
    factNames(name, fact, others);
  // What is lent the pick at all (sb-fix-2, the founder's F14 ruling for every option): a fact the
  // decision layer read clearly as about that very option as the worker wrote it, and for choosing
  // it, that mentions no rival of their request. Code only refuses, and only then decides how the
  // pick is said: no fact names it by code alone.
  const setAgainst = theirRivals(choice, request);
  const lent = new Set(
    facts.filter(
      (fact) =>
        about?.has(aboutKey(choice, fact)) === true &&
        !setAgainst.some((rival) => mentionsOutside(rival, fact, [choice]))
    )
  );
  if (lent.size === 0) return undefined;
  // A lent fact is chosen by its identity alone, never by another fact's characters (sc-fix:
  // a refused "Plan A costs $10" never rode on a lent "Plan A costs $100 a year"). The part of a
  // lent fact its sources hold ("Pro $10 on annual billing per seat" of "... or $95 for a team")
  // names the pick only where it is a cut of that very fact and still names the pick by code: a
  // fact cut before its own words name the pick says nothing of it (SXSF-16).
  const isLent = (fact: string) => lent.has(fact);
  const cutNaming =
    (whole: (fact: string) => boolean, name: string | undefined) =>
    (fact: string, cut: string) =>
      whole(fact) &&
      (cut === fact ||
        (fact.startsWith(cut) && (name === undefined || naming(name)(cut))));
  const lentNaming = (name: string) => (fact: string) =>
    lent.has(fact) && naming(name)(fact);
  if (facts.some(lentNaming(choice))) {
    return {
      said: choice,
      names: lentNaming(choice),
      namesCut: cutNaming(lentNaming(choice), choice),
    };
  }
  const head = nameBeforeQualifier(choice);
  // The qualifier's own words carry the head on nothing: "The M3 MacBook Air" names "MacBook Air
  // (M3)" (sb-fix-1).
  const besideHead =
    head === undefined ? [] : tokensOf(choice.slice(head.length));
  if (
    head !== undefined &&
    facts.some(
      (fact) => isLent(fact) && factNames(head, fact, others, besideHead)
    )
  ) {
    const chosen = tokensOf(choice).join(" ");
    const own = tokensOf(head).join(" ");
    const shared = others.some((other) => {
      const name = tokensOf(other).join(" ");
      return name !== chosen && name !== own && namedIn(head, [other]);
    });
    if (shared) return undefined;
    // A qualifier that names another of their alternatives, or another option compared, turns the
    // name round or sets it beside another ("Sydney, though Melbourne is close"): never said by
    // its name alone (OWN95).
    const after = choice.slice(choice.indexOf(head) + head.length);
    const rivals = [...alternativesIn(request, head), ...others].filter(
      (name) => !sameName(name, head) && !sameName(name, choice)
    );
    if (rivals.some((rival) => mentions(rival, after))) return undefined;
    const qualifier = tokensOf(choice.slice(head.length));
    // The qualifier's words as a person reads the fact: its links as their labels, never a page's
    // address, which names whatever a page compares (SXSF-16).
    const givesQualifier = (fact: string) => {
      const words = new Set(
        tokensOf(withLinkLabels(fact).replaceAll(bareAddress(), " "))
      );
      return (
        isLent(fact) &&
        factNames(head, fact, others, qualifier) &&
        qualifier.every((word) => words.has(word))
      );
    };
    if (facts.some(givesQualifier)) {
      return {
        said: choice,
        names: givesQualifier,
        namesCut: cutNaming(givesQualifier, head),
      };
    }
    const [next] = qualifier;
    const longer =
      next !== undefined &&
      [...facts, ...read].some((text) => runsOn(text, tokensOf(head), next));
    return longer
      ? undefined
      : {
          said: head,
          names: lentNaming(head),
          namesCut: cutNaming(lentNaming(head), head),
        };
  }
  const row = rowNameOf(report, choice);
  if (row !== undefined && facts.some(lentNaming(row))) {
    return {
      said: row,
      names: lentNaming(row),
      namesCut: cutNaming(lentNaming(row), row),
    };
  }
  // Read by the decision layer as about it, in words code does not read as its name: said as the
  // worker wrote it, and a cut of it only where code reads the name in the cut.
  return {
    said: choice,
    names: isLent,
    namesCut: cutNaming(isLent, choice),
  };
}

/**
 * A pick of a choice they set, which no fact under it names as written (OWN75, as OWN56 does for a
 * ranking): their "Yes", or one of their own alternatives worded another way, said by their choice
 * and resting on the facts under it `lentFacts` lends it, the stood ones as its reason and the ones
 * nothing read could confirm beside it, marked. Undefined where it gives no choice of theirs or
 * nothing is lent it.
 */
function theirPickOf(
  report: WorkerReport & { readonly pick: NonNullable<WorkerReport["pick"]> },
  request: string,
  under: {
    readonly facts: readonly string[];
    readonly sources: readonly string[];
    readonly doubtedFacts: readonly string[];
  },
  about: ReadonlySet<string> | undefined
): SettledPick | undefined {
  const others = optionNames(report);
  const choice = theirChoiceOf(report.pick.choice, request, about);
  if (choice === undefined) return undefined;
  if (!statesOnlyWhatStood(choice.said, [request])) return undefined;
  const lend = (facts: readonly string[]) =>
    lentFacts({
      choice,
      side: "choose",
      option: report.pick.choice,
      facts,
      request,
      others,
      weighed: others,
      about,
    });
  const reason = lend(under.facts)
    .map((fact) => heldWrittenOf(fact, under.sources))
    .filter((held) => held !== "")
    .map((held) => withUnreadLinksAsLabels(held, under.sources))
    .join(" ");
  const doubts = lend(under.doubtedFacts)
    .map(firstSentence)
    .filter((text) => text !== "");
  if (reason === "" && doubts.length === 0) return undefined;
  return {
    choice: choice.said,
    reason: reason === "" ? undefined : reason,
    facts: lend(under.facts),
    doubts,
  };
}

/** What `choiceOwed` reads of a hand-back. */
type OwedReport = Pick<WorkerReport, "pick" | "ranking" | "compared" | "parts">;

/**
 * Whether a pick is owed and the worker named none (STY2, STY17, STY24): they asked for one, and it
 * ranked options, set two or more side by side, or they gave the options by link on two sites. The
 * one reading both the lead's settle (`settleLead`, "unsettled") and the hand-back's send-back for a
 * pick (`pickOwedBack`) stand on, so the two never disagree on what is owed. A ranking counts (the
 * cold check, STY29): the real worker handed back a ranking with no pick in 4 of 5 runs, and one
 * whose reasons do not hold settles to "I haven't named a pick". The settle reaches this only where
 * no option was ranked or a pick was named, so for it the ranking's clause changes nothing.
 */
export function choiceOwed(report: OwedReport, request: string) {
  if (report.pick !== undefined) return false;
  return rankedAnOption(report)
    ? pickAsked(request)
    : comparedForAPick(report, request) || linkedForAPick(report, request);
}

/**
 * The pick our code owes where they asked for one, every option compared has a fact that stood on
 * something read naming it by code, and none settled (decision STY24): the option a listing showed
 * cheapest, where our code kept a price for every one off listings of one site for the same dates
 * and basis, in one currency, and it costs at least 1% less than the dearest. Its reason is those
 * prices, written by our code from what it kept, so it says nothing the listing did not show; the
 * facts under it are the stood ones naming it. Undefined where any of that is missing.
 */
function cheaperOfRead(
  report: WorkerReport,
  standsRead: (claim: WorkerClaim) => boolean,
  asSaid: (claim: WorkerClaim) => string,
  ground: (places: readonly number[]) => { readonly facts: readonly string[] },
  owed: NonNullable<Parameters<typeof settleLead>[0]["pickOwed"]>
): SettledPick | undefined {
  // The options it set side by side, and those of a ranking it gave that settled to nothing.
  const options = [
    ...new Set([
      ...optionNames(report),
      ...(report.ranking?.items ?? []).flatMap(({ option }) =>
        option === undefined ? [] : [option]
      ),
      ...(report.ranking?.skip === undefined
        ? []
        : [report.ranking.skip.option]),
    ]),
  ];
  if (options.length < 2) return undefined;
  const weighed = options.map((option) => ({
    option,
    price: owed.priceOf(option),
    places: report.claims.flatMap((claim, at) =>
      standsRead(claim) && namesWholeByCode(option, asSaid(claim), report)
        ? [at]
        : []
    ),
  }));
  const priced = weighed.flatMap(({ option, price, places }) =>
    price === undefined || places.length === 0
      ? []
      : [{ option, price, places }]
  );
  const [first] = priced;
  if (
    first === undefined ||
    priced.length !== weighed.length ||
    priced.some(
      ({ price }) =>
        price.currency !== first.price.currency ||
        price.listed !== first.price.listed ||
        !sameBasis(price.priceBasis, first.price.priceBasis)
    )
  ) {
    return undefined;
  }
  const [low, ...others] = priced.toSorted(
    (a, b) => a.price.amountMinor - b.price.amountMinor
  );
  // Against the next cheapest, so the figure holds against every other (the cold check, STY29):
  // 37% below the dearest said beside a third 1% dearer was not true of that third.
  const [next] = others;
  if (low === undefined || next === undefined) return undefined;
  const percent = Math.floor(
    (1 - low.price.amountMinor / next.price.amountMinor) * 100
  );
  if (percent < 1) return undefined;
  return {
    choice: low.option,
    reason: filled(owed.cheaper, {
      percent: String(percent),
      price: low.price.shown,
      others: others
        .map(({ option, price }) => `${price.shown} for ${option}`)
        .join(" and "),
    }),
    facts: ground(low.places).facts,
    doubts: [],
  };
}

/**
 * Whether they asked for one pick and the worker set two options or more side by side to choose
 * from, naming none (STY2): a comparison of rules or facts (`other`) holds no options to pick.
 */
function comparedForAPick(report: OwedReport, request: string) {
  const compared = report.compared;
  return (
    compared !== undefined &&
    compared.kind !== "other" &&
    compared.rows.length >= 2 &&
    pickAsked(request)
  );
}

/**
 * Whether they asked for one pick between things they gave by link on two sites or more (STY17):
 * the options are theirs, so a worker that set none side by side still owes the pick or its line.
 */
function linkedForAPick(report: OwedReport, request: string) {
  // A worker that answered their question part by part, or set its own table, answered it so.
  return (
    report.parts === undefined &&
    report.compared === undefined &&
    theirLinks(request).length >= 2 &&
    pickAsked(request)
  );
}

/** Whether the worker ranked at least one option, as against rows of their records (STY2). */
function rankedAnOption(report: OwedReport) {
  return (report.ranking?.items ?? []).some(
    ({ option }) => option !== undefined
  );
}

/** Words that join a name's words and name nothing by themselves ("Resort and Spa"). */
const joiningWords: ReadonlySet<string> = new Set([
  "and",
  "of",
  "the",
  "at",
  "in",
  "on",
  "by",
]);

/** A name's or a link's words, lower case, letters and digits alone, "&" read as "and". */
function plainWordsOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("&", " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/**
 * Whether a link the person typed carries this option's name (decision STY17): two of its words
 * running together in the link's own words, neither a joining word ("goa-tidewell-resort-and-spa"
 * carries "Goa Tidewell Resort & Spa", "kai-lumiera-goa" carries "Kai Lumiera Resort & Spa, Goa"),
 * or a word of it that is the link's site's name ("tidewell" of tidewell.example). Read in their own
 * message alone, so the option is theirs, never a name only a worker wrote.
 */
export function carriedByTheirLink(option: string, request: string) {
  return theirLinks(request).some(({ link }) => carriedByLink(option, link));
}

/**
 * The one link they typed whose own words name this option (`namedInLink`), as an address: what a
 * card's row for an option of theirs opens (decision STY24, PCM1). Undefined where none or two do,
 * or where that link names another of the card's options too (the cold check, STY29): a site's
 * name alone carries every hotel of its brand, so their Goa Tidewell's link is never a Tidewell Inn's.
 */
export function theirLinkOf(
  option: string,
  request: string,
  options: readonly string[]
) {
  const carrying = theirLinks(request).filter(({ link }) =>
    namedInLink(option, link)
  );
  const [only] = carrying;
  if (only === undefined || carrying.length !== 1) return undefined;
  if (
    options.some((other) => other !== option && namedInLink(other, only.link))
  ) {
    return undefined;
  }
  return /^https?:\/\//iu.test(only.link) ? only.link : `https://${only.link}`;
}

/** Whether this one link carries the option's name, as `carriedByTheirLink` reads it. */
export function carriedByLink(option: string, link: string) {
  const own = plainWordsOf(option);
  const site = linkNameOf(link);
  if (site !== "" && own.some((word) => word.length >= 4 && word === site)) {
    return true;
  }
  return namedInLink(option, link);
}

/**
 * Whether the link's own words name the option: two of its name's words in a row, as the link
 * writes them ("goa-tidewell-resort" names "Goa Tidewell Resort & Spa"). A site's name alone is
 * not this: tidewell.example carries every Tidewell, and names none of them (STY29).
 */
function namedInLink(option: string, link: string) {
  const own = plainWordsOf(option);
  const words = plainWordsOf(link.replace(/^https?:\/\//iu, ""));
  return own.some((word, at) => {
    const next = own[at + 1];
    if (next === undefined) return false;
    if (joiningWords.has(word) || joiningWords.has(next)) return false;
    return words.some((one, from) => one === word && words[from + 1] === next);
  });
}

/**
 * The links they typed, the first of each site, in order, each with its site (STY17): the options
 * a pick between linked things weighs where the worker named none of one.
 */
export function theirLinks(request: string) {
  const seen = new Set<string>();
  return (request.match(addressOrHost()) ?? []).flatMap((link) => {
    const host = hostOfAddress(
      /^https?:\/\//iu.test(link) ? link : `https://${link}`
    );
    if (host === undefined) return [];
    const site = siteOf(host);
    if (seen.has(site)) return [];
    seen.add(site);
    return [{ link, site }];
  });
}

/**
 * A pick they asked for that the worker did not name, made on what was read (decision STY17, a
 * hotel ask: "Pick one." got "I haven't named a pick" because one hotel's side could not be
 * read). Where the worker set two options or more side by side and named none,
 * and exactly one of them has a finding that stood on something read naming it by code while every
 * other has no finding at all naming it, and each of those others is one their own link carries,
 * the pick is that one, resting on those findings, and the others are said after it as what could
 * not be read. Nothing where both were read (the facts then decide, as before), where nothing was
 * read of either, or where a name is only the worker's. The pick it gives the report still goes
 * through every hold a worker's pick does (`settlePick`); the caller asks it only where the
 * decision layer read clearly that they asked for one option. Pure.
 */
export function pickOnWhatWasRead(input: {
  readonly report: WorkerReport;
  readonly request: string;
  /** The findings that stood, as said. */
  readonly stood: ReadonlySet<string>;
  /** The findings said with their marker, as said. */
  readonly unconfirmed: ReadonlySet<string>;
  readonly evidence: readonly EvidenceItem[];
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
}):
  | { readonly report: WorkerReport; readonly unread: readonly string[] }
  | undefined {
  const { report, request } = input;
  if (report.pick !== undefined || report.ranking !== undefined) {
    return undefined;
  }
  if (!comparedForAPick(report, request)) return undefined;
  const options = [...new Set(optionNames(report))];
  if (options.length < 2) return undefined;
  const asSaid = input.said ?? ((claim: WorkerClaim) => claim.text);
  const byId = new Map(input.evidence.map((item) => [item.id, item]));
  const read = (claim: WorkerClaim) =>
    claim.evidence.some((id) => {
      const item = byId.get(id);
      return item !== undefined && leadTextsOf(item).length > 0;
    });
  const naming = options.map((option) => {
    const places = report.claims.flatMap((claim, at) =>
      namesWholeByCode(option, asSaid(claim), report) ? [at] : []
    );
    const stoodRead = places.filter((at) => {
      const claim = report.claims[at];
      return (
        claim !== undefined && input.stood.has(asSaid(claim)) && read(claim)
      );
    });
    const any = places.filter((at) => {
      const claim = report.claims[at];
      if (claim === undefined) return false;
      const text = asSaid(claim);
      return input.stood.has(text) || input.unconfirmed.has(text);
    });
    return { option, stoodRead, any };
  });
  const readOnes = naming.filter(({ stoodRead }) => stoodRead.length > 0);
  const unread = naming.filter(({ any }) => any.length === 0);
  const [chosen] = readOnes;
  if (
    chosen === undefined ||
    readOnes.length !== 1 ||
    unread.length !== options.length - 1 ||
    !unread.every(({ option }) => carriedByTheirLink(option, request))
  ) {
    return undefined;
  }
  return {
    report: {
      ...report,
      pick: {
        choice: chosen.option,
        reason: chosen.option,
        rests_on: chosen.stoodRead,
      },
    },
    unread: unread.map(({ option }) => option),
  };
}

function settlePick(
  report: WorkerReport,
  ground: (places: readonly number[]) => {
    readonly facts: readonly string[];
    readonly sources: readonly string[];
    readonly doubtedFacts: readonly string[];
    readonly doubtedSources: readonly string[];
    readonly doubts: readonly string[];
    readonly read: readonly string[];
  },
  request: string,
  about?: ReadonlySet<string>
): SettledPick | "unsettled" | undefined {
  const given = report.pick;
  if (given === undefined) return undefined;
  const under = ground(given.rests_on);
  // A choice of theirs, as written or worded otherwise, leans on what the decision layer lends it
  // alone (OWN75, sb-fix-1 F11): no fact names it by code.
  if (choiceOf(given.choice, request) !== undefined) {
    return (
      theirPickOf({ ...report, pick: given }, request, under, about) ??
      "unsettled"
    );
  }
  const { facts, sources, doubtedFacts, doubtedSources, read } = under;
  // Its option is one the facts under it name (CZ5), and any figure in it one a source states. A
  // pick that rests only on unconfirmed facts is still named, with them beside it, marked (ANA1).
  // A fact names it in its own words, never by a link alone (`factNames`, step F's cold check), by
  // the name `pickNameOf` settles (SXS2-P2-3, SXS2-P2-11).
  const named = [...facts, ...doubtedFacts];
  const name =
    named.length === 0
      ? undefined
      : pickNameOf(report, given.choice, named, read, request, about);
  if (
    name === undefined ||
    !statesOnlyWhatStood(name.said, [...sources, ...doubtedSources])
  ) {
    // A choice they set, worded another way, leans on the facts about it alone (OWN75).
    return (
      theirPickOf({ ...report, pick: given }, request, under, about) ??
      "unsettled"
    );
  }
  const choice = name.said;
  const { names, namesCut } = name;
  // Why: the stood facts that name it, in their own words, never the worker's reason (CZ1), each
  // cut to the clauses its sources state, and only where what is kept still names it: a fact cut
  // before its own words name the pick ("Otter Pro costs $16.99 a month, and Fireflies Pro $25",
  // where no page states $25) says nothing of it (step F's cold check, SXSF-16). What is kept is
  // read as written, and said with its unread links as their labels (SXS2-P2-1).
  const reason = facts
    .filter(names)
    .map((fact) => ({ fact, held: heldWrittenOf(fact, sources) }))
    .filter(({ fact, held }) => held !== "" && namesCut(fact, held))
    .map(({ held }) => withUnreadLinksAsLabels(held, sources))
    .join(" ");
  // A stood fact naming it that no clause of holds, whose figures its sources write another way,
  // is said beside it with the marker, never dropped (decision SXS2-P2-2), and, as the reason is,
  // only where the sentence said names it (SXSF-16, SXR2I-1).
  const marked =
    reason === ""
      ? facts
          .filter((fact) => names(fact) && namesCut(fact, firstSentence(fact)))
          .map((fact) => heldMarkedOf(fact, sources))
          .filter((text) => text !== "")
      : [];
  // A pick goes only with its reason (decision SXSY2-8): the stood facts that name it, or, where
  // none of those holds, a fact naming it that nothing read confirmed, said beside it with its
  // marker. "My pick: Fireflies Pro." went with nothing after it in the acceptance run (06,
  // 2026-11-26): a pick nobody can see the reason for is no recommendation, so none is named.
  if (reason === "" && marked.length === 0 && !doubtedFacts.some(names)) {
    return "unsettled";
  }
  // Beside it, only what the decision layer lent it of the facts nothing read could confirm
  // (sb-fix-3, the fifth check's medium): a no binds here as it does for a choice of theirs
  // (`theirPickOf`), so a rival's fact, or one set against the pick, is never said beside it.
  return {
    choice,
    reason: reason === "" ? undefined : reason,
    facts: facts.filter(names),
    doubts: [
      ...marked,
      ...doubtedFacts
        .filter(names)
        .map(firstSentence)
        .filter((text) => text !== ""),
    ],
  };
}

function settleTable(
  report: WorkerReport,
  /** What a row's claim was read from, where it stood on something read. */
  sourcesOf: (claim: WorkerClaim) => readonly string[] | undefined,
  asSaid: (claim: WorkerClaim) => string,
  choice: string | undefined,
  /** The decision layer's clear yeses, a row's by `rowKey`. */
  about: ReadonlySet<string> | undefined
):
  | { readonly table: SettledTable; readonly claims: readonly WorkerClaim[] }
  | undefined {
  const compared = report.compared;
  if (compared === undefined) return undefined;
  const width = compared.columns.length;
  const others = optionNames(report);
  // A row stands where its claim does and names its option, and where the decision layer read
  // clearly that its claim is about that very option and its cells state what the claim says of
  // that option (sb-fix-3, the fifth check's high, `question/lead.row-about-option`): "Plan B costs $20 a
  // month, twice what Plan A offers" gives Plan A's row no price, and "C++ developers earn
  // US$150,000" gives C's none. Code only refuses. A cell with a figure its source does not
  // state, such as a total the worker added up, is left blank: nobody's page states it (RPK3).
  const kept = compared.rows.flatMap(({ cells, claim: place }) => {
    const claim = report.claims[place];
    const sources = claim === undefined ? undefined : sourcesOf(claim);
    if (claim === undefined || sources === undefined) return [];
    const [name] = cells;
    if (name === undefined || !namedIn(name, [asSaid(claim)], others)) {
      return [];
    }
    const shown = shownCellsOf(cells, width, sources);
    if (about?.has(rowKey(name, shown, [asSaid(claim)])) !== true) return [];
    return shown.slice(1).some((cell) => cell !== "") ? [{ shown, claim }] : [];
  });
  if (kept.length < 2) return undefined;
  const rows = kept.map(({ shown }) => shown);
  return {
    table: {
      columns: compared.columns,
      rows,
      pickRow:
        choice === undefined ? undefined : pickRowOf(rows, choice, others),
    },
    claims: [...new Set(kept.map(({ claim }) => claim))],
  };
}

/**
 * A table row's cells as code would show them (RPK3): its name, then each cell whose figures its
 * sources state, any other blank. What the decision layer is asked about a row, and what it says.
 * A cell's figure is held by code alone, so the basis written past its clause must be its
 * source's too (OWN216, OWN236): "$20 a month, billed monthly" never stands on "billed annually".
 */
function shownCellsOf(
  cells: readonly string[],
  width: number,
  sources: readonly string[]
): readonly string[] {
  return Array.from({ length: width }, (_, at) => {
    const cell = cells[at] ?? "";
    return at === 0 || statesOnlyWhatStood(cell, sources, { basis: true })
      ? cell
      : "";
  });
}

/**
 * The row of the pick (CY1): the one whose name is the pick's words, or else the one row whose name
 * and the pick's give each other as a name. Two such rows mark none, never a guess.
 */
function pickRowOf(
  rows: readonly (readonly string[])[],
  choice: string,
  others: readonly string[]
) {
  const chosen = tokensOf(choice).join(" ");
  const names = rows.map(([name]) => name ?? "");
  const same = names.findIndex((name) => tokensOf(name).join(" ") === chosen);
  if (same >= 0) return same;
  const near = names.flatMap((name, at) =>
    name !== "" &&
    (namedIn(name, [choice], others) || namedIn(choice, [name], others))
      ? [at]
      : []
  );
  return near.length === 1 ? near[0] : undefined;
}

/** The fixed words a lead is said in, from the copy. */
export interface LeadWords {
  readonly pickLead: string;
  readonly pickDoubt: string;
  readonly pickUnsettled: string;
  /** What a pick holds only under, a stood fact in its own words (DDD5); left out, unsaid. */
  readonly pickCondition?: string | undefined;
  /** A comparison none of what was read could call (DDD6); left out, `pickUnsettled`. */
  readonly pickNoCall?: string | undefined;
  /** That the things compared were ours (DDD1, CNX6); left out, unsaid. */
  readonly pickDerived?: string | undefined;
  /** A pick made on one option's read alone, `{{choice}}` and `{{options}}` (STY17); left out, `pickLead`. */
  readonly pickUnread?: string | undefined;
  /** The next thing we can do, after no pick where one was asked (STY17); left out, unsaid. */
  readonly pickUnsettledNext?: string | undefined;
  readonly partNotFound: string;
  /** A part's answer that rests only on unconfirmed facts, with its marker (ANA1). */
  readonly partDoubt: string;
  /** A part's answer that is the worker's own suggestion, said as one (SXS2-P2-6). */
  readonly partAdvice: string;
  /** A ranking's lines (OWN4): its heading, an item, a doubted item, a row's item, the skip, the caveat. */
  readonly rankingLead: string;
  readonly rankingItem: string;
  readonly rankingItemDoubt: string;
  readonly rankingRow: string;
  readonly rankingSkip: string;
  readonly rankingSkipDoubt: string;
  readonly caveatLine: string;
  /** A plan of ours (OWN46, OWN48): its recommendation, said as ours once; its steps, numbered. */
  readonly planLead: string;
  readonly planSteps: string;
  readonly planStep: string;
  /** Said once ahead of several suggestions, in place of a label on each (OWN48). */
  readonly adviceLead: string;
}

function filled(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** A table as short lines for a page or a file, the option first: "• Name · $50 · 3 days". */
export function tableLines(table: SettledTable) {
  return table.rows.map((row) => `• ${row.filter(Boolean).join(" · ")}`);
}

/**
 * A table's rows where they stand as a lead or a summary (PBU9): only those that say something, so
 * no lead line, caption or answer's lead says "• Freshsales · Not found", as the live private
 * copies of 2026-12-10 did under their titles. Where none says something, none.
 */
export function saidRows(table: SettledTable) {
  const nothing = new Set(table.saysNothing ?? []);
  return table.rows.filter((_, at) => !nothing.has(at));
}

/** A table's rows that say something as short lines (`saidRows`), for a lead or a summary. */
export function saidTableLines(table: SettledTable) {
  return tableLines({ ...table, rows: saidRows(table) });
}

/**
 * A ranking's lines (OWN4): its heading and each item numbered, best first, then what to skip and
 * the one caveat, each apart so a full answer can place them in its own order. None stood for a
 * fact: the order and the reasons are a judgment, said as ours.
 */
export function rankingLines(ranking: SettledRanking, words: LeadWords) {
  const items = ranking.items.map((item, at) => {
    const n = String(at + 1);
    if (item.line !== undefined) {
      return filled(words.rankingRow, {
        n,
        line: item.line,
        reason: item.reason ?? "",
      }).trim();
    }
    return filled(
      item.doubted === true ? words.rankingItemDoubt : words.rankingItem,
      { n, option: item.option ?? "", reason: item.reason ?? "" }
    );
  });
  return {
    lead: [words.rankingLead, ...items],
    skip:
      ranking.skip === undefined
        ? undefined
        : filled(
            ranking.skip.doubted === true
              ? words.rankingSkipDoubt
              : words.rankingSkip,
            {
              option: ranking.skip.option,
              reason: ranking.skip.reason,
            }
          ),
    caveat:
      ranking.caveat === undefined
        ? undefined
        : filled(words.caveatLine, { caveat: ranking.caveat }),
  };
}

/**
 * The pick's lines as every form says them (decision CNX2): the pick with its reason and what it
 * turns on (DDD5), or that none can be called (DDD6) or none is named, then the doubt under it. The
 * message, the page, the PDF and the document owed to a decide ask each take them from here, so no
 * form can drop the condition or the no-call line another says.
 */
export function pickLines(lead: SettledLead, words: LeadWords) {
  return pickEntries(lead, words).map(({ line }) => line);
}

/**
 * That the things a comparison was checked on were ours, since they named none (DDD1), as every
 * form says it once (CNX6): where no scope message went, nothing else tells them. Said only over
 * what was compared, a table or a pick's reason (PBU11): with neither, as where no table is drawn
 * (PBU6, CMD1) and the pick was held, "so I compared them on ..." would stand over nothing shown.
 */
export function derivedLine(lead: SettledLead, words: LeadWords) {
  const compared =
    lead.table !== undefined ||
    (lead.pick !== undefined &&
      lead.pick !== "unsettled" &&
      lead.pick.reason !== undefined);
  return lead.derived === true && compared ? words.pickDerived : undefined;
}

function pickEntries(lead: SettledLead, words: LeadWords) {
  return lead.pick === undefined
    ? []
    : lead.pick === "unsettled"
      ? [
          {
            line: [
              lead.noCall === true
                ? (words.pickNoCall ?? words.pickUnsettled)
                : words.pickUnsettled,
              lead.pickDemanded === true ? (words.pickUnsettledNext ?? "") : "",
            ]
              .filter(Boolean)
              .join(" "),
            stood: false,
          },
        ]
      : [
          {
            line: [
              // A pick made on one option's read alone says so in its first words, which a
              // message cut to the founders' shape keeps (STY17).
              lead.pick.unread !== undefined &&
              lead.pick.unread.length > 0 &&
              words.pickUnread !== undefined
                ? filled(words.pickUnread, {
                    options: lead.pick.unread.join(" or "),
                    choice: lead.pick.choice,
                  })
                : filled(words.pickLead, { choice: lead.pick.choice }),
              lead.pick.reason ?? "",
              lead.pick.condition === undefined ||
              words.pickCondition === undefined
                ? ""
                : filled(words.pickCondition, {
                    condition: lead.pick.condition,
                  }),
            ]
              .filter(Boolean)
              .join(" "),
            stood: lead.pick.reason !== undefined,
          },
          ...(lead.pick.doubts.length === 0
            ? []
            : [
                {
                  line: filled(words.pickDoubt, {
                    // Each doubt is said as its own sentence, then the marker once (ANA1): never
                    // a list joined by semicolons under a heading.
                    doubt: lead.pick.doubts
                      .map((doubt) =>
                        /[.!?]$/u.test(doubt) ? doubt : `${doubt}.`
                      )
                      .join(" "),
                  }),
                  stood: false,
                },
              ]),
        ];
}

/**
 * The lead's lines, each with whether it rests only on facts that stood (ANA1): the pick's line
 * where its reason was said, since that reason is the words of facts that stood and name it (CZ1),
 * and each part answered from facts that stood. A pick's line with no reason may name an option
 * only facts nothing read confirmed give, and a doubt, a part said with its marker, a part not
 * found or that no pick is named stood for nothing.
 */
function leadEntries(lead: SettledLead, words: LeadWords) {
  const said = derivedLine(lead, words);
  const pick = [
    ...pickEntries(lead, words),
    ...(said === undefined ? [] : [{ line: said, stood: false }]),
  ];
  // A judgment is said as ours once (decision OWN48, the cofounder's test of 2026-11-30, where
  // every part carried "(my suggestion)"): by the plan's recommendation where one stood, else by
  // one line ahead of the first of several suggestions; one suggestion alone keeps its own label.
  const recommended = lead.plan?.recommendation;
  const suggestions = (lead.parts ?? []).filter(
    ({ advice, answer }) => advice === true && answer !== undefined
  ).length;
  const saidOnce = recommended !== undefined || suggestions >= 2;
  const firstSuggestion =
    recommended === undefined && suggestions >= 2
      ? (lead.parts ?? []).findIndex(
          ({ advice, answer }) => advice === true && answer !== undefined
        )
      : -1;
  // A part as asked is often a question, and "Which one?: ..." reads as a slip (CL3).
  const parts = (lead.parts ?? []).flatMap(
    ({ asked, answer, doubted, advice }, at) => {
      const heading = asked.replace(/[\s?:？：]+$/u, "");
      // A suggestion stands for nothing: its figures are the facts', said where those stand (CZ1).
      const entry =
        answer === undefined
          ? {
              line: filled(words.partNotFound, { part: heading }),
              stood: false,
            }
          : advice === true
            ? {
                line: saidOnce
                  ? `${heading}: ${answer}`
                  : filled(words.partAdvice, { part: heading, answer }),
                stood: false,
              }
            : doubted === true
              ? {
                  line: filled(words.partDoubt, { part: heading, answer }),
                  stood: false,
                }
              : { line: `${heading}: ${answer}`, stood: true };
      return at === firstSuggestion
        ? [{ line: words.adviceLead, stood: false }, entry]
        : [entry];
    }
  );
  // A plan of ours stands for no fact: its recommendation leads the parts, its steps end them.
  const planLead =
    recommended === undefined
      ? []
      : [
          {
            line: filled(words.planLead, { recommendation: recommended }),
            stood: false,
          },
        ];
  const steps = lead.plan?.steps ?? [];
  const planSteps =
    steps.length === 0
      ? []
      : [
          words.planSteps,
          ...steps.map((step, at) =>
            filled(words.planStep, { n: String(at + 1), step })
          ),
        ].map((line) => ({ line, stood: false }));
  // A ranking that stands leads, in its own order, with what to skip and the one caveat (OWN4).
  const ranked =
    lead.ranking === undefined ? undefined : rankingLines(lead.ranking, words);
  const ranking =
    ranked === undefined
      ? []
      : [
          ...ranked.lead,
          ...(ranked.skip === undefined ? [] : [ranked.skip]),
          ...(ranked.caveat === undefined ? [] : [ranked.caveat]),
        ].map((line) => ({ line, stood: false }));
  // Each option's price or the one line that it has none (STY3), right after the pick.
  const prices = (lead.prices ?? []).map((line) => ({ line, stood: false }));
  // What they asked us to write leads, each piece under the form they asked for, then what backs
  // the piece (RSA107). Work of ours, so it stands for no fact.
  const written = (lead.written ?? []).flatMap(({ asked, lines }) =>
    [`${asked}:`, ...lines].map((line) => ({ line, stood: false }))
  );
  return [
    ...written,
    ...ranking,
    ...pick,
    ...prices,
    ...planLead,
    ...parts,
    ...planSteps,
  ];
}

/** How many lines a lead's plan ends on as numbered steps: the last of them leave first (OWN46). */
export function planStepCount(lead: SettledLead | undefined) {
  return lead?.plan?.steps?.length ?? 0;
}

/**
 * The lead as the lines a person reads first, the same in the message and on the page: the pick
 * and why, the one doubt under it, then each part's answer or that it was not found.
 */
export function leadLines(lead: SettledLead, words: LeadWords) {
  return leadEntries(lead, words).map(({ line }) => line);
}

/**
 * Whether a table rests on a fact nothing read could confirm that the lead's own lines do not say
 * with its marker (ANA1, JC1): a fact beside the pick, or in a part answered from unconfirmed
 * facts, carries the marker there, and the table is marked once after it for any other. A table
 * row on a different unconfirmed fact than the pick's own went with no marker at all (the j1 cold
 * check's C1).
 */
export function tableDoubtedPastLead(lead: SettledLead | undefined) {
  if (lead === undefined) return false;
  const pick = lead.pick;
  const saidMarked = [
    ...(pick === undefined || pick === "unsettled" ? [] : pick.doubts),
    ...(lead.parts ?? []).flatMap(({ answer, doubted }) =>
      doubted === true && answer !== undefined ? [answer] : []
    ),
  ];
  return (lead.tableDoubts ?? []).some(
    (doubt) => !saidMarked.some((line) => line.includes(doubt))
  );
}

/**
 * One lead for a job of several workers: a pick only where one worker gave it, or all gave the same
 * option, so two parts that each picked their own never lead with either (RPK5).
 */
export function leadOfJob(
  leads: readonly (SettledLead | undefined)[]
): SettledLead | undefined {
  const given = leads.filter((lead) => lead !== undefined);
  if (given.length === 0) return undefined;
  if (given.length === 1) return given[0];
  const picks = given.flatMap((lead) =>
    lead.pick === undefined ? [] : [lead.pick]
  );
  const choices = new Set(
    picks.map((pick) =>
      pick === "unsettled" ? "" : tokensOf(pick.choice).join(" ")
    )
  );
  const pick = choices.size === 1 ? picks[0] : undefined;
  // A worker's pick held unsaid holds the words of the whole job (SXS2-P2-12).
  const pickHeld = given.some((lead) => lead.pickHeld === true);
  const parts = given.flatMap((lead) => lead.parts ?? []);
  const tables = given.flatMap((lead) =>
    lead.table ? [{ table: lead.table, doubts: lead.tableDoubts }] : []
  );
  // Each worker's price lines, once each (STY3).
  const prices = [...new Set(given.flatMap((lead) => lead.prices ?? []))];
  // One worker's options are the job's; two workers' are never merged into one (STY4).
  const weighed = given.flatMap((lead) =>
    lead.options === undefined ? [] : [lead.options]
  );
  if (
    pick === undefined &&
    !pickHeld &&
    parts.length === 0 &&
    prices.length === 0 &&
    tables.length !== 1 &&
    !given.some((lead) => lead.ranking !== undefined) &&
    !given.some((lead) => lead.plan !== undefined) &&
    !given.some((lead) => lead.written !== undefined)
  ) {
    return undefined;
  }
  const [only] = tables.length === 1 ? tables : [];
  // One worker's ranking leads the job; two workers' orders are never merged into one (OWN4).
  const rankings = given.flatMap((lead) =>
    lead.ranking === undefined ? [] : [lead.ranking]
  );
  const ranking = rankings.length === 1 ? rankings[0] : undefined;
  // One worker's plan is the job's; two workers' plans are never merged into one (OWN46).
  const plans = given.flatMap((lead) =>
    lead.plan === undefined ? [] : [lead.plan]
  );
  const plan = plans.length === 1 ? plans[0] : undefined;
  // What each worker wrote for them is the job's, every piece, in the workers' order (RSA107).
  const written = given.flatMap((lead) => lead.written ?? []);
  return {
    written: written.length === 0 ? undefined : written,
    pick: ranking === undefined ? pick : undefined,
    pickHeld: pickHeld ? true : undefined,
    parts: parts.length === 0 ? undefined : parts,
    table: only?.table,
    tableDoubts: only?.doubts,
    ranking,
    plan,
    prices: prices.length === 0 ? undefined : prices,
    options: weighed.length === 1 ? weighed[0] : undefined,
  };
}

/**
 * A lead's tables as short lines, each under what it compares where it says (SXSY2-7): a file that
 * holds every table holds every one of them, under its own item, and a message that says a table
 * says every one, never the first item's alone (CNX5). They stand as a lead, so only the rows that
 * say something are said (`saidRows`, PBU9).
 */
export function everyTableLines(lead: SettledLead) {
  const tables = [
    ...(lead.table === undefined ? [] : [lead.table]),
    ...(lead.moreTables ?? []),
  ];
  const lines: string[] = [];
  for (const table of tables) {
    // Only rows that say something (PBU9): a caption over none is not said either.
    const said = saidTableLines(table);
    if (said.length === 0) continue;
    // Its headings after the caption where a row holds several values, so each can be told apart.
    const headings = table.columns.slice(1);
    if (table.caption !== undefined && tables.length >= 2) {
      lines.push(
        headings.length < 2
          ? `${table.caption}:`
          : `${table.caption} (${headings.join(" · ")}):`
      );
    }
    lines.push(...said);
  }
  return lines;
}

/** A job's lead as the lines its message and its file lead with, the tables' rows last. */
export function jobLeadLines(
  leads: readonly (SettledLead | undefined)[],
  words: LeadWords
): readonly string[] {
  const lead = leadOfJob(leads);
  if (lead === undefined) return [];
  return [...leadLines(lead, words), ...everyTableLines(lead)];
}

/**
 * A job's lead for its message (CY4): the lead's own lines (`leadLines`), with `besidePick` right
 * under the pick's line, ahead of the facts under it that did not stand, or under the line that no
 * pick is named. What could not be confirmed of their ask (a restaurant's allergy policy) is then
 * never put behind "Want the rest?" by the pick's own doubts, nor left to a file. `placed` says
 * whether those lines went in. The table's rows stay on the page and in the file: in the message
 * the facts they stand on are said in sentences after the lead (decision SXS1-4). As "• Fireflies
 * Pro · Enterprise required for auto-delete" they were fragments with no sentence, and the acceptance
 * run's research answer (06, 2026-11-26) was a pick and two of them.
 *
 * `stood` is the lines that rest only on facts that stood (`leadEntries`), the only ones whose
 * figures words composed after the lead may give again (SXS1-10): never the doubt beside the pick,
 * a part said with its marker, or `besidePick`. Every line counted, and "Little Harvest costs A$54
 * a week" went out unmarked after the marked line that said nothing read confirmed A$54 (the step's
 * cold check).
 *
 * `named` says whether those lines name a pick, so words composed after them are told their pick
 * is said only where it is: after a lead that names none, "Their pick is said just before this"
 * had a composer back a pick nobody named (the y2 fold-in).
 */
export function jobLeadForMessage(
  leads: readonly (SettledLead | undefined)[],
  words: LeadWords,
  besidePick: readonly string[]
) {
  const job = leadOfJob(leads);
  const entries = job === undefined ? [] : leadEntries(job, words);
  const lines = entries.map(({ line }) => line);
  const stood = entries.flatMap(({ line, stood: held }) =>
    held ? [line] : []
  );
  const pick = job?.pick;
  const named = pick !== undefined && pick !== "unsettled";
  // A pick held unsaid: the words after the lead name none either (SXS2-P2-12).
  const pickHeld = job?.pickHeld === true;
  if (pick === undefined || besidePick.length === 0 || lines.length === 0) {
    return { lines, placed: false, stood, named, pickHeld };
  }
  // The pick, or that none is named, is the lead's first line, as `leadLines` writes it.
  const [first = "", ...rest] = lines;
  return {
    lines: [first, ...besidePick, ...rest],
    placed: true,
    stood,
    named,
    pickHeld,
  };
}

/**
 * The pairs the decision layer is asked about (decisions OWN74, OWN95, sb-fix-2), each keyed as
 * `settleLead` will read them by: for each ranked item and the pick (to choose) and the skip (to
 * set aside), first, for a choice of theirs said shortened, whether the worker's words give that
 * very choice plainly (`asks: "choice"`, keyed by `choiceKey`, the option's words as `fact`); and
 * then every fact under it that mentions none of its rivals, a choice of theirs and an option of
 * the worker's own alike (the founder's F14 ruling for every option: code only refuses), keyed by
 * `aboutKey` with the side it is asked for and both forms of the option, as said and as the
 * worker wrote it. Each pair once, choices first, then the facts that mention their option before
 * those that do not, so the bound on pairs keeps the likeliest.
 */
export function factsToAskAbout(input: {
  readonly report: WorkerReport;
  readonly request: string;
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
  /**
   * The job's evidence: a table's row is asked about with the cells code would show, each blank
   * that its sources do not state (`shownCellsOf`), so a total the worker added never costs the
   * row its true cells.
   */
  readonly evidence?: readonly EvidenceItem[] | undefined;
}): readonly LeadPair[] {
  const { report, request } = input;
  const asSaid = input.said ?? ((claim: WorkerClaim) => claim.text);
  const others = optionNames(report);
  const factsAt = (places: readonly number[]) =>
    places.flatMap((place) => {
      const claim = report.claims[place];
      const text = claim === undefined ? "" : asSaid(claim);
      return text === "" ? [] : [text];
    });
  const ranked = report.ranking;
  const weighed = [
    ...(ranked?.items ?? []).flatMap(({ option }) =>
      option === undefined ? [] : [option]
    ),
    ...(ranked?.skip === undefined ? [] : [ranked.skip.option]),
    ...others,
  ];
  const options: {
    readonly option: string;
    readonly rests_on: readonly number[];
    readonly rivals: readonly string[];
    readonly side: LeadSide;
  }[] = [
    ...(ranked?.items ?? []).flatMap(({ option, rests_on }) =>
      option === undefined
        ? []
        : [{ option, rests_on, rivals: weighed, side: "choose" as const }]
    ),
    ...(ranked?.skip === undefined
      ? []
      : [
          {
            option: ranked.skip.option,
            rests_on: ranked.skip.rests_on,
            rivals: weighed,
            side: "set_aside" as const,
          },
        ]),
    ...(ranked === undefined && report.pick !== undefined
      ? [
          {
            option: report.pick.choice,
            rests_on: report.pick.rests_on,
            rivals: others,
            side: "choose" as const,
          },
        ]
      : []),
  ];
  const seen = new Set<string>();
  const once = (key: string) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const choices = options.flatMap(({ option }) => {
    const choice = choiceOf(option, request);
    return choice?.shortened === true && once(choiceKey(choice.said, option))
      ? [
          {
            asks: "choice" as const,
            option: choice.said,
            fact: option,
            written: option,
            side: "choose" as const,
          },
        ]
      : [];
  });
  const facts = options.flatMap(({ option, rests_on, rivals, side }) => {
    const choice = choiceOf(option, request);
    const said = choice?.said ?? option;
    const clear =
      choice === undefined
        ? factsAt(rests_on).filter(
            (fact) =>
              !theirRivals(option, request).some((rival) =>
                mentionsOutside(rival, fact, [option])
              )
          )
        : askedOf({
            choice,
            side,
            option,
            facts: factsAt(rests_on),
            request,
            others,
            weighed: rivals,
          });
    return clear.flatMap((fact) =>
      once(aboutKey(said, fact, side, option))
        ? [
            {
              asks: "fact" as const,
              option: said,
              fact,
              written: option,
              side,
            },
          ]
        : []
    );
  });
  const mentioned = (pair: (typeof facts)[number]) =>
    mentions(pair.option, pair.fact) || mentions(pair.written, pair.fact);
  // Each row of the worker's comparison that code does not refuse, with its cells beside its
  // claim (sb-fix-3, the fifth check's high): the row stands only on the decision layer's yes.
  const byId = new Map((input.evidence ?? []).map((item) => [item.id, item]));
  const width = report.compared?.columns.length ?? 0;
  const rows = (report.compared?.rows ?? []).flatMap(
    ({ cells: written, claim: at }) => {
      const claim = report.claims[at];
      const [name] = written;
      if (claim === undefined || name === undefined) return [];
      const fact = asSaid(claim);
      if (fact === "" || !namedIn(name, [fact], others)) return [];
      const cells =
        input.evidence === undefined
          ? written
          : shownCellsOf(written, width, [
              request,
              ...claim.evidence.flatMap((id) => {
                const item = byId.get(id);
                return item === undefined ? [] : leadTextsOf(item);
              }),
            ]);
      return once(rowKey(name, cells, [fact]))
        ? [
            {
              asks: "row" as const,
              option: name,
              fact,
              written: name,
              side: "choose" as const,
              cells,
              facts: [fact],
            },
          ]
        : [];
    }
  );
  return [
    ...choices,
    ...facts.filter(mentioned),
    ...rows,
    ...facts.filter((pair) => !mentioned(pair)),
  ];
}

/** One question of a lead for the decision layer, keyed as `settleLead` reads its answers. */
export interface LeadPair {
  /**
   * `choice`: whether the worker's words give a choice of theirs said shortened (`choiceKey`).
   * `fact`: whether a fact is about an option and speaks for its side (`aboutKey`). `row`: whether
   * a table's row's claim is about its option and its cells state what the claim says of it
   * (`rowKey`, sb-fix-3). `item`: whether a cell of an option's worker's row states what its item
   * asks of that option (`itemKey` in `core/research/grid/rows.ts`, PBU4).
   */
  readonly asks: "choice" | "fact" | "row" | "item";
  readonly option: string;
  readonly fact: string;
  /** The worker's option as written, where it is said otherwise ("Yes" for "Yes, go premium"). */
  readonly written: string;
  readonly side: LeadSide;
  /** A row's cells as the worker wrote them, the option's name first. */
  readonly cells?: readonly string[] | undefined;
  /** A row's facts, where it rests on more than one: `fact` is then their words together. */
  readonly facts?: readonly string[] | undefined;
  /** For `item`: the item's name as the plan holds it; `fact` is then the cell shown under it. */
  readonly item?: string | undefined;
  /**
   * A row of one fact said whole as its one cell (CMD5): read in calls of its own, apart from the
   * worker's own rows, whose joined cells drew its readings under the line (PBU5).
   */
  readonly alone?: true | undefined;
}
