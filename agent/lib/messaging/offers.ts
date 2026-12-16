/**
 * A yes to our own offer, run in code (decisions CC1 and ER6). The founder's "yup" to "Want me to open
 * the store and take it to the step before payment?" ran on the chat route with no tools and was told
 * "I can't take it to checkout here". Now every offer is a row, whatever made it: a card, a model's
 * own reply, a watch's alert, help, a job's ending. The one they answer is the one on the message
 * they replied to or tapped, else the one on the last thing we said, else one a watch, help or an
 * ending made that still stands, else a finished job's kept picks when they name one. A yes, a
 * number from the card or "the second one" runs it with no model: the browser on a pick's page, or
 * the errand's job again; anything short the list cannot settle is one typed question to the
 * decision layer. A yes with a change, a yes to what only a model can do, and anything this cannot
 * start go on to the model with tools on and the offer in its note.
 */
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { turnPrompts } from "@agent/lib/registry/turn";
import { promptsFor } from "@agent/lib/registry/call";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { actionsRunInCode } from "@core/errands/model";
import type { OfferSlots } from "@core/errands/model";
import { quietPickIn, quietScopes } from "@core/records/scope";
import { chatsNamedIn, linkableChannelSchema } from "@core/identity/pairing";
import type { LinkableChannel } from "@core/identity/pairing";
import { workerKinds } from "@core/orchestration/kinds";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { guardOutput } from "@core/turn/output-guard";
import { settleCase } from "@core/turn/style-guard";
import { quickThresholds } from "@core/turn/questions";
import { settledAt } from "@core/turn/chance";
import {
  cardOfferOf,
  generalOfferQuestions,
  generalOfferState,
  isBareYes,
  offerCacheKey,
  offerJob,
  offerQuestions,
  offerReplyMostWords,
  offerReplyOf,
  offerState,
  pickNamed,
  readOfferReply,
  writtenInReply,
} from "@core/turn/offer";
import type { OfferReply, OpenOffer } from "@core/turn/offer";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import { inboundRefsFrom, linksOf, resultSetsOf } from "@db/services/errands";
import {
  markBurstDispatched,
  openConversationTurn,
  providerIdOfInbound,
  settleConversationTurn,
} from "@db/services/messaging";
import {
  closeOffer,
  isQuietScopeOffer,
  jobStartedBy,
  keepOffer,
  lastSaidCarries,
  namedOfferStands,
  offerOfTurn,
  openOfferBefore,
  readOffer,
  reopenOffer,
  standingOffers,
  takeOffer,
} from "@db/services/offers";
import type { OfferRow } from "@db/services/offers";
import { createTask } from "@db/services/tasks";
import { keepOfferPass } from "@agent/subagents/browser-agent/lib/offer-pass";
import { answerChainOffer } from "../errands/chain-events";
import { keepOfferFor, restartOfferLapsed } from "../errands/offers";
import { grantForKind, restartErrand } from "../errands/restart";
import { afterOfferTakenSoon } from "../automations/commit";
import { tickSoon } from "../orchestration/control";
import { silenceLaterFor } from "../orchestration/status";
import { sendOwed, sendRiders } from "./delivery";
import { startCodeForOffer } from "./pairing";
import { logFailure, newTraceId, traceMetric } from "./trace";

/**
 * One offer of the obvious next draft, made by code on a turn of the person's own (OM-3, ruling
 * E6): a row on the turn, so a bare yes, a thumbs-up or the Yes button under the reply has the
 * model write it, with tools on (F88, KA4). Once an answer: a turn that has an offer already keeps
 * no second one. The line is the caller's, from fixed copy. Never throws; undefined when nothing
 * was kept, and then nothing is offered.
 */
export async function keepDraftOffer(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly label: string;
  readonly line: string;
  readonly slots: Readonly<Record<string, string>>;
}): Promise<string | undefined> {
  try {
    const standing = await offerOfTurn(db, {
      turnKey: input.turnKey,
      now: Date.now(),
    });
    if (standing) return undefined;
  } catch (cause) {
    logFailure("draft offer", cause);
    return undefined;
  }
  const kept = await keepOfferFor({
    conversationId: input.conversationId,
    turnKey: input.turnKey,
    draft: {
      source: "help",
      action: "tool",
      tool: writtenInReply,
      label: input.label,
      line: input.line,
      slots: input.slots,
    },
  });
  return kept === undefined ? undefined : input.line;
}

/** The tool a code-made reminder offer's yes calls (SXS2-5). */
const reminderOfferTool = "schedules-create";

/**
 * A code-made reminder offer's label, by the day of what it reminds them of: how the settle below
 * knows its own offer from any other help offer with the same tool, which it leaves as it was.
 */
const reminderLabel = /^reminder before \d{4}-\d{2}-\d{2}$/u;

/**
 * One offer of a reminder before a date they told us of, made by code on a turn of the person's own
 * (SXS2-5, the acceptance run of 2026-11-26, scenario 04): a row on the turn, as `offer_next` keeps
 * one, so a bare yes, a thumbs-up or the Yes button under the reply has the model set it with
 * `schedules-create`, with tools on (F88, KA4). Once an answer: a turn that has an offer already
 * keeps no second one. The line is the caller's, from fixed copy. Never throws; undefined when
 * nothing was kept, and then nothing is offered.
 */
export async function keepReminderOffer(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  /** The day of what it reminds them of, YYYY-MM-DD. */
  readonly day: string;
  readonly line: string;
  readonly slots: Readonly<Record<string, string>>;
}): Promise<string | undefined> {
  const label = `reminder before ${input.day}`;
  if (!reminderLabel.test(label)) return undefined;
  try {
    const standing = await offerOfTurn(db, {
      turnKey: input.turnKey,
      now: Date.now(),
    });
    if (standing) return undefined;
  } catch (cause) {
    logFailure("reminder offer", cause);
    return undefined;
  }
  const kept = await keepOfferFor({
    conversationId: input.conversationId,
    turnKey: input.turnKey,
    draft: {
      source: "help",
      action: "tool",
      tool: reminderOfferTool,
      label,
      line: input.line,
      slots: input.slots,
    },
  });
  return kept === undefined ? undefined : input.line;
}

/** The instant a code-made reminder offer is set for, as `keepReminderOffer` keeps it. */
const reminderInstant = z.iso.datetime({ offset: true });

/**
 * The call a code-made reminder offer stands for, in the tool's own input (SXS2-5): the instant
 * code worked out from the day they told us, which the offer's line showed them. Undefined for any
 * other offer, a model's own included (`offer_next` keeps its rows as `turn`, never `help`), or
 * one whose instant cannot be read. What a yes binds to them (`noteOfferValuesTaken`).
 */
export function reminderOfferCall(
  offer: Pick<OfferRow, "source" | "action" | "tool" | "label" | "slots">
) {
  if (
    offer.source !== "help" ||
    offer.action !== "tool" ||
    offer.tool !== reminderOfferTool ||
    !reminderLabel.test(offer.label)
  ) {
    return undefined;
  }
  const at = reminderInstant.safeParse(offer.slots.at);
  if (!at.success) return undefined;
  return {
    tool: reminderOfferTool,
    input: { timing: { kind: "once", at: at.data } },
  } as const;
}

/** The party a draft offer is to, as `check_bill` kept it in its slots. */
const partySlot = z.string().min(1);

/** The reply's last sentence, with what ends it: a stop, a question mark or a line break. */
function lastSentenceOf(text: string) {
  const sentences = text
    .normalize("NFKC")
    .trim()
    .split(/(?<=[.!?。！？؟।])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
  return sentences.at(-1) ?? "";
}

/**
 * Whether the reply ends on the draft offer itself: its last sentence is a question (in any script's
 * mark) that names the party the offer is to, as the bill printed it (OM-3, ruling E6). A
 * structural tie to the offer's own slot, so it holds in any language that keeps the name.
 */
function endsOnDraftOffer(lastBubble: string, party: string) {
  const sentence = lastSentenceOf(lastBubble);
  const name = party.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  return (
    name !== "" &&
    /[?？؟]$/u.test(sentence) &&
    sentence
      .replaceAll(/\s+/gu, " ")
      .toLocaleLowerCase()
      .includes(name.toLocaleLowerCase())
  );
}

/**
 * Before a reply's buttons: a code-made draft offer of this turn stands only if the reply ends on
 * it (OM-3, ruling E6: never when the reply already ends on a question of its own). Otherwise it is
 * withdrawn, so no Yes button sits under another question and a yes is never read as taking it.
 * Fails closed: an offer that cannot be read is withdrawn where it can be, and offered nowhere.
 * Only offers written in the reply are touched, and a code-made reminder offer (SXS2-5), held the
 * same way: its last sentence a question that is the offer, in its words or read on the decision
 * layer as it. Every other offer of a turn is left as it was.
 */
export async function settleDraftOffer(input: {
  readonly turnKey: string;
  readonly bubbles: readonly string[];
  readonly market: string;
  readonly channel: ConversationRef["channel"];
}) {
  try {
    const row = await offerOfTurn(db, {
      turnKey: input.turnKey,
      now: Date.now(),
    });
    if (row?.action !== "tool") return;
    const last = lastSentenceOf(input.bubbles.at(-1) ?? "");
    if (
      row.source === "help" &&
      row.tool === reminderOfferTool &&
      reminderLabel.test(row.label)
    ) {
      // The reply's last question is that offer, or nothing a later yes reads stands (SXS2-5).
      if (
        /[?？؟]$/u.test(last) &&
        (sameWords(last, row.line) ||
          (await saysTheOffer(input, last, row.line, reminderSaid)))
      ) {
        return;
      }
      await closeOffer(db, {
        offerId: row.id,
        state: "withdrawn",
        now: Date.now(),
      });
      return;
    }
    if (row.tool !== writtenInReply) return;
    const party = partySlot.safeParse(row.slots.party);
    // A question that names the party may be the reply's own ("Have you paid them?"): only the
    // offer's own line, or a clear yes that the sentence is that offer in their words, keeps it
    // (OG10). Late, failed or unsure withdraws it.
    if (
      party.success &&
      endsOnDraftOffer(last, party.data) &&
      (sameWords(last, row.line) ||
        (await saysTheOffer(input, last, row.line, draftSaid)))
    ) {
      return;
    }
    await closeOffer(db, {
      offerId: row.id,
      state: "withdrawn",
      now: Date.now(),
    });
  } catch (cause) {
    logFailure("draft offer settle", cause);
  }
}

/** The decision layer's p99 is under half a second; past this the turn goes on without it. */
const offerAskMs = 1500;

/** A sentence with its spacing and case set aside. */
function plainWords(text: string) {
  return text
    .normalize("NFKC")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase();
}

/** One sentence and another as the same words, spacing and case aside. */
function sameWords(one: string, other: string) {
  return plainWords(one) === plainWords(other);
}

const offerSaidId = "is_the_offer";

/** Which code-made offer a typed question reads the last sentence against, and the name its cached prefix goes by. */
interface OfferSaid {
  readonly artifact:
    | "question/draft-offer.said"
    | "question/reminder-offer.said";
  /** Stable per question set, never per person. */
  readonly cache: string;
}
const draftSaid: OfferSaid = {
  artifact: "question/draft-offer.said",
  cache: "draft-offer-said-v1",
};
const reminderSaid: OfferSaid = {
  artifact: "question/reminder-offer.said",
  cache: "reminder-offer-said-v1",
};

/**
 * Whether the reply's last sentence is the code-made offer said in other words or another language
 * (OG10): a typed question, since a question that names the party may ask them anything, and the
 * reminder's in its own wording (SXS2-5). Only a clear yes keeps the offer.
 */
async function saysTheOffer(
  where: {
    readonly turnKey: string;
    readonly market: string;
    readonly channel: ConversationRef["channel"];
  },
  sentence: string,
  line: string,
  said: OfferSaid
) {
  try {
    // A registry this process cannot read is a reading that failed, and the offer is withdrawn.
    const prompts = await turnPrompts(where);
    const questions = [asDecideQuestion(prompts.question(said.artifact))];
    const result = await productionComposition
      .stackFor(where.market)
      .llm.decide(
        {
          route: "triage",
          family: "message",
          channel: where.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({
                      offer: line.slice(0, 300),
                      last_sentence: sentence.slice(0, 500),
                    })
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf(said.cache, [said.artifact]),
        },
        { market: where.market, signal: AbortSignal.timeout(offerAskMs) }
      );
    return (
      settledAt(
        result.answers.find(({ id }) => id === offerSaidId),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("draft offer settle", cause);
    return false;
  }
}

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** What the offer was, in words, for the question: the line itself is the message's. */
function offerLineOf(offer: OpenOffer) {
  return offer.kind === "flight"
    ? "The assistant offered to take one of these flights to the step before payment on the airline's or a travel site's page."
    : "The assistant offered to open the store and take one of these to the step before payment.";
}

/**
 * One typed question, with the offer in front of it. Late, failed or unsure is "other". `which`
 * says whether a pick must be named for a run, for a card from days ago.
 */
async function askAboutOffer(input: {
  readonly line: string;
  readonly card: OpenOffer | undefined;
  readonly words: string;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** The turn's view of the prompt registry, read when a question is asked. */
  readonly prompts: () => Promise<RegistryView>;
  readonly channel: ConversationRef["channel"];
  readonly pickMustBeNamed?: boolean | undefined;
}): Promise<OfferReply> {
  const { card, words } = input;
  const state = card
    ? offerState({ offerLine: input.line, offer: card, reply: words })
    : generalOfferState({ line: input.line, reply: words });
  try {
    // A registry this process cannot read is a reading that failed: "other", as a late one.
    const prompts = await input.prompts();
    const questions = card
      ? offerQuestions(prompts, card)
      : generalOfferQuestions(prompts);
    const result = await input.stack.llm.decide(
      {
        route: "triage",
        family: "message",
        channel: input.channel,
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: asUntrustedData(JSON.stringify(state)) },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: offerCacheKey(prompts, card !== undefined),
      },
      { ...input.ctl, signal: AbortSignal.timeout(offerAskMs) }
    );
    const read = offerReplyOf(
      result.answers,
      card ?? { kind: "checkout", label: "that", pick: 1, picks: [] }
    );
    if (input.pickMustBeNamed === true && read.kind === "run") {
      const which = result.answers.find(({ id }) => id === "which_option");
      return which?.value === undefined || which.value === "not_said"
        ? { kind: "other" }
        : read;
    }
    return read;
  } catch (cause) {
    logFailure("offer reply", cause);
    return { kind: "other" };
  }
}

/**
 * A yes with a change to the link offer said last ("yes, from my other phone") takes it as offered:
 * its code works from whichever of their devices sends it from Messages, and their yes at home
 * names that chat (IMO5). A change that names another chat ("no, WhatsApp instead") is not this offer's,
 * so it stays a change, and the turn is told the one way there (`linkNoteFor`, IMO12). Only what
 * was said last reads this way: further up, a change is to what was said last (AR5). Every other
 * offer's reading stands as read.
 */
function takenAsOffered(
  offer: OfferRow,
  reply: OfferReply,
  words: string
): OfferReply {
  if (offer.action !== "link" || reply.kind !== "change") return reply;
  // This chat and the one offered are the only ones the code is for.
  const ours = new Set([offer.channel, offer.slots.channel]);
  return chatsNamedIn(words).every((chat) => ours.has(chat))
    ? { kind: "run", pick: 1 }
    : reply;
}

/** What the list alone settles: a bare yes, or a number from the card. */
function listedReply(
  offer: OfferRow,
  card: OpenOffer | undefined,
  words: string
) {
  if (card) return readOfferReply(words, card);
  return isBareYes(words) ? ({ kind: "run", pick: 1 } as const) : undefined;
}

/**
 * A choice of the question of whom a count includes (QCN51), read in code as a card's pick is: a
 * tap, which says its button's words in whichever language it went in (QCN61), a number, an ordinal
 * or the start of a choice's own words. Only for the question they tapped or swiped, or that is
 * still the last thing we said (QCN57): further up it is the decision layer's to read. Its pick is
 * the choice's place; the start it runs reads which from their words again.
 */
async function quietChoiceReply(offer: OfferRow, words: string) {
  if (!isQuietScopeOffer(offer)) return undefined;
  const { plane } = await productionComposition.source.effective();
  const scope = quietPickIn(words, plane.copy.tasks);
  return scope === undefined
    ? undefined
    : ({ kind: "run", pick: quietScopes.indexOf(scope) + 1 } as const);
}

/** The offer a tap or a swipe-reply in this burst named, by the link the door kept. */
async function linkedOffer(
  conversationId: string,
  fromId: bigint,
  now: number
) {
  const refs = await inboundRefsFrom(db, { conversationId, fromId });
  const links = await linksOf(db, { conversationId, refs });
  const offerId = links.findLast(({ offerId: id }) => id !== null)?.offerId;
  if (!offerId) return undefined;
  const row = await readOffer(db, offerId);
  // A tap names its offer whatever was said since; a link's [Yes] takes it however late (IMO12),
  // and the question of whom to count while a button of ours stands (QCN63); only an offer of this
  // conversation, never another chat's (QCN65).
  return row?.conversationId === conversationId && namedOfferStands(row, now)
    ? row
    : undefined;
}

/**
 * The offer they may be answering, and what their reply comes to. Nothing when nothing stands that
 * this could take up. A reply longer than a few words is a message of its own.
 */
export async function replyToOffer(input: {
  readonly conversationId: string;
  /** The first message being answered now. */
  readonly beforeId: bigint;
  /** What they said, their own words only. */
  readonly words: string;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** The turn's view of the prompt registry, read when a question is asked. */
  readonly prompts: () => Promise<RegistryView>;
  readonly channel: ConversationRef["channel"];
}): Promise<
  | {
      readonly offer: OfferRow;
      readonly reply: OfferReply;
      /** A tap or a swipe on the offer's own message named it (QCN63). */
      readonly linked?: true;
    }
  | undefined
> {
  const now = Date.now();
  const words = input.words.trim();
  const short =
    words !== "" && words.split(/\s+/u).length <= offerReplyMostWords;
  // What they swiped to reply to or tapped names it; else what we said last, if it offered.
  const linked = await linkedOffer(
    input.conversationId,
    input.beforeId,
    now
  ).catch((cause: unknown) => {
    logFailure("offer link", cause);
    return undefined;
  });
  const named =
    linked ??
    (await openOfferBefore(db, {
      conversationId: input.conversationId,
      beforeId: input.beforeId,
      now,
      late: true,
    }));
  const how = linked === undefined ? {} : ({ linked: true } as const);
  if (named) {
    if (!short) return { offer: named, reply: { kind: "other" }, ...how };
    const card = cardOfferOf(named);
    const listed =
      listedReply(named, card, words) ??
      (await quietChoiceReply(named, words).catch((cause: unknown) => {
        logFailure("offer quiet choice", cause);
        return undefined;
      }));
    if (listed) return { offer: named, reply: listed, ...how };
    return {
      ...how,
      offer: named,
      reply: takenAsOffered(
        named,
        await askAboutOffer({
          ...input,
          line: card ? offerLineOf(card) : named.line,
          card,
          words,
        }),
        words
      ),
    };
  }
  if (!short || isBareYes(words)) return undefined;
  // An alert, help or a job's ending further up that still stands: "yes, get it" three messages on
  // (C-08). Never a bare yes, which answers what we said last, and only on a clear answer.
  const [standing] = await standingOffers(db, {
    conversationId: input.conversationId,
    now,
    sources: ["watch", "help", "failure", "forward", "voice"],
  });
  // A job's failure offer lapses once a later message of theirs was answered (OJ-4).
  if (
    standing &&
    !(
      standing.source === "failure" &&
      (await restartOfferLapsed({
        conversationId: input.conversationId,
        offer: standing,
      }))
    )
  ) {
    // The question of whom to count further up is read here as every offer further up is, by the
    // decision layer and never in code (QCN57): once anything of ours came after it, "2" or "the
    // first" may answer that instead (AR5, SAF30).
    const card = cardOfferOf(standing);
    const reply = await askAboutOffer({
      ...input,
      line: `Earlier: ${standing.line}`,
      card,
      words,
    });
    // Only a plain take-up reaches back past what we said last (AR5): a change is to what was said
    // last, so a change to a job read as taking up an earlier offer to connect sent a link nobody
    // asked for. A link offer further up is no different: its change is never taken as offered.
    if (reply.kind === "run") {
      return { offer: standing, reply };
    }
  }
  return keptPickOffer({ ...input, words, now });
}

/**
 * "Get me the second one" after a card's offer has run out (GAP-16): the newest finished job's kept
 * picks, while the market keeps messages, when their words name one of them and nothing else could,
 * and only while that card is still the last thing we said (SAF30, F1). Once anything of ours came
 * after it, "the second one" may answer that instead, so it goes to the model as a message of its
 * own, which can still take a pick from the card with its tools.
 */
async function keptPickOffer(input: {
  readonly conversationId: string;
  /** The first message being answered now. */
  readonly beforeId: bigint;
  readonly words: string;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** The turn's view of the prompt registry, read when a question is asked. */
  readonly prompts: () => Promise<RegistryView>;
  readonly channel: ConversationRef["channel"];
  readonly now: number;
}) {
  if (
    !/\b(?:one|first|second|third|fourth|fifth|sixth|1st|2nd|3rd|[4-6]th|number|option|#\s?\d|pick)\b/iu.test(
      input.words
    )
  ) {
    return undefined;
  }
  const [set] = await resultSetsOf(db, {
    conversationId: input.conversationId,
    now: input.now,
    limit: 1,
  });
  if (!set?.messageKey) return undefined;
  const last = await lastSaidCarries(db, {
    conversationId: input.conversationId,
    beforeId: input.beforeId,
    messageKey: set.messageKey,
  }).catch((cause: unknown) => {
    // Unread, it is not shown to be last: the model reads the message (SAF30).
    logFailure("kept pick last said", cause);
    return false;
  });
  if (!last) return undefined;
  const card: OpenOffer = {
    kind: set.action,
    label: set.label.slice(0, 60) || "that",
    pick: set.pick,
    picks: [...set.picks],
  };
  const named = pickNamed(input.words, card);
  const reply: OfferReply =
    named === undefined
      ? await askAboutOffer({
          ...input,
          card,
          line: `Earlier the assistant showed them a card of ${set.label}, and any of these can still be taken to the step before payment.`,
          pickMustBeNamed: true,
        })
      : { kind: "run", pick: named };
  if (reply.kind !== "run") return undefined;
  const offer = await keepOffer(db, {
    conversationId: input.conversationId,
    userId: set.userId,
    market: set.market,
    channel: input.channel,
    errandId: set.errandId ?? undefined,
    source: "card",
    action: set.action,
    label: set.label,
    line: `Earlier you showed them a card of ${set.label}.`,
    picks: set.picks,
    pick: set.pick,
    now: input.now,
  });
  return { offer, reply };
}

/**
 * Starts what the offer says on the pick or errand they said yes to, says so in fixed words, and
 * ends the turn, with no model. "started" when it is under way; anything else and nothing was said,
 * so the turn goes on to the model with tools on and the offer in its note, which can say why.
 */
export async function runOffer(input: {
  readonly offer: OfferRow;
  readonly pick: number;
  readonly words: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly triage: string;
  readonly stages: Readonly<Record<string, number>>;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** A tap or a swipe on the offer's own message named it (`replyToOffer`'s `linked`, QCN63). */
  readonly linked?: boolean | undefined;
}): Promise<"started" | "not_started"> {
  // A yes to what only a model can do is taken here, once, and the turn goes on to do it with the
  // offer's tool and values in its note.
  if (!actionsRunInCode.has(input.offer.action)) {
    // The question of whom to count keeps whose take this was, so the start knows its own turn won
    // it and a later turn's second answer starts nothing (QCN58); a tap on it is taken while a
    // button of ours stands, as early as late (QCN63).
    await takeOffer(db, {
      offerId: input.offer.id,
      now: Date.now(),
      takenBy: isQuietScopeOffer(input.offer) ? input.turnKey : undefined,
      named: input.linked,
    }).catch((cause: unknown) => {
      logFailure("offer take", cause);
    });
    traceMetric("offer.taken", 1, {
      market: input.market,
      kind: input.offer.action,
      id: input.offer.source,
    });
    return "not_started";
  }
  // Read again by a retry or a sweep: the job is under way and they were told.
  if (
    (await jobStartedBy(db, {
      conversationId: input.conversationId,
      turnKey: input.turnKey,
    })) !== undefined
  ) {
    await markBurstDispatched(db, input.turnKey);
    return "started";
  }
  // Their yes takes it once, whoever read it first.
  const taken = await takeOffer(db, {
    offerId: input.offer.id,
    now: Date.now(),
  });
  if (!taken) return "not_started";
  const started =
    input.offer.action === "restart" || input.offer.action === "keep_going"
      ? await runRestart(input)
      : input.offer.action === "chain"
        ? await runChain(input)
        : input.offer.action === "link"
          ? await runLink(input)
          : await runPick(input);
  if (started !== "started") {
    // Nothing started on it, so it stands as it did for whatever reads it next.
    await reopenOffer(db, input.offer.id).catch((cause: unknown) => {
      logFailure("offer reopen", cause);
    });
    return "not_started";
  }
  traceMetric("offer.taken", 1, {
    market: input.market,
    kind: input.offer.action,
    id: input.offer.source,
  });
  // A run of an automation asks its next commit step on its own, now (decision AT4).
  afterOfferTakenSoon({ offer: input.offer, pick: input.pick });
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("offer turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "started";
}

/** The sites a held document's remake offer is bound to leave out (SCP3), from its slot. */
function leaveOutOf(slots: OfferSlots) {
  const sites = z
    .string()
    .safeParse(slots.leaveOut)
    .data?.split(",")
    .map((site) => site.trim())
    .filter((site) => site !== "");
  return sites === undefined || sites.length === 0 ? undefined : sites;
}

async function runRestart(
  input: Parameters<typeof runOffer>[0]
): Promise<"started" | "not_started"> {
  if (!input.offer.errandId) return "not_started";
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "offer", triage: input.triage, offer: input.offer.action },
  });
  const outcome = await restartErrand({
    errandId: input.offer.errandId,
    how: input.offer.action === "keep_going" ? "keep_going" : "restart",
    conversation: input.conversation,
    stack: input.stack,
    ctl: input.ctl,
    words: input.words,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    key: `${input.turnKey}:reply:errand-${input.offer.errandId}`,
    // A held document's remake leaves out the sites its offer was bound to (SCP3).
    leaveOut: leaveOutOf(input.offer.slots),
  });
  return outcome.outcome;
}

/**
 * A yes to the one offer of another chat (IMO5): the code of ID1 and where to send it, in fixed
 * words, as this turn's answer. Nothing reaches that chat: they send the code from it themselves.
 */
async function runLink(
  input: Parameters<typeof runOffer>[0]
): Promise<"started" | "not_started"> {
  // The slot as the offer's sender kept it, read against the channels a link can join.
  const channel = linkableChannelSchema.safeParse(
    input.offer.slots.channel
  ).data;
  if (channel === undefined) return "not_started";
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "offer", triage: input.triage, offer: input.offer.action },
  });
  const said = await startCodeForOffer({
    conversationId: input.conversationId,
    channel,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
  });
  return said ? "started" : "not_started";
}

/** Each chat as the link note names it: one of its seed's own values (`note/offer.link`). */
const linkNoteChannel = {
  imessage: "iMessage",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
} as const satisfies Readonly<Record<LinkableChannel, string>>;

/**
 * What a turn is told where its words answer the one offer of another chat and code did not take
 * them up (IMO12): a reply that asks about it or changes it, a yes whose code could not be made, or
 * a spoken answer, which code does not read (only typed words are, CC1), found on what was said
 * last however late. No tool links chats, so a model left to it could only promise a code, make one
 * up or refuse: the note, in the registry's words, says the one way there ("link iMessage", which
 * the door answers with the code) and that nothing is made up. Undefined on any other turn, or where
 * it cannot be read. Never throws.
 */
export async function linkNoteFor(input: {
  /** What code read their words as, against the offer it found, if it read them. */
  readonly offered:
    | { readonly offer: OfferRow; readonly reply: OfferReply }
    | undefined;
  /** What they sent was spoken, so code read no words of it. */
  readonly spoken: boolean;
  readonly conversationId: string;
  /** The first message being answered now. */
  readonly beforeId: bigint;
  /** The turn's view of the prompt registry. */
  readonly prompts: RegistryView;
}): Promise<RegisteredText | undefined> {
  try {
    const offer =
      input.offered?.offer ??
      (input.spoken
        ? await openOfferBefore(db, {
            conversationId: input.conversationId,
            beforeId: input.beforeId,
            now: Date.now(),
            late: true,
          })
        : undefined);
    if (offer?.action !== "link") return undefined;
    const channel = linkableChannelSchema.safeParse(offer.slots.channel).data;
    if (channel === undefined) return undefined;
    return input.prompts.text("note/offer.link", {
      channel: linkNoteChannel[channel],
    });
  } catch (cause) {
    logFailure("link note", cause);
    return undefined;
  }
}

/** A chain's [Start], or a yes to one of its questions: its conductor takes it (8A, CH2). */
async function runChain(
  input: Parameters<typeof runOffer>[0]
): Promise<"started" | "not_started"> {
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "offer", triage: input.triage, offer: input.offer.action },
  });
  return answerChainOffer({
    offer: input.offer,
    conversation: input.conversation,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
  });
}

/** The browser on the pick's page, to the step before payment (CC1). */
async function runPick(
  input: Parameters<typeof runOffer>[0]
): Promise<"started" | "not_started"> {
  const card = cardOfferOf(input.offer);
  if (!card) return "not_started";
  const job = offerJob(card, input.pick);
  if (!job) return "not_started";
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, input.market);
  if (!market) return "not_started";
  const grantedTools = await grantForKind(input.stack, input.ctl, "browser");
  // It came down to handing back what it has, so it could find nothing to hand back.
  if (grantedTools.length <= 1) return "not_started";
  const kind = workerKinds.browser;
  const now = Date.now();
  // Their yes, in their words, beside what it says yes to, for the judge to read: the words of
  // their reply, as their turn's record holds them, framed as theirs (registry batch 7b, PRG238).
  const asked = [
    ...job.asked,
    { framed: framedFromPerson(input.words), joined: "\n" },
  ] as const;
  const created = await createTask(db, {
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    channel: input.conversation.channel,
    subjectHash: input.subject,
    originTurnKey: input.turnKey,
    originMessageId: await providerIdOfInbound(db, input.inboundId),
    kind: "browser",
    label: job.label,
    asked,
    vouchedHosts: job.vouchedHosts,
    told: job.told,
    // The job's words, as the row keeps them in plain text, from this turn's view.
    prompts: await promptsFor({
      market: input.market,
      turnKey: input.turnKey,
    }),
    grantedTools,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(now + kind.deadlineMs),
    askedMicros: kind.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(input.market, input.subject),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: {
      label: job.label,
      plan: {
        kind: "browser",
        label: job.label,
        vouchedHosts: job.vouchedHosts,
      },
    },
  });
  if (created.outcome === "refused") return "not_started";
  const rootId = created.root.id;
  // Their yes is to exactly this pick, its cart and its checkout, kept for the browser's gate so
  // those steps go with no question, bound to its site and price (decision RR4).
  await keepOfferPass(rootId, card, input.pick);
  // From here it is under way, so whatever fails below, no model starts it a second time: the
  // sweep sends a line still owed, and its worker starts within a minute.
  try {
    await sayItStarted({ ...input, rootId, job, plane });
  } catch (cause) {
    logFailure("offer line", cause);
  }
  silenceLaterFor(rootId);
  // Its worker goes from this server's own tick, and the sweep starts it within a minute if not.
  tickSoon();
  return "started";
}

/** The turn's record, and the one line in fixed words that it started. */
async function sayItStarted(
  input: Parameters<typeof runOffer>[0] & {
    readonly rootId: string;
    readonly job: NonNullable<ReturnType<typeof offerJob>>;
    readonly plane: Awaited<
      ReturnType<typeof productionComposition.source.effective>
    >["plane"];
  }
) {
  const { rootId, job, plane } = input;
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "offer", triage: input.triage, offer: input.offer.action },
  });
  const line = fillName(
    plane,
    plane.copy.tasks.offerTaken
      .replaceAll("{{site}}", job.site)
      .replaceAll("{{item}}", job.item)
  );
  const { text } = guardOutput(
    settleCase(line),
    guardLinesFor(plane, input.market)
  );
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    key: `${input.turnKey}:reply:task-${rootId}`,
    body: text,
    bubbles: [text],
    retryFailed: true,
  });
}
