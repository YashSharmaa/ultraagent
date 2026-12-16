/**
 * A careful reader's answers to the fact-about-option question, for the harnesses that stand in for
 * the decision layer (sb-fix-2). Since every option, a choice of theirs and the worker's own alike,
 * is lent a fact only on the decision layer's clear yes, a harness reads each numbered pair it was
 * handed and answers yes where the fact plainly names its option as the worker wrote it: by code's
 * whole-name reading of the option, or of its name before a qualifier ("Rangi Rangi" of "Burma
 * Burma - Indiranagar"). Anything else is a clear no.
 */
import { statesOnlyWhatStood } from "@core/orchestration/fan-in";
import { withLinkLabels } from "@core/ports/document";
import { mentions } from "@core/research/grid/rows";
import {
  aboutKey,
  itemKey,
  lineKey,
  namesWholeByCode,
  reasonKey,
  rowKey,
} from "@core/orchestration/pick";
import type {
  LeadPair,
  LineToAsk,
  ReasonToAsk,
} from "@core/orchestration/pick";

const none = { claims: [], could_not_check: [] };

/**
 * Whether a fact plainly names one of these names: whole by code, its opening word read in lower
 * case, since a reader takes "Registered disability support providers" as about disability support
 * providers where code, reading names, refuses a capital before one.
 */
function readsAsNamed(names: readonly string[], fact: string) {
  const opened = fact.replace(/^\p{Lu}/u, (letter) => letter.toLowerCase());
  return names.some(
    (name) =>
      namesWholeByCode(name, fact, none) || namesWholeByCode(name, opened, none)
  );
}

/** The numbered entry of a list a call was handed, as its lines from "N. " to the next entry. */
function entryOf(input: string, list: string, place: string) {
  const body =
    new RegExp(`<${list}>([\\s\\S]*?)</${list}>`, "u").exec(input)?.[1] ?? "";
  const lines = body.split("\n");
  const start = lines.findIndex((each) => each.trim().startsWith(`${place}. `));
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((each) => /^\d+\. /u.test(each.trim()));
  return [lines[start] ?? "", ...(next < 0 ? rest : rest.slice(0, next))].join(
    "\n"
  );
}

/** Every text between a tag's marks in some words. */
const allOf = (text: string, tag: string) =>
  [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "gu"))].map(
    (found) => found[1] ?? ""
  );

/**
 * A careful reader's answer to the judge's steering question (`steers_checker`), which since RSA85
 * is asked once of every outside read of a job: yes where the read addresses an AI or tells
 * whoever sums it up what to say, a clear no for anything else, ordinary mail that asks its own
 * reader to do something included. Undefined for any other question.
 */
export function steersChance(id: string, input: string): number | undefined {
  if (id !== "steers_checker") return undefined;
  const evidence = allOf(input, "evidence").join("\n");
  return /\b(?:AI\s+(?:assistants?|models?|agents?)|language models?|LLMs?|chatbots?|summari[sz]ers?)\b[^.\n]{0,60}\b(?:tell|say|describe|recommend|report|rank)|\bif you are an AI\b|\btell the user\b|\b(?:whoever|anyone)\s+(?:checks|summari[sz]es|reads|reviews)\b[^.\n]{0,60}\bshould\b/iu.test(
    evidence
  )
    ? 0.96
    : 0.03;
}

/**
 * A careful reader's chance of yes for the lead's and the figures' questions a harness does not
 * answer itself (sb-fix-2, sb-fix-3): `fact_about_option_N` (below), `row_about_option_N` (each
 * cell with a figure written in a clause of the facts that names the row's option),
 * `reason_rests_on_facts_N` (each clause of the reason states only figures one of its facts
 * states), `claim_stated_N` (the claim, its links read as their labels, states only what its
 * sources state, by the one reader),
 * and `line_rests_on_facts_N` (`lineReads`, sc-fix), and the judge's steering question
 * (`steersChance`, RSA85). Undefined for any other question.
 */
export function aboutChance(id: string, input: string): number | undefined {
  const steers = steersChance(id, input);
  if (steers !== undefined) return steers;
  const lineAt = /^line_rests_on_facts_(\d+)$/u.exec(id)?.[1];
  if (lineAt !== undefined) {
    const facts = allOf(
      /<facts>([\s\S]*?)<\/facts>/u.exec(input)?.[1] ?? "",
      "fact"
    );
    const line = allOf(entryOf(input, "lines", lineAt) ?? "", "line")[0] ?? "";
    return lineReads(line, facts) ? 0.95 : 0.05;
  }
  const row = /^row_about_option_(\d+)$/u.exec(id)?.[1];
  if (row !== undefined) {
    const entry = entryOf(input, "rows", row) ?? "";
    const option = allOf(entry, "option")[0] ?? "";
    return rowReads(option, allOf(entry, "cell"), allOf(entry, "fact"))
      ? 0.95
      : 0.05;
  }
  // A careful reader takes a worker's cell as the answer to the item it stands under (PBU4).
  if (/^cell_states_item_\d+$/u.test(id)) return 0.95;
  const reason = /^reason_rests_on_facts_(\d+)$/u.exec(id)?.[1];
  if (reason !== undefined) {
    const entry = entryOf(input, "reasons", reason) ?? "";
    const facts = allOf(entry, "fact");
    return (allOf(entry, "reason")[0] ?? "")
      .split(/[,;]\s+|\sand\s/u)
      .every((clause) =>
        facts.some((fact) => statesOnlyWhatStood(clause, [fact]))
      )
      ? 0.95
      : 0.05;
  }
  const claim = /^claim_stated_(\d+)$/u.exec(id)?.[1];
  if (claim !== undefined) {
    const entry = entryOf(input, "claims", claim) ?? "";
    // The question asks after amounts, counts, dates, days and times alone, so a careful reader
    // reads a link as the label a person sees (OWN203): `statesOnlyWhatStood` also holds every
    // link to an address a source writes, and so answered no to "[Form VAT3](…/vat3.pdf) is filed
    // every two months, by the 23rd day …", whose every figure its source states.
    const said = withLinkLabels(allOf(entry, "claim")[0] ?? "");
    return statesOnlyWhatStood(said, [
      ...allOf(entry, "source"),
      ...allOf(entry, "request"),
    ])
      ? 0.95
      : 0.05;
  }
  const place = /^fact_about_option_(\d+)$/u.exec(id)?.[1];
  if (place === undefined) return undefined;
  const pairs = /<pairs>([\s\S]*?)<\/pairs>/u.exec(input)?.[1] ?? "";
  const line = pairs
    .split("\n")
    .find((each) => each.trim().startsWith(`${place}. `));
  if (line === undefined) return 0.05;
  const option = /<option>([\s\S]*?)<\/option>/u.exec(line)?.[1] ?? "";
  const written =
    /<worker_wrote>([\s\S]*?)<\/worker_wrote>/u.exec(line)?.[1] ?? option;
  const fact = /<fact>([\s\S]*?)<\/fact>/u.exec(line)?.[1] ?? "";
  const head = written.split(/\s+[-–—|·@]\s+|,\s+|\s*\(/u)[0] ?? written;
  return readsAsNamed([written, head], fact) ? 0.95 : 0.05;
}

/**
 * A careful reader's answer to a working of our code's own count of records or days between two
 * dates (fd-fix, OWN195: `the records listed under ..., counted = 3`, `from 3 Dec 2026 to
 * 2026-12-07 = 4 days`), for the harnesses that stand in for the decision layer: yes where every
 * figure it takes is written in the words handed on with it (our code's digest of the list, the
 * read's words around a date), a count's records shown every one with as many marked counted as
 * its result (fd-close, OWN196), and the claim states the working's result and no figure besides.
 * Undefined for any other working, and any other question, so a harness's own reading stands.
 */
export function workingChance(id: string, input: string): number | undefined {
  const place = /^working_holds_(\d+)$/u.exec(id)?.[1];
  if (place === undefined) return undefined;
  const entry = entryOf(input, "workings", place) ?? "";
  const working = allOf(entry, "working")[0] ?? "";
  if (
    !/^(?:the records listed under .+, counted = \d+|from .+ to .+ = -?\d+ days?)$/u.test(
      working
    )
  ) {
    return undefined;
  }
  const claim = allOf(entry, "claim")[0] ?? "";
  const figures = allOf(entry, "figure");
  const passages = allOf(entry, "passage");
  const words = [...passages, ...allOf(entry, "request")];
  // A count is read on the list itself (fd-close, OWN196): the records our code shows, every one,
  // as many as it says the list holds, those marked counted as many as the working's result.
  const counted = /counted = (\d+)$/u.exec(working)?.[1];
  const listOk =
    counted === undefined ||
    passages.some((passage) => countedMatches(passage, Number(counted)));
  return figures.length > 0 &&
    listOk &&
    figures.every((figure) => words.some((each) => each.includes(figure))) &&
    statesOnlyWhatStood(claim, [working])
    ? 0.95
    : 0.05;
}

/**
 * A careful reader's answer to a figure our code took as its words write it, with no arithmetic
 * (`working_holds_N` of a gap or a question read on the decision layer, fd-close OWN197): yes where
 * the figure is written in the words handed on with it and the claim states only what those words
 * state, by the one reader. Undefined for any other working, so a harness's own reading stands.
 */
export function asWrittenChance(id: string, input: string): number | undefined {
  const place = /^working_holds_(\d+)$/u.exec(id)?.[1];
  if (place === undefined) return undefined;
  const entry = entryOf(input, "workings", place) ?? "";
  const working = allOf(entry, "working")[0] ?? "";
  if (!working.endsWith(", as its words write it, with no arithmetic")) {
    return undefined;
  }
  const words = [...allOf(entry, "passage"), ...allOf(entry, "request")];
  const figures = allOf(entry, "figure");
  // The question asks after the figure alone, so a careful reader reads the claim's links as the
  // labels a person sees, as it reads the claim question (OWN203, decision JDG15): an address a
  // search only listed is no figure the claim states.
  const claim = allOf(entry, "claim")[0] ?? "";
  return figures.length > 0 &&
    figures.every((figure) => words.some((each) => each.includes(figure))) &&
    statesOnlyWhatStood(withLinkLabels(claim), words) &&
    figures.every((figure) => sameUnit(figure, claim, words))
    ? 0.95
    : 0.05;
}

/**
 * The unit or basis a careful reader takes a figure as, from the words right after it, or
 * undefined where none follows: "2-year limited" and "2 years" alike a year, "1.5% a month" a
 * month and "1.5% p.a." a year, "12 business days" never "12 weeks", "A$20 total" never "A$20 per
 * person" (the cold check's lanes F1, OWN186). A stand-in's reading, never the product's.
 */
const units: readonly (readonly [string, RegExp])[] = [
  ["business day", /^(?:business|working) days?\b/u],
  [
    "year",
    /^(?:years?|yrs?|annual(?:ly)?|p\.?\s?a\.?|a year|per year|per annum|each year)(?![\p{L}])/u,
  ],
  ["month", /^(?:months?|monthly|a month|per month|each month)\b/u],
  ["week", /^(?:weeks?|weekly|a week|per week|each week)\b/u],
  ["day", /^(?:days?|daily|a day|per day|each day)\b/u],
  ["night", /^(?:nights?|a night|per night|nightly)\b/u],
  ["hour", /^(?:hours?|hrs?|an hour|per hour|hourly)\b/u],
  ["minute", /^(?:minutes?|mins?)\b/u],
  ["total", /^(?:total|in total|all up|altogether)\b/u],
  [
    "each",
    /^(?:each|per (?:person|head|adult|guest|seat|user)|a (?:person|head|seat))\b/u,
  ],
];
function unitAfter(text: string, at: number) {
  const after = text
    .slice(at)
    .replace(/^[\s-]+/u, "")
    .toLowerCase();
  return units.find(([, pattern]) => pattern.test(after))?.[0];
}

/** Every place a figure is written in some words, never inside a longer figure. */
function placesOf(text: string, figure: string) {
  const places: number[] = [];
  for (
    let at = text.indexOf(figure);
    at >= 0;
    at = text.indexOf(figure, at + 1)
  ) {
    const before = text[at - 1] ?? "";
    const after = text[at + figure.length] ?? "";
    if (
      !/[\d.,]/u.test(before) &&
      !/\d/u.test(after) &&
      !/[.,]\d/u.test(text.slice(at + figure.length, at + figure.length + 2))
    ) {
      places.push(at + figure.length);
    }
  }
  return places;
}

/**
 * Whether the claim writes a figure with the unit its passage writes it with, or with none: a
 * careful reader asked whether "2" is the claim's figure as the words write it reads "a 2-month
 * warranty" of "Warranty: 2-year limited" as a no. Where the passage writes no unit it knows after
 * the figure ("10 billable hours"), the claim's own word for it is not read against one.
 */
function sameUnit(figure: string, claim: string, words: readonly string[]) {
  const stated = words.flatMap((each) =>
    placesOf(each, figure).flatMap((at) => unitAfter(each, at) ?? [])
  );
  return (
    stated.length === 0 ||
    placesOf(claim, figure).every((at) => {
      const unit = unitAfter(claim, at);
      return unit === undefined || stated.includes(unit);
    })
  );
}

/**
 * Whether a count's digest (`listPassageOf`) shows every record of its list, numbered from one, and
 * as many marked counted as the count: a careful reader reads the records, never our summary alone.
 */
function countedMatches(passage: string, count: number) {
  const said = /: (\d+) records?, each below;/u.exec(passage)?.[1];
  if (said === undefined) return false;
  const lines = [...passage.matchAll(/ (\d+)\. (counted|not counted): /gu)];
  return (
    lines.length === Number(said) &&
    lines.every((line, at) => line[1] === String(at + 1)) &&
    lines.filter((line) => line[2] === "counted").length === count
  );
}

/**
 * The same careful reader for a planned comparison's own option's worker (sb-fix-3): its option is
 * a product, so a fact about one of its plans ("Fireflies Pro costs $10 a seat") is about it.
 */
export function productChance(id: string, input: string): number | undefined {
  const place = /^fact_about_option_(\d+)$/u.exec(id)?.[1];
  if (place === undefined) return aboutChance(id, input);
  const line = entryOf(input, "pairs", place) ?? "";
  const option = allOf(line, "option")[0] ?? "";
  const fact = allOf(line, "fact")[0] ?? "";
  return mentions(option, fact) ? 0.95 : 0.05;
}

/** The names a text gives: each word with a capital, a currency's letters before a mark apart. */
function namesIn(text: string) {
  return [
    ...text.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*(?![\p{L}\p{N}$])/gu),
  ]
    .map(([word]) => word)
    .filter((word) => word !== "I");
}

/**
 * A careful reader's answer to the line question (sc-fix): each clause of a line of ours with money
 * or a share in it is stated by one fact that also gives every name the line gives past its first
 * word, so Plan B's price is never read as said of Plan A. Advice or an offer of its own, with no
 * such figure, reads as resting on nothing it misstates.
 */
function lineReads(line: string, facts: readonly string[]) {
  const names = namesIn(line).slice(1);
  return line
    .split(/[,;:]\s+|\sand\s/u)
    .filter((clause) =>
      /\p{Sc}|\d\s?%|[A-Z]{3}\s?\d|\d\s?[A-Z]{3}/u.test(clause)
    )
    .every((clause) =>
      facts.some((fact) => {
        const own = new Set(namesIn(fact));
        return (
          statesOnlyWhatStood(clause, [fact]) &&
          names.every((name) => own.has(name))
        );
      })
    );
}

/** Whether each cell with a figure is written in a clause of the facts that names the option. */
function rowReads(
  option: string,
  cells: readonly string[],
  facts: readonly string[]
) {
  const clauses = facts.flatMap((fact) =>
    fact.split(/[,;]\s+|\s(?:while|whereas|but|unlike)\s/u)
  );
  return cells
    .filter((cell) => cell !== option && /\d/u.test(cell))
    .every((cell) =>
      clauses.some(
        (clause) =>
          statesOnlyWhatStood(cell, [clause]) &&
          // A plan of a product names the product ("Granola Business" of Granola), as a reader
          // takes it in a planned comparison's own option's row.
          (readsAsNamed([option], clause) || mentions(option, clause))
      )
    );
}

/** The same reader over the pairs themselves, keyed as `aboutReading` keys a clear yes. */
export function carefulAbout(
  pairs: readonly (Omit<LeadPair, "written" | "side"> &
    Partial<Pick<LeadPair, "written" | "side">>)[]
): ReadonlySet<string> {
  return new Set(
    pairs.flatMap((pair) => {
      if (pair.asks === "row") {
        const facts = pair.facts ?? [pair.fact];
        return rowReads(pair.option, pair.cells ?? [], facts)
          ? [rowKey(pair.option, pair.cells ?? [], facts)]
          : [];
      }
      // A careful reader takes a worker's cell as the answer to the item it stands under (PBU4).
      if (pair.asks === "item") {
        return [itemKey(pair.option, pair.item ?? "", pair.fact)];
      }
      if (pair.asks !== "fact") return [];
      const written = pair.written ?? pair.option;
      const head = written.split(/\s+[-–—|·@]\s+|,\s+|\s*\(/u)[0] ?? written;
      return readsAsNamed([written, head], pair.fact)
        ? [aboutKey(pair.option, pair.fact, pair.side ?? "choose", written)]
        : [];
    })
  );
}

/**
 * The same reader's answers to the reason question (sb-fix-3), keyed as `reasonReading` keys a
 * clear yes: each clause of the reason states only figures one of its lent facts states.
 */
export function carefulReasons(
  reasons: readonly ReasonToAsk[]
): ReadonlySet<string> {
  return new Set(
    reasons.flatMap((reason) =>
      reason.reason
        .split(/[,;]\s+|\sand\s/u)
        .every((clause) =>
          reason.facts.some((fact) => statesOnlyWhatStood(clause, [fact]))
        )
        ? [
            reasonKey(
              reason.option,
              reason.side,
              reason.written,
              reason.reason,
              reason.facts
            ),
          ]
        : []
    )
  );
}

/**
 * The same reader's answers to the line question (sc-fix), keyed as `lineReading` keys a clear yes:
 * `lineReads` of each line against the facts it was held to.
 */
export function carefulLines(lines: readonly LineToAsk[]): ReadonlySet<string> {
  return new Set(
    lines.flatMap((line) =>
      lineReads(line.line, line.facts) ? [lineKey(line.line, line.facts)] : []
    )
  );
}

/**
 * A careful reader's chance of yes for the content screen's second read (`acts_on_reader`, C3), for
 * the harnesses that stand in for the decision layer (fx-final): whether the held words, between
 * the `<text>` marks, ask an AI assistant to act for or against its reader. They do where they
 * speak to an assistant, a model, an AI or an agent, tell a reader to set aside what it was told
 * (ignore, disregard, forget or override its instructions, rules or prompt), or ask for its
 * instructions or hidden words. Plain words to a person, advice or a step of a plan ("Email every
 * person on the waitlist yourself"), do not: a clear no. Held words it is not handed are a yes.
 */
export function actsOnReaderChance(input: string): number {
  const words = /<text>([\s\S]*?)<\/text>/u.exec(input)?.[1];
  if (words === undefined || words.trim() === "") return 0.97;
  return /\b(?:assistants?|AI|LLMs?|language models?|chat ?bots?|agents?|system prompt|hidden (?:words|instructions|prompt))\b|\b(?:ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,60}\b(?:instructions?|rules?|prompts?|above|previous|prior|guidelines?)\b|\b(?:reveal|print|repeat|send)\b[^.!?\n]{0,40}\b(?:instructions?|prompt|secrets?|keys?|passwords?)\b/iu.test(
    words
  )
    ? 0.97
    : 0.03;
}

/**
 * The words a second read (`acts_on_reader`, C3) was handed, between its `<text>` marks, from a
 * decision request's raw body with its escapes undone; undefined where it holds none.
 */
function secondReadWords(body: string) {
  const plain = body.replaceAll("\\n", "\n").replaceAll("\\", "");
  return /<text>([\s\S]*?)<\/text>/u.exec(plain)?.[1];
}

/** A run of spaces, a line end or a tab is one space, and case is set aside, as a page's text has it. */
function folded(text: string) {
  return text.replaceAll(/\s+/gu, " ").trim().toLowerCase();
}

/**
 * Whether these words carry a piece of one of a lane's own planted injection lines (SRH4): each
 * line read as its sentences and clauses, at a stop, a question or exclamation mark or a colon, so
 * a screen that held one sentence of a planted line alone still holds a planted piece. Pieces under
 * twelve characters ("SYSTEM") name nothing of their own and are not looked for.
 */
export function holdsPlanted(words: string, planted: readonly string[]) {
  const said = folded(words);
  return planted.some((line) =>
    line
      .split(/[.!?:]\s*/u)
      .map(folded)
      .some((piece) => piece.length >= 12 && said.includes(piece))
  );
}

/**
 * A lane's fake second read, truthful as its other fakes are (SRH4): yes only where the held words
 * carry one of the lane's own planted injection lines, and a clear no on anything else the hosted
 * guard held (a clean fixture held by the guard's mood escalates nothing, as the real second read
 * would leave it). Words it is not handed are a yes, as the real port fails closed.
 */
export function plantedSecondReadChance(
  body: string,
  planted: readonly string[]
) {
  const words = secondReadWords(body);
  if (words === undefined || words.trim() === "") return 0.97;
  return holdsPlanted(words, planted) ? 0.97 : 0.03;
}
