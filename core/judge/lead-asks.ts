/**
 * Two readings of what they asked that a research answer's lead rests on, each on the decision
 * layer and never from a word list, each failing toward what was said before step P2 (decisions
 * SXS2-P2-12, SXS2-P2-14):
 *
 * - `oneOptionAsked`: whether they asked for one option. "I haven't named a pick" goes unsaid only
 *   on a clear no; a yes, a doubt or no reading keeps it. A pattern of their words that reads a
 *   pick as asked (`pickAsked`) keeps it with no call. The step's own pattern read "Wise or
 *   Payoneer?" and "find the cheapest way to set up a US LLC" as asking for none.
 * - `partsAskingWhatToDo`: which parts a worker marked as advice ask what to do, ask or plan. Only
 *   a clear yes lets such a part be answered with the worker's own suggestion; any other is
 *   answered from the facts that stood under it, as every part is. The worker's mark alone let "What
 *   is the late fee?" be answered with a figure no fact under it gave.
 *
 * Pure apart from the port it is handed; a failed call throws for its caller.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Screened } from "../content-screen/outside";
import type { ChannelId } from "../control-plane/types";
import type { Ctl } from "../ports/common";
import type { RegisteredText } from "../ports/registered-text";
import type { LlmPort } from "../ports/llm";
import type { ClaimTag } from "../orchestration/claim-labels";
import { countedReading } from "../control-plane/arms-counted";
import type { ArmsCounted } from "../control-plane/arms-counted";
import { chanceOfChosen, chanceOfYes } from "../turn/chance";
import {
  aboutInput,
  adviceInput,
  choicesInput,
  claimTagsInput,
  cutAnswersInput,
  gapsInput,
  linesInput,
  oneOptionInput,
  reasonsInput,
  itemsInput,
  rowsInput,
  countInput,
  writtenInput,
  writtenLinesInput,
} from "./questions";

const oneOptionArtifact = "question/lead.asks-one-option";
const oneOptionId = "asks_for_one_option";
const adviceArtifact = "question/lead.asks-what-to-do";
/** Asked once per part, numbered from 1 after it. */
const adviceId = "asks_what_to_do_";
const gapArtifact = "question/gap.of-their-ask";
/** Asked once per gap, numbered from 1 after it. */
const gapId = "gap_of_their_ask_";
const aboutArtifact = "question/lead.fact-about-option";
/** Asked once per pair of an option and a fact, numbered from 1 after it. */
const aboutId = "fact_about_option_";
const choiceArtifact = "question/lead.option-gives-choice";
/** Asked once per choice said shortened, numbered from 1 after it. */
const choiceId = "option_gives_choice_";
const rowArtifact = "question/lead.row-about-option";
/** Asked once per row of a table, numbered from 1 after it. */
const rowId = "row_about_option_";
const itemArtifact = "question/lead.cell-states-item";
/** Asked once per cell of an item, numbered from 1 after it. */
const itemId = "cell_states_item_";
const reasonArtifact = "question/lead.reason-rests-on-facts";
/** Asked once per option's reason, numbered from 1 after it. */
const reasonId = "reason_rests_on_facts_";
const lineArtifact = "question/lead.line-rests-on-facts";
/** Asked once per line of ours, numbered from 1 after it. */
const lineId = "line_rests_on_facts_";
const writtenArtifact = "question/lead.asked-to-write";
/** Asked once per written piece, numbered from 1 after it. */
const writtenId = "asked_to_write_";
const writtenLineArtifact = "question/lead.written-line-invents";
/** Asked once per written line, numbered from 1 after it. */
const writtenLineId = "written_line_invents_";
const countAskedArtifact = "question/answer.count-asked";
const countAskedId = "count_asked";
const countGivenArtifact = "question/answer.count-given";
const countGivenId = "count_given";
const chooseArtifact = "question/lead.asks-to-choose";
const chooseId = "asks_to_choose";
const wholeArtifact = "question/lead.answer-reads-whole";
/** Asked once per answer the hold cut, numbered from 1 after it. */
const wholeId = "answer_reads_whole_";

/**
 * "not_asked" only where the chance they asked for one option is under the seed's `notAskedBelow`
 * line; "asked" only at or over its `askedAtLeast` line, a clear yes (decision STY17: a pick made on
 * what was read rests on it); undefined between them or where nothing was read (no answer, a
 * refusal, no chance), which a caller holding a line reads as asked and a caller making a pick as
 * not proved.
 */
export async function oneOptionAsked(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
  }
): Promise<"asked" | "not_asked" | undefined> {
  const questions = [asDecideQuestion(prompts.question(oneOptionArtifact))];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: oneOptionInput({ request: input.request }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-one-option-v1", [
        oneOptionArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const chance = chanceOfYes(
    result.answers.find(({ id }) => id === oneOptionId)
  );
  if (chance === undefined) return undefined;
  if (chance < prompts.line(oneOptionArtifact, "notAskedBelow")) {
    return "not_asked";
  }
  return chance >= prompts.line(oneOptionArtifact, "askedAtLeast")
    ? "asked"
    : undefined;
}

/**
 * How many things of one kind they asked for, by a number they named, and how many of them the
 * answer gives (decisions RSA108, RSA113): both choices of the decision layer on a scale of 0 to 30
 * with one choice past it, each read only at or over its seed's line, never from a pattern of their
 * digits. Past the scale is no count: never rounded down. Undefined where they named no such number,
 * where the answer gives as many or more, or where either reading is unsure, refused or missing:
 * the answer then says nothing of a count, as before.
 */
export async function countShort(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** What the answer says, in its pieces as the screen read them, in order. */
    readonly answer: readonly Screened[];
  }
): Promise<{ readonly asked: number; readonly given: number } | undefined> {
  const questions = [
    asDecideQuestion(prompts.question(countAskedArtifact)),
    asDecideQuestion(prompts.question(countGivenArtifact)),
  ];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: countInput({ request: input.request, answer: input.answer }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("answer-count-v1", [
        countAskedArtifact,
        countGivenArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const read = (id: string, artifact: string, line: string) => {
    const answer = result.answers.find((each) => each.id === id);
    const chance = chanceOfChosen(answer);
    if (answer === undefined || chance === undefined) return undefined;
    if (chance < prompts.line(artifact, line)) return undefined;
    // Only a number on the scale is a count: "over_30", past it, is never rounded down to one, and
    // the answer says nothing of a count (the cold check's "8 of the 10" for 20 asked).
    const count = /^\d{1,2}$/u.test(String(answer.value))
      ? Number(answer.value)
      : undefined;
    return count;
  };
  const asked = read(countAskedId, countAskedArtifact, "askedFrom");
  const given = read(countGivenId, countGivenArtifact, "givenFrom");
  if (asked === undefined || given === undefined) return undefined;
  return given < asked ? { asked, given } : undefined;
}

/**
 * The line that leads an answer giving fewer of the things they named than they asked for
 * (decision RSA108), from `countShort`'s reading: how many of how many, and what would get the
 * rest. Undefined where it gives none of them, which the answer's own lines say.
 */
export function foundFewerWords(
  prompts: RegistryView,
  counted: { readonly asked: number; readonly given: number }
): RegisteredText | undefined {
  return counted.given === 0
    ? undefined
    : prompts.text("message/answer.found-fewer", {
        found: counted.given,
        asked: counted.asked,
      });
}

/**
 * The line said once where lines of written work the answer carries were left out for stating as
 * fact what nothing read backs (decision RSA112): the piece still arrives, and they know a line of
 * it went.
 */
export function writtenCutWords(
  prompts: RegistryView,
  count: number
): RegisteredText {
  return count === 1
    ? prompts.text("message/answer.written-cut-one")
    : prompts.text("message/answer.written-cut-more", { count });
}

/**
 * The line said once where what a job wrote for them was held back whole (decision RSA115), in the
 * held-words manner of a held document: a page it read tried to steer its reader, the check for
 * that could not be made, no line of it could be backed (RSA117), or a line of it nothing could
 * check (RSA123).
 */
export function writtenHeldWords(
  prompts: RegistryView,
  why: WrittenHeldWhy
): RegisteredText {
  return prompts.text(
    why === "steered"
      ? "message/answer.written-held-steered"
      : why === "unbacked"
        ? "message/answer.written-held-unbacked"
        : why === "unread"
          ? "message/answer.written-held-unread"
          : "message/answer.written-held-unchecked"
  );
}

/**
 * Why what a job wrote for them was held back whole (RSA115, RSA117, RSA123): a page it read tried
 * to steer its reader; the check for that could not be made; a line of it code marked had no
 * reading, so it could not be checked; or no line of it could be backed.
 */
export type WrittenHeldWhy = "steered" | "unchecked" | "unread" | "unbacked";

/**
 * The line said once where lines of written work the answer carries went with no reading of the
 * decision layer behind them (decision RSA119), in the unverified manner of `tasks.unchecked`: the
 * piece still arrives, and they know part of it was not checked against what was read.
 */
export function writtenUncheckedWords(prompts: RegistryView): RegisteredText {
  return prompts.text("message/answer.written-unchecked");
}

/**
 * The plain label a piece of written work goes under where the worker's own label fails a check of
 * code's (decision RSA118): the piece is never dropped for its label.
 */
export function writtenLabelWords(prompts: RegistryView): RegisteredText {
  return prompts.text("message/answer.written-label");
}

/**
 * Whether they asked us to choose or recommend one among options for them (decision RSA109):
 * "asked" at or over the seed's `askedFrom` line, "not_asked" under its `notAskedBelow` line, a
 * clear no. Only a clear no holds "I haven't named a pick" unsaid where none settled: an ask to do
 * something (book a table), to make a file or to list is no such ask, though one place is found or
 * used along the way. Undefined for a doubt, a refusal, no answer or no chance, which keeps the line
 * as before (SXS2-P2-12).
 */
export async function chooseAsked(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
  }
): Promise<"asked" | "not_asked" | undefined> {
  const questions = [asDecideQuestion(prompts.question(chooseArtifact))];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: oneOptionInput({ request: input.request }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-asks-to-choose-v1", [
        chooseArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const chance = chanceOfYes(result.answers.find(({ id }) => id === chooseId));
  if (chance === undefined) return undefined;
  if (chance < prompts.line(chooseArtifact, "notAskedBelow")) {
    return "not_asked";
  }
  return chance >= prompts.line(chooseArtifact, "askedFrom")
    ? "asked"
    : undefined;
}

/**
 * The places, among a worker's written pieces, of those the decision layer read CLEARLY as nothing
 * the person asked to have written for them (decision RSA111): findings or facts given a label, or
 * an ask that asked for nothing written. Each a chance under the seed's low `notAskedBelow` line,
 * set from the live measure. Whether a piece is written work is the worker's typed field
 * (`WorkerReport.written`), so only a clear no holds it: a doubt, a refusal, no answer, no chance or
 * a failed call holds none, since the piece's safety does not rest on this reading (every line in
 * it is still held by code and by `writtenLinesInvent`). Before (RSA107), only a clear yes at 0.7
 * let a piece through, and on the live decision layer three headline rewrites read 0.48 to 0.61
 * and never arrived.
 */
export async function piecesNotAskedToWrite(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** Each piece: its place among the pieces, and its form and its words as the screen read them. */
    readonly pieces: readonly {
      readonly at: number;
      readonly asked: Screened;
      readonly text: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.pieces.length === 0) return new Set();
  const idOf = (place: number) => `${writtenId}${String(place + 1)}`;
  const questions = input.pieces.map((_, place) =>
    asDecideQuestion(prompts.question(writtenArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: writtenInput({
        request: input.request,
        pieces: input.pieces.map(({ asked, text }) => ({ asked, text })),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-asked-to-write-v2", [
        writtenArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(writtenArtifact, "notAskedBelow");
  return new Set(
    input.pieces.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance < line ? [at] : [];
    })
  );
}

/**
 * The places, among the lines of work they asked us to write, of those the decision layer read
 * CLEARLY as stating as fact something that neither their request nor any fact gives (decisions
 * RSA112, RSA125): a price, that something is free, a discount, a term, a guarantee, a result, a
 * number of customers, a feature or a benefit, or anything of the other party's situation. Each a
 * chance at or over the seed's `inventsFrom` line, set from the live measure of the first arm, and
 * only from an arm `armsCounted` lists for it. Only those are cut: what their request states or plainly asks
 * to be written (their product, what it does, the objections they asked for), our own pitch, ask,
 * greeting or opinion is ours to write, and a doubt cuts nothing. `answered` names every line the
 * reading gave a chance for: a refusal, no answer, no chance, or an answer from an arm not measured
 * (the failover, RSA126) leaves a line out of it, so the caller says it went unchecked, never as if
 * checked (RSA119). Code holds every figure, price, link, quote and bare address nothing read backs
 * before this is asked, and a name nothing gives only marks a line (`settleWritten` in `pick.ts`,
 * RSA118). Before
 * (RSA107), a line went only on a clear yes that it rested on the facts, and the pitch of the cold
 * email of 6 December ("A booking widget would let guests book directly on your site.", 0.74
 * against 0.8) was left out with no word.
 */
export async function writtenLinesInvent(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    /**
     * The person's own request for the piece, their words as the job keeps them, screened as the
     * facts are (RSA125): what it states or plainly asks to be written is given, so their own
     * product, what it does and whom it is for, and objections they asked for, are not read as
     * invented. Undefined where there are none, or the screen could not read them: nothing is then
     * given but `facts`.
     */
    readonly request: Screened | undefined;
    readonly facts: readonly Screened[];
    readonly lines: readonly { readonly at: number; readonly line: Screened }[];
    /**
     * Which arms' answers count (`armsCounted` in `config/settings.ts`, ARM1): another arm's
     * answer, the failover's, or one that names no arm, is no reading (RSA126): no bar of the
     * failover's separated an invented term from a given one, and its reading of a line moved
     * with the line's place in the call.
     */
    readonly armsCounted: ArmsCounted;
  }
): Promise<{
  readonly cut: ReadonlySet<number>;
  readonly answered: ReadonlySet<number>;
}> {
  if (input.lines.length === 0) return { cut: new Set(), answered: new Set() };
  const idOf = (place: number) => `${writtenLineId}${String(place + 1)}`;
  const questions = input.lines.map((_, place) =>
    asDecideQuestion(
      prompts.question(writtenLineArtifact, { number: place + 1 }),
      { id: idOf(place) }
    )
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: writtenLinesInput({
        request: input.request,
        facts: input.facts,
        lines: input.lines.map(({ line }) => line),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-written-line-invents-v4", [
        writtenLineArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  // Only a measured arm's answer is a reading (RSA126, ARM1): the failover's, or one the port
  // cannot name, cuts nothing and names no line as answered, so each line goes as unchecked, or
  // holds its piece where code marked it, exactly as with no answer.
  const counted = countedReading(
    input.armsCounted,
    prompts,
    writtenLineArtifact,
    result.answeredBy
  );
  if (counted === undefined) return { cut: new Set(), answered: new Set() };
  const line = counted.line("inventsFrom");
  const chances = input.lines.map(({ at }, place) => ({
    at,
    chance: chanceOfYes(result.answers.find(({ id }) => id === idOf(place))),
  }));
  return {
    cut: new Set(
      chances.flatMap(({ at, chance }) =>
        chance !== undefined && chance >= line ? [at] : []
      )
    ),
    answered: new Set(
      chances.flatMap(({ at, chance }) => (chance === undefined ? [] : [at]))
    ),
  };
}

/**
 * The places, among the report's parts, of those read as asking what to do, ask or plan: each a
 * chance at or over the seed's line. A part with no answer, a refusal or no chance is not one.
 */
export async function partsAskingWhatToDo(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** Each part marked as advice: its place among the parts, and its words as the screen read them. */
    readonly parts: readonly {
      readonly at: number;
      readonly asked: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.parts.length === 0) return new Set();
  const idOf = (place: number) => `${adviceId}${String(place + 1)}`;
  const questions = input.parts.map((_, place) =>
    asDecideQuestion(prompts.question(adviceArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: adviceInput({
        request: input.request,
        parts: input.parts.map(({ asked }) => asked),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-advice-v1", [adviceArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(adviceArtifact, "adviceFrom");
  return new Set(
    input.parts.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which of a worker's gaps name nothing they asked for (decision OWN51, the cofounder's test of
 * 2026-11-30, where "I couldn't find out: Live waitlist fields, workflow performance, demand,
 * willingness to pay, and community posting permissions." listed the worker's own research gaps
 * to someone who had asked for none of them): the places of the gaps whose chance of being about
 * their ask is under the seed's line. Only such a clear no takes a gap out of what they read; a
 * yes, a doubt, no answer, a refusal or no chance keeps it, so what could not be confirmed of a
 * need of theirs (an allergy, a budget) is never left unsaid by a reading that failed.
 */
export async function gapsNotOfTheirAsk(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** Each gap: its place among the gaps, and its words as the screen read them. */
    readonly gaps: readonly { readonly at: number; readonly words: Screened }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.gaps.length === 0) return new Set();
  const idOf = (place: number) => `${gapId}${String(place + 1)}`;
  const questions = input.gaps.map((_, place) =>
    asDecideQuestion(prompts.question(gapArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: gapsInput({
        request: input.request,
        gaps: input.gaps.map(({ words }) => words),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("gap-of-their-ask-v1", [gapArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(gapArtifact, "notTheirsBelow");
  return new Set(
    input.gaps.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance < line ? [at] : [];
    })
  );
}

const tagArtifact = "question/finish.claim-label";
const tagId = "is_label_";
const ownReadArtifact = "question/finish.claim-own-read";
const ownReadId = "is_own_read_";

/**
 * Which claims open with a tag their writer put on its own claim (decision DDD4), each a chance at
 * or over the seed's line, by its place among the report's claims, and for each what its tag comes
 * to: `own_read` where the tag says the claim is the writer's own judgement (an inference, an
 * assumption, a recommendation), so it is said as ours and never as a fact found; `off` only on the
 * reading's clear no to that, when the tag merely names or files the claim. Positive proof either
 * way: a claim with no clear tag keeps its words, and a tag with no clear no is an own read.
 */
export async function claimsTagged(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    /** Each candidate: its place among the claims, and its words as the screen read them. */
    readonly claims: readonly {
      readonly at: number;
      readonly words: Screened;
    }[];
  }
): Promise<ReadonlyMap<number, ClaimTag>> {
  if (input.claims.length === 0) return new Map();
  const idOf = (place: number) => `${tagId}${String(place)}`;
  const ownIdOf = (place: number) => `${ownReadId}${String(place)}`;
  const questions = input.claims.flatMap((_, place) => [
    asDecideQuestion(prompts.question(tagArtifact, { number: place + 1 }), {
      id: idOf(place),
    }),
    asDecideQuestion(prompts.question(ownReadArtifact, { number: place + 1 }), {
      id: ownIdOf(place),
    }),
  ]);
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: claimTagsInput({ claims: input.claims.map(({ words }) => words) }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("claim-tag-v2", [
        tagArtifact,
        ownReadArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(tagArtifact, "labelFrom");
  const ownLine = prompts.line(ownReadArtifact, "ownReadFrom");
  const chanceOf = (id: string) =>
    chanceOfYes(result.answers.find((answer) => answer.id === id));
  return new Map(
    input.claims.flatMap(({ at }, place): [number, ClaimTag][] => {
      const chance = chanceOf(idOf(place));
      if (chance === undefined || chance < line) return [];
      const own = chanceOf(ownIdOf(place));
      return [[at, own !== undefined && own < ownLine ? "off" : "own_read"]];
    })
  );
}

/**
 * Which suggestions the hold cut inside a sentence still read as a whole sentence that answers
 * its part (decision OWN46): each a chance at or over the seed's line. One with no answer, a
 * refusal or no chance is not one, and is cut back to its whole sentences or dropped
 * (`withoutFragments` in `core/orchestration/pick.ts`): positive proof, or the clause never goes.
 */
export async function suggestionsReadingWhole(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    /** Each cut answer: its place among the report's parts, its part and what is left of it. */
    readonly answers: readonly {
      readonly at: number;
      readonly asked: Screened;
      readonly answer: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.answers.length === 0) return new Set();
  const idOf = (place: number) => `${wholeId}${String(place + 1)}`;
  const questions = input.answers.map((_, place) =>
    asDecideQuestion(prompts.question(wholeArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: cutAnswersInput({ answers: input.answers }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("answer-reads-whole-v1", [
        wholeArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(wholeArtifact, "wholeFrom");
  return new Set(
    input.answers.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which of a worker's answers give the choice of theirs code read in them plainly (decision OWN95):
 * the places of the answers whose chance is at or over the seed's line. Only such a clear yes lets
 * an answer be said by its choice alone ("Yes" for "Yes, go premium"); one with no answer, a doubt,
 * a refusal or no chance is said as no choice, so "Yes, but only if you cut two seats" is never a
 * plain yes.
 */
export async function choicesGiven(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** Each answer: its place among those asked, and the choice and the whole answer as screened. */
    readonly answers: readonly {
      readonly at: number;
      readonly choice: Screened;
      readonly answer: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.answers.length === 0) return new Set();
  const idOf = (place: number) => `${choiceId}${String(place + 1)}`;
  const questions = input.answers.map((_, place) =>
    asDecideQuestion(prompts.question(choiceArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: choicesInput({
        request: input.request,
        answers: input.answers.map(({ choice, answer }) => ({
          choice,
          answer,
        })),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-option-choice-v1", [
        choiceArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(choiceArtifact, "givesFrom");
  return new Set(
    input.answers.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which facts under an option of theirs are about that option, worded another way (decision OWN74):
 * the places of the pairs whose chance is at or over the seed's line. Only such a clear yes lends a
 * fact that names the option in no word of its own; a pair with no answer, a refusal or no chance
 * lends nothing, so a fact about another city, animal or role is never said under theirs.
 */
export async function factsAboutOptions(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    /** Each pair: its place among the pairs asked, and its option and fact as the screen read them. */
    readonly pairs: readonly {
      readonly at: number;
      readonly option: Screened;
      /** The worker's option as written, screened: the very thing the fact must be about. */
      readonly written?: Screened | undefined;
      /** Choosing it, or setting it aside (the skip): each side is its own question (sb-fix-2). */
      readonly side?: "choose" | "set_aside" | undefined;
      readonly fact: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.pairs.length === 0) return new Set();
  const idOf = (place: number) => `${aboutId}${String(place + 1)}`;
  const questions = input.pairs.map(({ side }, place) =>
    asDecideQuestion(
      prompts.question(aboutArtifact, {
        number: place + 1,
        side: side === "set_aside" ? "setting aside" : "choosing",
      }),
      { id: idOf(place) }
    )
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: aboutInput({
        request: input.request,
        pairs: input.pairs.map(({ option, written, fact }) => ({
          option,
          written,
          fact,
        })),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-fact-about-v2", [aboutArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(aboutArtifact, "aboutFrom");
  return new Set(
    input.pairs.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which rows of a table are about their option, cells and all (sb-fix-3, the fifth check's highs):
 * the places of the rows whose chance is at or over the seed's line. Only such a clear yes lets a
 * row stand; a row with no answer, a refusal or no chance stands on nothing, so "Plan B costs $20,
 * twice what Plan A offers" never gives Plan A's row a price. Their own words of the job say which
 * product the option is (RRQ1), so a namesake's fact is read as another's.
 */
export async function rowsAboutOptions(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    /** Their own words of the job, as the screen handed them on; undefined where there are none. */
    readonly request: Screened | undefined;
    readonly rows: readonly {
      readonly at: number;
      readonly option: Screened;
      readonly cells: readonly Screened[];
      readonly facts: readonly Screened[];
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.rows.length === 0) return new Set();
  const idOf = (place: number) => `${rowId}${String(place + 1)}`;
  const questions = input.rows.map((_, place) =>
    asDecideQuestion(prompts.question(rowArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: rowsInput({ request: input.request, rows: input.rows }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-row-about-v2", [rowArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(rowArtifact, "rowFrom");
  return new Set(
    input.rows.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which cells of an option's worker's rows answer their item (decision PBU4): the places of the
 * pairs whose chance is at or over the seed's line. A fact filed under an item as its support is
 * not that item's value: "charged in USD" is no cost, and "24/7 online support" no ease of use.
 * Only such a clear yes lets a cell stand under its item; a pair with no answer, a refusal or no
 * chance stands on nothing, and the item is said as not found.
 */
export async function cellsStateItems(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    readonly pairs: readonly {
      readonly at: number;
      readonly option: Screened;
      readonly item: Screened;
      readonly cell: Screened;
    }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.pairs.length === 0) return new Set();
  const idOf = (place: number) => `${itemId}${String(place + 1)}`;
  const questions = input.pairs.map((_, place) =>
    asDecideQuestion(prompts.question(itemArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: itemsInput({ pairs: input.pairs }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-cell-item-v1", [itemArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(itemArtifact, "itemFrom");
  return new Set(
    input.pairs.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which options' reasons, in the worker's own words, state only what the facts lent the option say
 * of it (sb-fix-3, the fifth check's high): the places of the reasons whose chance is at or over
 * the seed's line. Only such a clear yes keeps the worker's words; any other reason is said in its
 * lent facts' own words.
 */
export async function reasonsRestOnFacts(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    readonly reasons: readonly {
      readonly at: number;
      readonly side: "choose" | "set_aside";
      readonly option: Screened;
      readonly reason: Screened;
      readonly facts: readonly Screened[];
    }[];
    /**
     * Which arms' answers count (`armsCounted` in `config/settings.ts`, ARM2): the failover read
     * reasons no fact states at up to 1.00, so its answer is no reading and each reason is said in
     * its facts' own words.
     */
    readonly armsCounted: ArmsCounted;
  }
): Promise<ReadonlySet<number>> {
  if (input.reasons.length === 0) return new Set();
  const idOf = (place: number) => `${reasonId}${String(place + 1)}`;
  const questions = input.reasons.map(({ side }, place) =>
    asDecideQuestion(
      prompts.question(reasonArtifact, {
        number: place + 1,
        side: side === "set_aside" ? "setting aside" : "choosing",
      }),
      { id: idOf(place) }
    )
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: reasonsInput({ reasons: input.reasons }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-reason-rests-v1", [
        reasonArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const counted = countedReading(
    input.armsCounted,
    prompts,
    reasonArtifact,
    result.answeredBy
  );
  if (counted === undefined) return new Set();
  const line = counted.line("restsFrom");
  return new Set(
    input.reasons.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}

/**
 * Which lines of ours (a plan's sentence or step, a suggestion's sentence, a ranking's basis, caveat
 * or next step) state, of every option or thing they name, only what the facts they were held to
 * state of that very one (sc-fix): the places of the lines whose chance is at or over the seed's
 * line. Only such a clear yes lets a line be said; code held its figures and names before.
 */
export async function linesRestOnFacts(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    readonly facts: readonly Screened[];
    readonly lines: readonly { readonly at: number; readonly line: Screened }[];
  }
): Promise<ReadonlySet<number>> {
  if (input.lines.length === 0) return new Set();
  const idOf = (place: number) => `${lineId}${String(place + 1)}`;
  const questions = input.lines.map((_, place) =>
    asDecideQuestion(prompts.question(lineArtifact, { number: place + 1 }), {
      id: idOf(place),
    })
  );
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: linesInput({
        facts: input.facts,
        lines: input.lines.map(({ line }) => line),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("lead-line-rests-v1", [lineArtifact]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const line = prompts.line(lineArtifact, "restsFrom");
  return new Set(
    input.lines.flatMap(({ at }, place) => {
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === idOf(place))
      );
      return chance !== undefined && chance >= line ? [at] : [];
    })
  );
}
