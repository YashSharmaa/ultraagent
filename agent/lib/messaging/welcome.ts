/**
 * The welcome, right after someone gets in on a channel that asks for consent first (decisions OB1
 * to OB5). One message for the one they sent (OBM1):
 * the welcome with where the beta stands and how many invites they hold, from the invite flow
 * itself; then, after a blank line, one question. Where their market takes a stated age that is the
 * age question, said as part of getting started and with why, so the legal check comes before
 * anything about them is kept and a bare year can be read as its answer; its thanks carries the
 * get-to-know question (`passAgeStep`). Elsewhere it is the get-to-know question itself, or, where
 * that is off, what they would like to start on. Fixed words, no model, and nothing they wrote is in
 * any of it.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import type { ChoiceOption, ConversationRef } from "@core/ports/channel";
import { everyBubbleLanded } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  ensureConversation,
  findChannelIdentity,
  finishOutboundMessage,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { ageQuestionAtWelcome } from "./age";
import { askAtTheDoor, sayAtTheDoor } from "./delivery";
import { firstGreetingWords, welcomeBackWords } from "./greetings";
import { introOpening } from "./intro";
import { asOneStep } from "./one-reply";
import { welcomeLine } from "./welcome-line";
import { currentTrace } from "./trace";

/** One line of the welcome, on the record under its key so what comes next can read it. */
async function sayLine(input: {
  readonly door: Pick<ChannelDoor, "decline" | "tell" | "ask">;
  readonly conversation: ConversationRef;
  readonly conversationId: string;
  readonly key: string;
  readonly text: string;
  /** A question's own taps (ON-2), asked through the door's question as one message. */
  readonly options?: readonly ChoiceOption[] | undefined;
  readonly doorKey: string;
  readonly subject: string;
  /** The first takes the button that asked for their number off the screen. */
  readonly dismissPrompt: boolean;
  /**
   * The AI notice where one is due, for a line that does not say what this is itself: a welcome
   * back from the set (PSB3). The welcome's own lines follow the disclosure, so they never do.
   */
  readonly withNotice?: boolean | undefined;
}) {
  const reserved = await reserveOutboundMessage(db, {
    conversationId: input.conversationId,
    channel: input.conversation.channel,
    idempotencyKey: input.key,
    body: input.text,
  });
  // A retry of something that already went.
  if (reserved === undefined) return true;
  const options = input.options ?? [];
  const outcomes =
    options.length > 0
      ? [
          // Through the door's one asking path, as every question on the way in goes (KX).
          await askAtTheDoor({
            door: input.door,
            conversation: input.conversation,
            prompt: input.text,
            options,
            key: input.doorKey,
            ctl: {
              market: "door",
              signal: AbortSignal.timeout(20_000),
              correlationHash: input.subject,
              trace: currentTrace(),
            },
          }),
        ]
      : await sayAtTheDoor({
          door: input.door,
          conversation: input.conversation,
          text: input.text,
          key: input.doorKey,
          ctl: {
            market: "door",
            signal: AbortSignal.timeout(20_000),
            correlationHash: input.subject,
            trace: currentTrace(),
          },
          dismissPrompt: input.dismissPrompt,
          // They read what this is before they could get this far.
          withNotice: input.withNotice === true,
        });
  const landed = everyBubbleLanded(outcomes);
  await finishOutboundMessage(
    db,
    reserved,
    landed ? "sent" : "failed",
    outcomes.flatMap((outcome) =>
      "id" in outcome && outcome.id ? [outcome.id] : []
    )
  );
  return landed;
}

/** The first welcome's question: from its set where they may hear one, else today's plain one. */
async function welcomeAskWords(input: {
  readonly plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"];
  readonly userId: string;
  readonly market: string;
  readonly channel: string;
  readonly senderId: string;
  readonly eventId: string;
}) {
  const plainLine = input.plane.copy.onboarding.welcomeAsk;
  try {
    const identity = await findChannelIdentity(
      db,
      input.channel,
      input.senderId
    );
    return await firstGreetingWords({
      plane: input.plane,
      part: "welcomeAsk",
      plainLine,
      userId: input.userId,
      market: input.market,
      zone: identity?.timezone,
      eventId: input.eventId,
      // A tap or a shared number says nothing about their language.
      words: "",
      now: Date.now(),
    });
  } catch {
    return fillName(input.plane, plainLine);
  }
}

/**
 * The welcome back after a stop and a start (R2, PSB3): one line from its set, never the one they
 * heard last, or today's plain line, on the record under a key that carries its number so the next
 * one can leave it out. Whether it went; undefined where it could not be put on the record, and the
 * caller says today's line the way it always has.
 */
export async function sayWelcomeBack(input: {
  readonly door: Pick<ChannelDoor, "decline" | "tell" | "ask">;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly market: string;
  readonly zone: string | null | undefined;
  readonly subject: string;
  readonly eventId: string;
  readonly person?: string | undefined;
  readonly words: string;
}) {
  const { conversation } = input;
  const { plane } = await productionComposition.source.effective();
  const conversationId = await ensureConversation(db, {
    channel: conversation.channel,
    providerConversationId: conversation.conversationId,
    deliveryHint: conversation.deliveryHint,
    userId: input.userId,
    market: input.market,
  });
  const { text, key, fromSet } = await welcomeBackWords({
    plane,
    userId: input.userId,
    market: input.market,
    zone: input.zone,
    eventId: input.eventId,
    person: input.person,
    words: input.words,
    now: Date.now(),
  });
  return sayLine({
    door: input.door,
    conversation,
    conversationId,
    key,
    text,
    doorKey: `onboarding:${input.eventId}:welcomeBack`,
    subject: input.subject,
    dismissPrompt: true,
    // Today's line says "your AI agent" itself; a line from the set does not, so the notice goes
    // with it wherever one is due, as with any other line (DN2).
    withNotice: fromSet,
  });
}

/**
 * Says the welcome and its one question. Whether it went: when it did not, the caller says the
 * plain welcome, because they still need to hear that they are in. And whether that question was
 * their age, whose answer comes before anything they wrote is read, and whether their first message
 * asked for something (`answering`, SXS2-8), read only where no age is asked: then it is answered
 * next, so the welcome asks nothing, no get-to-know question for someone who already asked.
 */
export async function welcomeAfterConsent(input: {
  readonly door: Pick<ChannelDoor, "decline" | "tell" | "ask" | "entry">;
  readonly conversation: ConversationRef;
  readonly senderId: string;
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly eventId: string;
  /** Said first, in the same line: a proven number that is not the one typed (FI1). */
  readonly lead?: string | undefined;
  /**
   * Whether their first message asks for something, to be answered once they are in (SXS2-8):
   * asked only where the welcome asks no age, so nothing they wrote is read before that check.
   */
  readonly answering?: (() => Promise<boolean>) | undefined;
}): Promise<{
  readonly said: boolean;
  readonly askedAge: boolean;
  readonly answering: boolean;
}> {
  const { conversation, market, subject } = input;
  const { plane } = await productionComposition.source.effective();
  const conversationId = await ensureConversation(db, {
    channel: conversation.channel,
    providerConversationId: conversation.conversationId,
    deliveryHint: conversation.deliveryHint,
    userId: input.userId,
    market,
  });
  const age = await ageQuestionAtWelcome({
    channel: conversation.channel,
    senderId: input.senderId,
    market,
    subject,
  });
  const answering =
    age === undefined && input.answering !== undefined
      ? await input.answering()
      : false;
  const opening =
    age === undefined && !answering
      ? await introOpening(plane, market, subject)
      : undefined;
  const welcome = [input.lead, await welcomeLine({ market, subject })]
    .filter((part) => part !== undefined)
    .join(" ");
  // What they asked is answered next: the welcome alone, and the answer is the one question.
  if (age === undefined && answering) {
    const said = await sayLine({
      door: input.door,
      conversation,
      conversationId,
      key: "onboarding:welcome",
      text: welcome,
      doorKey: `onboarding:${input.eventId}:welcome`,
      subject,
      dismissPrompt: true,
    });
    return { said, askedAge: false, answering };
  }
  const question: {
    readonly key: string;
    readonly text: string;
    readonly options?: readonly ChoiceOption[] | undefined;
  } = age ??
    (opening
      ? { key: opening.key, text: opening.prompt, options: opening.options }
      : undefined) ?? {
      key: "onboarding:welcome:ask",
      // A line of the set where they may hear one (R2, PSB4), else today's question.
      text: await welcomeAskWords({
        plane,
        userId: input.userId,
        market,
        channel: conversation.channel,
        senderId: input.senderId,
        eventId: input.eventId,
      }),
    };
  const askedAge = age !== undefined;
  // The welcome and its question as the one message this step sends, on the record under the
  // question's key, which is what reads their answer as one (decisions OBM1, OB5). A question with
  // taps of its own goes under them, and Telegram's share button folds away on its own.
  const joined = asOneStep(welcome, question.text, {
    market,
    chars:
      (question.options?.length ?? 0) > 0
        ? input.door.entry.askChars
        : undefined,
  });
  if (joined !== undefined) {
    const said = await sayLine({
      door: input.door,
      conversation,
      conversationId,
      key: question.key,
      text: joined,
      options: question.options,
      doorKey: `onboarding:${input.eventId}:welcome`,
      subject,
      dismissPrompt: true,
    });
    return { said, askedAge, answering };
  }
  const welcomed = await sayLine({
    door: input.door,
    conversation,
    conversationId,
    key: "onboarding:welcome",
    text: welcome,
    doorKey: `onboarding:${input.eventId}:welcome`,
    subject,
    dismissPrompt: true,
  });
  if (!welcomed) return { said: false, askedAge, answering };
  await sayLine({
    door: input.door,
    conversation,
    conversationId,
    key: question.key,
    text: question.text,
    options: question.options,
    doorKey: `onboarding:${input.eventId}:ask`,
    subject,
    dismissPrompt: false,
  });
  return { said: true, askedAge, answering };
}
