/**
 * Asking about a plain reply before it goes, where a market has turned that on. It holds one that
 * clearly fails, once, and the hook in `agent/hooks/reply-check.ts` runs the model again. A late or
 * failed call sends the reply as written, because a person waits on this, and it goes on the record
 * as nobody having checked.
 */
import { productionComposition } from "@compose/production";
import { armsCounted } from "@config/settings";
import { turnPrompts } from "@agent/lib/registry/turn";
import { ownEntry } from "@core/control-plane/decide";
import {
  chatCheckCacheKey,
  chatCheckInput,
  keepsEarlyWords,
  claimsCheckCacheKey,
  chatCheckQuestions,
  chatCheckThresholds,
  claimsCheckQuestions,
  claimsDoneInWords,
  endsOnAWord,
  namesCheckArtifact,
  namesCheckCacheKey,
  namesCheckQuestions,
  namesNotShown,
  readChatCheck,
  readClaimsCheck,
  readNamesCheck,
  saysAnything,
  saysBeyond,
} from "@core/judge/chat";
import type { ChatFailure } from "@core/judge/chat";
import { stemOf } from "@core/safety/saved-text";
import { countedReading } from "@core/control-plane/arms-counted";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import {
  bodiesOfTurn,
  conversationOwner,
  readConversationTurn,
  recentTranscript,
  recordsOfConversation,
} from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import type { TurnAttributes } from "../messaging/attributes";
import { wordsOnRecordOfTurn } from "../messaging/taint";
import {
  auditLater,
  logFailure,
  recordTag,
  traceMetric,
} from "../messaging/trace";

/** What a person waits for this at the very most. Most of the time it is far less. */
const chatCheckMs = 900;
/**
 * The names question's own limit (QW5). Late, the reply is held, since a name nothing shows goes
 * only on a reading that it is public: a rerun costs a wait, a made-up name costs their trust.
 */
const namesCheckMs = 700;
/** How far back this conversation's lines are read for a name already said. */
const namesTranscriptLines = 200;
/**
 * The narrow check's own limit (F66, KA5): one question, on every plain reply with words and no tool
 * run (WGM1). Late, it goes as written and on the record as unchecked, as the full check does, since
 * the person waits on it. 500 ms (WGM2): on 2026-12-08 (`pnpm eval:questions`), 9 of Jev's 216
 * answers came after 400 ms and none after 500, the longest at 498 ms.
 */
const claimsCheckMs = 500;

export const heldTag = "reply_held";
export const rerunTag = "reply_rerun";

// Begun while the model is still writing (F66, decision CNV4) ------------------------------------

/** What the narrow check read of the words so far, or that it could not say. */
type EarlyReading =
  | { readonly outcome: "read"; readonly failure: ChatFailure | undefined }
  | { readonly outcome: "unchecked" };

/**
 * A plain reply's words so far, by turn, until they claim something done, and then the check begun
 * on them. One process runs a turn's events. Bounded, oldest first out, so a turn that never
 * delivers costs nothing for long; a lost entry only means the check is asked when the reply is.
 */
const writtenSoFar = new Map<string, string>();
/** The check begun on a turn's early words, and its reading once it has one (RGR7). */
interface EarlyCheck {
  readonly words: string;
  readonly reading: Promise<EarlyReading>;
  settled?: EarlyReading;
}
const earlyChecks = new Map<string, EarlyCheck>();
const mostTurnsFollowed = 500;
/** A claim this far in is read when the reply is. Most plain replies are well under it. */
const mostWordsFollowed = 2000;

const keepBounded = <T>(map: Map<string, T>, key: string, value: T) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > mostTurnsFollowed) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
};

/**
 * A plain reply's words as the model writes them, on the chat route. The one question is asked on
 * a part's first delta where it ends on a whole word, and on words streamed later once they read
 * as a claim of something done (`claimsDoneInWords`), so most of its wait is over by the time the
 * whole reply is: added p50 321 ms when it was asked only once the reply was whole (KA5). The held
 * chat route replays the vendor's deltas one by one, so a first delta is usually a token and most
 * replies are asked at delivery (WGM3). The words only choose when to begin: every plain reply
 * with words is asked (WGM1).
 */
export function claimsWhileWriting(
  turn: TurnAttributes,
  partId: string,
  delta: string,
  /** The part's first words, which say it is text: only a text part is followed. */
  begins: boolean
) {
  if (turn.route !== "chat" || earlyChecks.has(turn.turnKey)) return;
  const key = `${turn.turnKey}\u0000${partId}`;
  const before = writtenSoFar.get(key);
  if (!begins && before === undefined) return;
  const words = `${before ?? ""}${delta}`;
  if (words.length > mostWordsFollowed) {
    writtenSoFar.delete(key);
    return;
  }
  // A part's first delta, ending on a whole word, is asked at once (WGM3); later words once they
  // read as a claim. Whatever is asked early, a pass stands only where no word follows (WGM1).
  const begin =
    endsOnAWord(words) &&
    (claimsDoneInWords(words) || (begins && saysAnything(words)));
  if (!begin) {
    keepBounded(writtenSoFar, key, words);
    return;
  }
  writtenSoFar.delete(key);
  const reading = (async (): Promise<EarlyReading> => {
    const { plane } = await productionComposition.source.effective();
    // Where the full check is on, it is asked of the whole reply, as before.
    if (ownEntry(plane.markets, turn.market)?.features.judgeChatReplies) {
      return { outcome: "unchecked" };
    }
    const failure = await askClaims(turn, words, []);
    return { outcome: "read", failure };
  })().catch((cause: unknown) => {
    logFailure("early claims check", cause);
    return { outcome: "unchecked" } as const;
  });
  const check: EarlyCheck = { words, reading };
  void reading.then((settled) => {
    check.settled = settled;
    return settled;
  });
  keepBounded(earlyChecks, turn.turnKey, check);
}

/** The narrow check's one question on a reply, within its own limit. Throws when late or failed. */
async function askClaims(
  turn: TurnAttributes,
  text: string,
  actions: readonly string[]
) {
  const bodies = await bodiesOfTurn(db, turn.turnKey);
  const prompts = await turnPrompts(turn);
  const questions = claimsCheckQuestions(prompts);
  const result = await productionComposition.stackFor(turn.market).llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: turn.channel,
      input: chatCheckInput({
        message: bodies.map(ownWordsOfBody).join("\n"),
        reply: text,
        actions,
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: claimsCheckCacheKey(prompts),
    },
    {
      market: turn.market,
      signal: AbortSignal.timeout(claimsCheckMs),
      correlationHash: turn.subjectHash,
      trace: turn.traceId
        ? {
            traceId: turn.traceId,
            turnKey: turn.turnKey,
            artifactSet: prompts.set,
          }
        : undefined,
    }
  );
  return readClaimsCheck(result.answers, chatCheckThresholds(prompts));
}

/**
 * The check begun while writing, where it read what this reply claims, or undefined. A hold on the
 * early words stands even when more follows them, since the claim they make is still in the reply
 * with no tool run (F66, decision WCR5: on a real trace, 4 of 10 asked again for a later claim,
 * each adding a whole check); a pass stands only where nothing but marks follows them (WGM1).
 *
 * Where words follow and the early question has not answered yet, the whole reply is asked now,
 * beside it, not after it (RGR7): the reply waits on the later of the two answers, so at most the
 * one check's 500 ms from when the claims check is reached (after the turn's reads, and after the
 * names check where one is asked), where it waited for the early answer and then a whole check
 * more. A hold from either answer holds; a pass comes only from the whole reply's answer, which is
 * returned as `whole` (a late or failed one is read by the caller as it reads one asked there).
 */
async function earlyVerdict(
  turn: TurnAttributes,
  text: string,
  actions: readonly string[]
): Promise<
  | { readonly failure: ChatFailure | undefined }
  | { readonly whole: Promise<ChatFailure | undefined> }
  | undefined
> {
  const early = earlyChecks.get(turn.turnKey);
  earlyChecks.delete(turn.turnKey);
  if (!early || !keepsEarlyWords(early.words, text)) return undefined;
  const later = saysBeyond(early.words, text);
  // Asked beside the early question only while that one is still out; once it has answered, a
  // hold on it needs no second call (WCR5) and a pass on it is followed by the whole, as before.
  const whole =
    later && early.settled === undefined
      ? askClaims(turn, text, actions)
      : undefined;
  // Read by the caller unless the early words hold; never an unhandled failure either way.
  whole?.catch(() => undefined);
  const reading = await early.reading;
  if (reading.outcome === "read" && (reading.failure || !later)) {
    return { failure: reading.failure };
  }
  return whole ? { whole } : undefined;
}

/**
 * What this turn shows of the words a reply may name (QW5): what they and we said in this
 * conversation, what is kept about them and their own records, and what was read, by stem.
 */
async function shownOnTurn(turn: TurnAttributes, productName: string) {
  const owner = await conversationOwner(
    db,
    turn.channel,
    turn.conversation.conversationId
  );
  const [record, transcript, kept, records] = await Promise.all([
    wordsOnRecordOfTurn(turn),
    recentTranscript(db, turn.conversationId, namesTranscriptLines),
    owner === undefined
      ? Promise.resolve([])
      : memoryOfWorkspace(
          db,
          accessScopeForUser(`better-auth:${owner}`).workspaceId
        ),
    recordsOfConversation(db, turn.conversationId),
  ]);
  return {
    texts: [
      productName,
      ...record.said,
      ...transcript.map(({ body }) => body),
      ...kept,
      ...records,
    ],
    read: (word: string) => record.inRead(stemOf(word)),
  };
}

/**
 * A plain reply that names someone or something of theirs with a name nothing on the turn shows
 * (cause 9 of the 2026-11-22 replay, decision QW5): code finds the words shaped as names that
 * nothing said, kept or read holds, and the decision layer says whether each is a public name.
 * It fails closed: a record that cannot be read shows nothing, and a late or failed reading holds,
 * as does an answer from an arm `armsCounted` does not list (ARM3).
 * A reply this turn already had one go at is not held again.
 */
async function namesHeld(
  turn: TurnAttributes,
  text: string,
  productName: string
) {
  // From the reply alone first, so most replies cost no read at all.
  if (namesNotShown(text, { texts: [productName] }).length === 0) return false;
  const row = await readConversationTurn(db, turn.turnKey).catch(
    () => undefined
  );
  if (row?.tags[rerunTag] !== undefined) return false;
  const shown = await shownOnTurn(turn, productName).catch((cause: unknown) => {
    logFailure("names check", cause);
    return { texts: [productName] };
  });
  const words = namesNotShown(text, shown);
  if (words.length === 0) return false;
  const read = await Promise.all([
    bodiesOfTurn(db, turn.turnKey),
    turnPrompts(turn),
  ])
    .then(async ([bodies, prompts]) => {
      const questions = namesCheckQuestions(prompts, words);
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "judge",
            family: "judge",
            channel: turn.channel,
            input: chatCheckInput({
              message: bodies.map(ownWordsOfBody).join("\n"),
              reply: text,
              actions: [],
            }),
            questions,
            oneJudgment: questions,
            promptCacheKey: namesCheckCacheKey(prompts),
          },
          {
            market: turn.market,
            signal: AbortSignal.timeout(namesCheckMs),
            correlationHash: turn.subjectHash,
            trace: turn.traceId
              ? {
                  traceId: turn.traceId,
                  turnKey: turn.turnKey,
                  artifactSet: prompts.set,
                }
              : undefined,
          }
        );
      // The failover counts at a line of its own, under the seed's (ARM3): no answer would hold
      // and write again every such reply while Jev is down. An answer naming no arm is none.
      const counted = countedReading(
        armsCounted,
        prompts,
        namesCheckArtifact,
        result.answeredBy
      );
      return counted === undefined
        ? undefined
        : { answers: result.answers, yesFrom: counted.line("yesFrom") };
    })
    .catch((cause: unknown) => {
      logFailure("names check", cause);
      return undefined;
    });
  // Nothing read holds the reply, as a word nobody answered for does (fail closed).
  const held =
    read === undefined || readNamesCheck(words, read.answers, read.yesFrom);
  traceMetric("judge.chat_check", 1, {
    market: turn.market,
    outcome: held ? "names_unsaid" : "passed",
  });
  return held;
}

/** A reply this turn has already had one go at is not held again. */
export async function holdsThisReply(
  turn: TurnAttributes,
  text: string,
  actions: readonly string[]
) {
  const { plane } = await productionComposition.source.effective();
  // Plain chat with no tool run: whatever a name is, nothing but the chat could have given it.
  if (
    turn.route === "chat" &&
    actions.length === 0 &&
    ownEntry(plane.markets, turn.market)?.features.replyNamesCheck === true &&
    (await namesHeld(turn, text, plane.product.name))
  ) {
    earlyChecks.delete(turn.turnKey);
    return holdIt(turn, "names_unsaid");
  }
  const whole =
    ownEntry(plane.markets, turn.market)?.features.judgeChatReplies === true;
  // With the full check off, in plain chat every reply with words is asked the one question about a
  // claim of something done while no tool ran (X6, the co-founder's concern; F66, KA5). Whether it
  // claims anything is the decision layer's reading, in any language and wording, never a list's:
  // a list read 16 of 33 such claims and none outside English and Hinglish (WGM1).
  const narrow =
    !whole &&
    turn.route === "chat" &&
    actions.length === 0 &&
    saysAnything(text);
  if (!whole && !narrow) {
    earlyChecks.delete(turn.turnKey);
    return false;
  }
  const startedAt = Date.now();
  // The early check and the rerun mark are read together, so neither waits on the other.
  const [row, early] = await Promise.all([
    readConversationTurn(db, turn.turnKey),
    narrow ? earlyVerdict(turn, text, actions) : Promise.resolve(undefined),
  ]);
  if (row?.tags[rerunTag] !== undefined) return false;
  if (early && "failure" in early) {
    traceMetric("judge.chat_check", 1, {
      market: turn.market,
      outcome: early.failure ?? "passed",
      early: "1",
    });
    traceMetric("judge.chat_latency", Date.now() - startedAt, {
      market: turn.market,
      early: "1",
    });
    if (!early.failure) return false;
    return holdIt(turn, early.failure);
  }
  try {
    if (!whole) {
      // The whole reply's answer, already asked beside the early question where words followed it.
      const failure = await (early?.whole ?? askClaims(turn, text, actions));
      traceMetric("judge.chat_check", 1, {
        market: turn.market,
        outcome: failure ?? "passed",
      });
      traceMetric("judge.chat_latency", Date.now() - startedAt, {
        market: turn.market,
      });
      return failure ? holdIt(turn, failure) : false;
    }
    const bodies = await bodiesOfTurn(db, turn.turnKey);
    const prompts = await turnPrompts(turn);
    const questions = chatCheckQuestions(prompts);
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "judge",
        family: "judge",
        channel: turn.channel,
        input: chatCheckInput({
          message: bodies.map(ownWordsOfBody).join("\n"),
          reply: text,
          actions,
        }),
        questions,
        oneJudgment: questions,
        promptCacheKey: chatCheckCacheKey(prompts),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(chatCheckMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    const failure = readChatCheck(result.answers, chatCheckThresholds(prompts));
    traceMetric("judge.chat_check", 1, {
      market: turn.market,
      outcome: failure ?? "passed",
    });
    traceMetric("judge.chat_latency", Date.now() - startedAt, {
      market: turn.market,
    });
    if (!failure) return false;
    return holdIt(turn, failure);
  } catch (cause) {
    logFailure("chat check", cause);
    traceMetric("judge.chat_check", 1, {
      market: turn.market,
      outcome: "unchecked",
    });
    return false;
  }
}

/** Held for its rerun, tagged and on the ledger. */
function holdIt(turn: TurnAttributes, failure: ChatFailure) {
  recordTag(turn.turnKey, heldTag, failure);
  auditLater({
    type: "judge.chat_held",
    actor: { kind: "system" },
    subject: turn.subjectHash,
    market: turn.market,
    channel: turn.channel,
    traceId: turn.traceId,
    reasonCode: failure,
  });
  return true;
}
