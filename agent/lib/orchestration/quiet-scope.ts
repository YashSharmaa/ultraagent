/**
 * Before a count of who they have gone quiet with, one short question: whom to include (decisions
 * QCN50 to QCN53; the founder, 2026-12-04, after his own "Who have I gone quiet with in the last
 * three months?" listed cold recruiter and course-seller mail beside real people: "ask users for
 * gone quiet before that to include news letters sellers etc or only people or something").
 *
 * Asked only where their own words leave it open, read on the decision layer (`quietAskReading`,
 * never a word list), and never for a count joined to their calendar, which is about people by
 * construction. The question is an offer of ours, a tool offer bound to the job's own words as a
 * deep dive's plan is (SXSY2-15), so a tap, a number, an ordinal, a choice's own words or a typed
 * answer starts the job through `start_task` (F88, KA4), with the scope as data on the job's own
 * rows (`DerivedBrief.people`), which the count reads and no worker writes. Once per ask: while a
 * question of this kind stands unanswered it is never put again, and the same ask counts the first
 * choice, the one most meant. One answer, one job (QCN58, QCN67): every start that makes a job for
 * an ask with a question in its time claims that question first, by one atomic update, and a start
 * that loses the claim starts nothing and says nothing. Asked only where
 * their mail is connected, in the language their ask was in where the copy has it (QCN60, QCN61),
 * and standing a few minutes (QCN59). A reading that fails or is late asks nothing, and the job
 * starts as the count was before. Never throws.
 */
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { ControlPlane } from "@core/control-plane/types";
import type { OfferSlots } from "@core/errands/model";
import { offerKey } from "@core/living/keys";
import type { ButtonRows } from "@core/ports/channel";
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import {
  quietAnswerReading,
  quietAskReading,
  quietPickIn,
  quietScopes,
  quietWordsIn,
} from "@core/records/scope";
import type { QuietScope } from "@core/records/scope";
import { isBareYes } from "@core/turn/offer";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { languageKeyOf } from "@core/turn/language";
import { guardOutput } from "@core/turn/output-guard";
import { settleCase } from "@core/turn/style-guard";
import { firstHolderOf } from "@core/work/providers";
import { db } from "@db";
import {
  quietOfferAnswered,
  quietOfferChosen,
  quietOfferChosenLately,
  quietOfferReleased,
  quietOfferStanding,
  readOffer,
} from "@db/services/offers";
import type { OfferRow } from "@db/services/offers";
import { keepOfferFor } from "../errands/offers";
import type { TurnAttributes } from "../messaging/attributes";
import { sendOwed } from "../messaging/delivery";
import { logFailure, traceMetric } from "../messaging/trace";
import { providersOf } from "../work/providers";

/** Long enough for the decision layer; past it nothing is asked, and the job starts as before. */
const quietAskMs = 1500;
/**
 * A question another open turn took and has not bound to a job yet is read again this many times,
 * this far apart, before it is treated as bound (QCN67): long enough for that turn's start to make
 * its claim, never a wait without end.
 */
const takenRereads = 3;
const takenRereadMs = 150;
/**
 * How long the question stands for a typed reply (QCN59): long enough to read three buttons and
 * answer, short enough that a bare "2" much later is never taken as it. Past it, the same ask is
 * simply asked again. A tap or a swipe on the question names it by itself, so its own buttons stand
 * as long as every button of ours (`namedOfferStands`, QCN63).
 */
const quietQuestionStandsMs = 15 * 60_000;
/** The job's own words an offer binds, within an offer's bound value. */
const mostBoundChars = 2000;

/** What `start_task` hands back once the question went: nothing started, and the turn ends there. */
interface QuietAsked {
  readonly started: false;
  readonly note: string;
  readonly asked: true;
}

/** What a start of a count of who went quiet comes to: the question, or the scope to count. */
type QuietScopeOutcome =
  | { readonly kind: "asked"; readonly answer: QuietAsked }
  /** Nothing starts, and the model is told why: no mail to count (QCN60). */
  | {
      readonly kind: "held";
      readonly answer: { readonly started: false; readonly note: string };
    }
  | {
      readonly kind: "scope";
      readonly scope: QuietScope;
      /**
       * The question this start claimed for its choice before the job is made (QCN58, QCN67):
       * released again if the job is refused, so the question stands as it did.
       */
      readonly offerId?: string | undefined;
    };

type Outcome =
  | "asked"
  | "said"
  | "chosen"
  | "again"
  | "standing"
  | "no_mail"
  | "failed";

/** One decision-layer call, at the question's deadline; undefined where it failed or was late. */
async function decided<T>(
  turn: TurnAttributes,
  prompts: RegistryView,
  reading: {
    readonly request: DecideRequest;
    readonly read: (answers: readonly DecideAnswer[]) => T;
  }
): Promise<T | undefined> {
  try {
    const result = await productionComposition
      .stackFor(turn.market)
      .llm.decide(reading.request, {
        market: turn.market,
        signal: AbortSignal.timeout(quietAskMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      });
    return reading.read(result.answers);
  } catch (cause) {
    logFailure("quiet scope", cause);
    return undefined;
  }
}

/** The job's own words the question binds, so their choice starts that very job (SXSY2-15). */
function boundStart(
  start: {
    readonly label: string;
    readonly firstLine?: string | undefined;
    readonly assignment: string;
  },
  /** The language the question went in, which its answer is read against (QCN61). */
  language?: string
): OfferSlots {
  const slots: OfferSlots = {
    scope: "quiet",
    kind: "connector",
    label: start.label,
    assignment: start.assignment.slice(0, mostBoundChars),
  };
  const withLine =
    start.firstLine === undefined
      ? slots
      : { ...slots, first_line: start.firstLine };
  return language === undefined ? withLine : { ...withLine, language };
}

/**
 * Whether their chat draws buttons a tap answers; unknown is no, and the choices go as words. The
 * call names whose chat it is, as every channel call does: where a market stands at internal or
 * beta the port gate refuses a call that names no one, and the question then went to a Telegram
 * chat as numbered words with no buttons (the v0.33.29 gate's e2e-work, QCN70).
 */
async function drawsTaps(turn: TurnAttributes) {
  const capabilities = await productionComposition
    .stackFor(turn.market)
    .channel.capabilities(turn.conversation, {
      market: turn.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: turn.subjectHash,
    })
    .catch(() => undefined);
  return capabilities !== undefined && capabilities.buttons.callback !== "none";
}

/** The key the question goes under in a turn, which its offer is kept on too. */
const questionKey = (turn: TurnAttributes) => `${turn.turnKey}:reply:quiet`;

/** The question, sent with its choices, and the offer a choice takes up; undefined where it could not go. */
async function askWhom(input: {
  readonly turn: TurnAttributes;
  readonly plane: ControlPlane;
  readonly prompts: RegistryView;
  readonly start: Parameters<typeof boundStart>[0];
  /** Their ask, whose language the question goes in where the copy has it (QCN61). */
  readonly request: string;
}): Promise<QuietAsked | undefined> {
  const { turn, plane, prompts } = input;
  // The model's note is read before anything goes, so a seed this process lacks sends nothing.
  const note = prompts.text("note/records.quiet-asked").text;
  const asked = quietWordsIn(plane.copy.tasks, languageKeyOf(input.request));
  const { choices } = asked;
  const taps = await drawsTaps(turn);
  // Where no button is drawn (iMessage, and any chat that cannot), the choices are numbered words a
  // typed "1", "the first" or a choice's own words answer as a tap does (LM1).
  const words = taps
    ? asked.question
    : [
        asked.question,
        ...choices.map((choice, at) => `${String(at + 1)}. ${choice}`),
        asked.reply,
      ].join("\n");
  const { text } = guardOutput(
    settleCase(fillName(plane, words)),
    guardLinesFor(plane, turn.market),
    { personaOff: turn.personaOff }
  );
  const key = questionKey(turn);
  const offer = await keepOfferFor({
    conversationId: turn.conversationId,
    draft: {
      source: "help",
      action: "tool",
      tool: "start_task",
      label: input.start.label,
      line: text,
      slots: boundStart(input.start, asked.language),
      standsMs: quietQuestionStandsMs,
    },
    messageKey: key,
  });
  // Without its offer a tap could start nothing, so nothing is asked and the job starts now.
  if (offer === undefined) return undefined;
  const buttons: ButtonRows | undefined = taps
    ? choices.map((label, at) => [
        {
          kind: "callback" as const,
          label: label.slice(0, 64),
          value: offerKey(at + 1),
        },
      ])
    : undefined;
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key,
    body: text,
    bubbles: [text],
    buttons,
  });
  return { started: false, asked: true, note };
}

/**
 * A second answer of the choice a job already started on (QCN58): nothing starts, and the turn ends
 * on it with nothing new said, as on the question's own note.
 */
function answeredAgain(prompts: RegistryView): QuietScopeOutcome {
  return {
    kind: "asked",
    answer: {
      started: false,
      asked: true,
      note: prompts.text("note/records.quiet-again").text,
    },
  };
}

/** Whether their mail can be counted: a working holder, only one whose sign-in lapsed, or none. */
async function mailToCount(userId: string | undefined, market: string) {
  if (userId === undefined || userId === "") return undefined;
  const providers = await providersOf(userId, market);
  if (providers === undefined) return undefined;
  if (firstHolderOf(providers, "mail") !== undefined) return "working";
  return providers.mail.length > 0 ? "lapsed" : "none";
}

/** A slot of the question that only code writes, as a string, else undefined. */
function slotOf(offer: Pick<OfferRow, "slots">, name: string) {
  return z.string().safeParse(offer.slots[name]).data;
}

/**
 * Whom a connector job's count includes, or the question that asks it: undefined where the job is
 * no count of who went quiet, or its reading failed, and it starts as before with no scope. `request`
 * is their ask as the job reads it, `reply` this turn's own words alone, and `earlier` the ask of
 * the job just before this turn, if any, which a short "everything" or "just people" widens or
 * narrows. `start` is the job as `start_task` was given it, which the question binds; `userId`
 * whose mail it would read.
 */
export async function quietScopeOf(input: {
  readonly turn: TurnAttributes;
  readonly plane: ControlPlane;
  readonly prompts: RegistryView;
  readonly request: string;
  readonly reply: string;
  readonly earlier?: string | undefined;
  readonly start: Parameters<typeof boundStart>[0];
  readonly userId?: string | undefined;
}): Promise<QuietScopeOutcome | undefined> {
  const { turn, plane, prompts } = input;
  const outcome = (kind: Outcome) => {
    traceMetric("records.quiet_scope", 1, {
      market: turn.market,
      outcome: kind,
    });
  };
  const copy = plane.copy.tasks;
  const now = Date.now();
  // The question this turn answers: the one this turn's own take won, the one they tapped, or the
  // one that is still the last thing we said (QCN51, QCN57, QCN58). A reply that picks none goes on
  // as any start does.
  const read = await quietOfferAnswered(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    now,
  }).catch((cause: unknown) => {
    logFailure("quiet scope", cause);
    return undefined;
  });
  const found = read?.answered;
  // This turn and the open turns it steered into: a take by any of them is this start's own.
  const takers = read?.takers ?? [turn.turnKey];
  const answered = found?.offer;
  // Their newest words first: a tap or a number sent after another line of theirs is still it.
  const newest = input.reply.split("\n").findLast((line) => line.trim() !== "");
  // The choice a quiet count started on, typed again after something else we said, for a start
  // whose job is not the one the question bound: the decision layer's to read below (QCN62).
  let againLately = false;
  if (answered !== undefined) {
    const takenBy = slotOf(answered, "taken_by");
    const chose = slotOf(answered, "chose");
    // A take of this turn, or one an open turn it steered into made that no start has bound yet: a
    // take another turn's start already bound to its job is that job's, and this start is a second
    // one, never the question's first answer (QCN58, QCN69).
    const ours =
      answered.state === "taken" &&
      takenBy !== undefined &&
      takers.includes(takenBy) &&
      (takenBy === turn.turnKey || chose === undefined);
    // A question whose job another turn started is answered again only by a tap, a number or a
    // choice's own words: anything else is a new ask, never read against its choices and silenced.
    const startedElsewhere = !ours && chose !== undefined;
    // Where it is still to be answered, the newest line of the steered burst that is a choice: a tap
    // followed by "thanks" in one steered turn is the tap's choice, never the first one by default
    // (QCN69). A second start reads its own newest words alone.
    const inBurst = startedElsewhere
      ? undefined
      : input.reply
          .split("\n")
          .map((line) => quietPickIn(line, copy))
          .findLast((pick) => pick !== undefined);
    const inCode =
      (newest === undefined ? undefined : quietPickIn(newest, copy)) ??
      quietPickIn(input.reply, copy) ??
      inBurst;
    // A bare yes to the question takes its first choice, as a yes to any listed offer of ours takes
    // its first pick (F88, KA4): never a second reading, never "can't".
    const picked = startedElsewhere
      ? inCode
      : (inCode ??
        (newest !== undefined && isBareYes(newest)
          ? quietScopes[0]
          : undefined) ??
        (await decided(
          turn,
          prompts,
          quietAnswerReading(prompts, {
            question: answered.line,
            choices: quietWordsIn(copy, slotOf(answered, "language")).choices,
            reply: input.reply,
            channel: turn.channel,
          })
        )) ??
        // Their reply took the question up (its take is this turn's), and which choice it means
        // could not be read: the first, the one most meant, as a yes takes it.
        (ours ? quietScopes[0] : undefined));
    if (picked !== undefined) {
      // A tap or a swipe on the question claims it while its button stands, as early as late, and
      // only where no job has claimed it (QCN63).
      const claim = await claimed(answered, turn, picked, {
        now,
        named: found?.named,
        takers,
      });
      if (claim === "claimed") {
        outcome("chosen");
        return { kind: "scope", scope: picked, offerId: answered.id };
      }
      // The same choice again, a second tap or a retyped "1": its job is under way, and this turn
      // starts nothing and says nothing new, the tap's own acknowledgement being enough (QCN58).
      if (claim === "again") {
        outcome("again");
        return answeredAgain(prompts);
      }
      // Another choice than the one that started its job: a new ask, read below as one (QCN53).
    }
  } else {
    // The same choice typed again after something else we said, once a job started on it: never a
    // second job (QCN58). Read in code only to start nothing; never to start one (QCN57). Only for
    // the same count: the same job bound on the question, or an ask the decision layer reads as a
    // count of who went quiet (below), so a short pick from another list of ours that starts
    // another job is never silenced (QCN62).
    const again = newest === undefined ? undefined : quietPickIn(newest, copy);
    const lately =
      again === undefined
        ? undefined
        : await quietOfferChosenLately(db, {
            conversationId: turn.conversationId,
            now,
          }).catch((cause: unknown) => {
            logFailure("quiet scope", cause);
            return undefined;
          });
    if (
      again !== undefined &&
      lately !== undefined &&
      slotOf(lately, "chose") === again &&
      slotOf(lately, "taken_by") !== turn.turnKey
    ) {
      if (slotOf(lately, "label") === input.start.label) {
        outcome("again");
        return answeredAgain(prompts);
      }
      againLately = true;
    }
  }
  // Standing for the same ask again only inside the question's own minutes: a question past them,
  // even one a tap may still answer, is asked again, never counted on its first choice (QCN59).
  // Taken by a yes of any turn and bound to no job yet, it stands too: never asked again under a
  // take whose start is still to claim it (QCN67).
  const standing =
    (answered?.state === "open" && answered.expiresAt.getTime() > now
      ? answered
      : undefined) ??
    (await quietOfferStanding(db, {
      conversationId: turn.conversationId,
      now,
      takenWithinMs: quietQuestionStandsMs,
    }).catch((cause: unknown) => {
      logFailure("quiet scope", cause);
      return undefined;
    }));
  // A second start in the very turn that put the question starts nothing: only their choice does.
  if (standing?.messageKey === questionKey(turn)) {
    return {
      kind: "asked",
      answer: {
        started: false,
        asked: true,
        note: prompts.text("note/records.quiet-asked").text,
      },
    };
  }
  if (turn.inGroup === true) return undefined;
  const reading = await decided(
    turn,
    prompts,
    quietAskReading(prompts, {
      message: input.request,
      earlier: input.earlier,
      channel: turn.channel,
    })
  );
  // The same choice again for another job's start: a second count only where the decision layer
  // reads no count of who went quiet in it; unread, never a second count (QCN58, QCN62).
  if (againLately && reading?.quiet !== false) {
    outcome("again");
    return answeredAgain(prompts);
  }
  if (reading === undefined) {
    outcome("failed");
    return undefined;
  }
  if (!reading.quiet) return undefined;
  // A count of who went quiet reads their mail alone (QCN60): with none connected, the connect step
  // comes first, as with nothing connected at all; with only a lapsed one, the count says to sign in
  // again, as before, and nothing is asked. Unknown asks as before.
  const mail = await mailToCount(input.userId, turn.market);
  if (mail === "none") {
    outcome("no_mail");
    return {
      kind: "held",
      answer: {
        started: false,
        note: prompts.text("note/records.quiet-no-mail").text,
      },
    };
  }
  if (mail === "lapsed") return undefined;
  // An ask that says whom, or the same ask again, while the question is in its time: the job is the
  // question's, so it is made only once this start claimed the question, as a tap's is (QCN67);
  // with no question in its time it starts as any ask does, claiming nothing.
  if (standing !== undefined) {
    // Never twice in a row for one ask (QCN53): while the question stands unanswered, the same ask
    // counts the first choice, the one a person most likely means, and the read line says how to
    // change it.
    const scope = reading.said ?? quietScopes[0];
    const claim = await claimed(standing, turn, scope, { now, takers });
    if (claim !== "claimed") {
      outcome("again");
      return answeredAgain(prompts);
    }
    outcome(reading.said === undefined ? "standing" : "said");
    return { kind: "scope", scope, offerId: standing.id };
  }
  if (reading.said !== undefined) {
    outcome("said");
    return { kind: "scope", scope: reading.said };
  }
  const asked = await askWhom({
    turn,
    plane,
    prompts,
    start: input.start,
    request: input.request,
  }).catch((cause: unknown) => {
    logFailure("quiet scope", cause);
    return undefined;
  });
  if (asked === undefined) {
    outcome("failed");
    return undefined;
  }
  outcome("asked");
  return { kind: "asked", answer: asked };
}

/**
 * Whether this start's choice may start the question's job (QCN58, QCN67), by the one update every
 * start that makes a job for the question goes through: "claimed" where it won the question for
 * this turn (nothing claimed it yet: open in its time, or taken by a yes of this turn, of an open
 * turn it steered into, or of a turn that can no longer bind it). Otherwise one read again:
 * - a question already bound to a job when this start read it: "again" for the same choice, and
 *   "other" for another, which is a new ask (QCN53, QCN58);
 * - one that was not bound when read, which another start then won: "again", whatever choice that
 *   job took. A different choice a second later is the person correcting themselves in the same
 *   breath; the count that runs says what it counted and the one way to change it (QCN53's read
 *   line), and a running job's scope is never rewritten under its worker (QCN52);
 * - one another open turn took and has not bound yet: read again a few times, a moment apart, for
 *   that turn's start to claim it, then treated as bound ("again"); released meanwhile by a start
 *   that failed, it is claimed once more.
 */
async function claimed(
  offer: OfferRow,
  turn: TurnAttributes,
  scope: QuietScope,
  how: {
    readonly now: number;
    /** A tap or a swipe on the question named it (QCN63). */
    readonly named?: boolean | undefined;
    /** This turn and the open turns it steered into, whose takes it binds. */
    readonly takers: readonly string[];
  }
): Promise<"claimed" | "again" | "other"> {
  const claim = () =>
    quietOfferChosen(db, {
      offerId: offer.id,
      turnKey: turn.turnKey,
      scope,
      now: how.now,
      named: how.named,
      takers: how.takers,
    }).catch((cause: unknown) => {
      logFailure("quiet scope", cause);
      return false;
    });
  if (await claim()) return "claimed";
  const reread = () => readOffer(db, offer.id).catch(() => undefined);
  let row = await reread();
  if (slotOf(offer, "chose") !== undefined) {
    const chose = row === undefined ? undefined : slotOf(row, "chose");
    return chose === undefined || chose === scope ? "again" : "other";
  }
  /* oxlint-disable eslint/no-await-in-loop -- Bounded rereads of one row, a moment apart. */
  for (
    let reads = 1;
    reads < takenRereads &&
    row?.state === "taken" &&
    slotOf(row, "chose") === undefined;
    reads += 1
  ) {
    await delay(takenRereadMs);
    row = await reread();
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (row?.state === "open" && slotOf(row, "chose") === undefined) {
    return (await claim()) ? "claimed" : "again";
  }
  return "again";
}

/** The job their choice claimed the question for was refused: the question stands as it did. */
export async function quietScopeReleased(input: {
  readonly offerId: string;
  readonly turn: TurnAttributes;
}) {
  await quietOfferReleased(db, {
    offerId: input.offerId,
    turnKey: input.turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("quiet scope", cause);
  });
}
