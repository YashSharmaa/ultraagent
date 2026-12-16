/**
 * Getting a line to a person, and owing it to them until it gets there. Everything we say
 * on our own behalf or a model's comes through here, so it all has the same three ends: it
 * landed, a provider said to wait and it is kept for then, or it was refused and whoever
 * asked can say so another way. It is also where they get told, on the schedule section 13
 * sets, that they are talking to an AI, and nothing goes out ahead of that first bubble.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import {
  ChannelSendError,
  everyBubbleLanded,
  sendFailureOf,
} from "@core/ports/channel";
import type {
  ButtonRows,
  ChoiceOption,
  ConversationRef,
  FileLink,
  HandoffPurpose,
  HandoffWords,
  MessageRef,
  OutFile,
  Outcome,
  SayOptions,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { ownEntry } from "@core/control-plane/decide";
import { spendWindowStart } from "@core/telemetry/spend";
import {
  decideNotice,
  periodicNoticesAt,
  withNotice,
  withNoticeFolded,
} from "@core/turn/disclosure";
import {
  disclosureText,
  failureText,
  noticeText,
  onboardingText,
  spendCeilingText,
  testingCapOn,
} from "@core/turn/entry";
import { greetingText } from "@core/turn/greeting";
import { nextResultTry } from "@core/orchestration/result-tries";
import { foldRiders, ridersAlone } from "@core/turn/send-budget";
import type { Rider } from "@core/turn/send-budget";
import { oneReply, sendBudget, stuckReplies } from "@config/settings";
import {
  asOneMessage,
  captionCarries,
  askedByButtons,
  leadWithin,
  oneReplyIn,
  wordsHeldBy,
} from "./one-reply";
import { topicForSend } from "../topics/route";
import { answerByMail } from "../agent-mail/answer";
import { heardTheirAddress } from "../agent-mail/told";
import { celebratesBooking } from "./celebrate";
import { personZone, statedZone } from "@core/turn/timezone/person";
import { db } from "@db";
import type { DeferredSend, SendAttempt } from "@db/schema/messaging";
import {
  claimDeferredOutbound,
  claimDisclosureSend,
  deferOutboundMessage,
  failResultMessage,
  findConversationId,
  findIdentityForConversation,
  finishOutboundMessage,
  listDueDeferred,
  listExpiredDeferredClaims,
  listStuckReplies,
  markDisclosed,
  newestInboundId,
  outboundEndedFailed,
  outboundStillSending,
  readDeferredOutbound,
  readNoticeState,
  recordNotice,
  recordTurnProgress,
  reserveOutboundMessage,
  retryFailedOutboundMessage,
  settleExpiredDeferredClaim,
  settleStuckReply,
  stampSendAttempt,
  suppressOutboundMessage,
  takeBackUnsentOutbound,
  turnDeliveryState,
  turnOpenIn,
  zoneFactsOf,
} from "@db/services/messaging";
import { outboundByKey } from "@db/services/living";
import { hasWithdrawn } from "@db/services/onboarding";
import { pauseOver } from "@db/services/pauses";
import {
  crisisUntilOfPersonAt,
  identitiesOfPerson,
  proactiveKeyPrefix,
} from "@db/services/proactive";
import {
  claimRiders,
  holdToRide,
  rideOf,
  ridersOf,
  supersedeRiders,
} from "@db/services/send-budget";
import type { RideReason, RidingSend } from "@db/services/send-budget";
import { callNameOf } from "@db/services/portal";
import { crisisHeldHere } from "./crisis-hold";
import { openedWith } from "./result-cut";
import { subjectHash } from "./subject";
import { isFounder } from "../founders";
import { welcomeLine } from "./welcome-line";
import {
  auditLater,
  currentTrace,
  logFailure,
  recordStage,
  recordTag,
  traceMetric,
  withTrace,
} from "./trace";

/** It is theirs to read, however long the provider takes. Past this they hear it broke. */
const deferLimitMs = 15 * 60 * 1000;
const dueBatch = 25;
/** Longer than any send takes, pacing and all. Past this whoever claimed it has gone. */
const claimLeaseMs = 2 * 60 * 1000;

/**
 * A line a model wrote, for a moment that passes. Everything else is a fixed line of ours,
 * which is as true late as it was on time: a refusal, an answer about what this is, or the
 * honest line itself.
 */
function isModelLine(key: string) {
  return /:reply:|:ask:/u.test(key) || isStatusLine(key);
}

/** Work in progress, so late it says nothing, and there is nothing to apologize for. */
function isStatusLine(key: string) {
  return key.endsWith(":status");
}

export type SendResult =
  /** They have it, or someone else has it in hand. */
  | "landed"
  /** A provider said to wait. It is kept, and it goes when the wait is over. */
  | "deferred"
  | "refused"
  /**
   * Only where its sender asked (`OwedSend.saysUnclear`): the channel said the send left and its
   * answer was lost, or that part of it landed, so it may have reached them (LAH1, LAH7). Its row is
   * kept as failed, as any such send's is.
   */
  | "unclear";

/** Who a line is for, and what it takes to reach them with no webhook in hand. */
interface Addressee {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
}

export interface OwedSend extends Addressee {
  /** What makes this one send, wherever it is tried from. */
  readonly key: string;
  readonly turnKey?: string | undefined;
  /** The newest message this answers. A newer one makes it stale, if it has to wait. */
  readonly inboundId?: bigint | undefined;
  /** What goes in the transcript. */
  readonly body: string;
  readonly bubbles: readonly string[];
  readonly cutAt?: string | undefined;
  /** A question with buttons. Its prompt is the only bubble. */
  readonly options?: readonly ChoiceOption[] | undefined;
  /** Buttons under the last bubble (LM1): a tap on one is a faster way to say what it shows. */
  readonly buttons?: ButtonRows | undefined;
  /** A link that leaves the chat, which goes out after the words it comes with. */
  readonly handoff?:
    | {
        readonly purpose: HandoffPurpose;
        readonly url: string;
        /** Its words from config copy, beside the button, in place of the fixed ones. */
        readonly words?: HandoffWords | undefined;
      }
    | undefined;
  /**
   * A picture of our own making, such as a card of options, after the words. It is never held to
   * send later: a caller with a picture has the same thing in words to say if it does not land.
   */
  readonly file?:
    | (OutFile & {
        readonly caption?: string;
        /** Where it opens: a button each, or the bare address after it (CD5). */
        readonly links?: readonly FileLink[] | undefined;
        /** Buttons under it, after its links (LM1): a page's [Open] [Copy link] [Share] (PR4). */
        readonly buttons?: ButtonRows | undefined;
      })
    | undefined;
  /**
   * The one made file a job's hand-back goes with (OF1): where the words fit a caption it sends
   * that file with them at the head of its caption, as one message, and marks it sent. Otherwise,
   * or where the channel cannot show it, the words go alone and the file follows as before.
   */
  readonly carrier?:
    | {
        readonly mediaType: string;
        /**
         * It takes the words' buttons under it as well (CBK3): a card of options, whose picks and
         * page are buttons on it, so words with buttons still ride on it as one message.
         */
        readonly takesButtons?: boolean | undefined;
        /**
         * Words longer than a caption still ride on it, cut to their lead by code (CBK8): a card or
         * a photo of a job's options, whose message is one whatever its length.
         */
        readonly cutsToFit?: boolean | undefined;
        /** Our line after a cut lead: the rest is on the page's button under it (CBK8). */
        readonly restLine?: string | undefined;
        /** Made files it held back once it went, which go no other way (CBK11). */
        readonly held?: (() => readonly string[]) | undefined;
        readonly send: (
          words: string,
          conversation: ConversationRef,
          buttons?: ButtonRows,
          /**
           * What ends the caption after whatever the carrier puts under the words, never cut and
           * never dropped, with what it joins by: the notice and a page's kept link (CBK16).
           */
          closing?: string,
          /** The message the words answer, for the file that carries them (LNM4). */
          replyTo?: MessageRef
        ) => Promise<Outcome>;
      }
    | undefined;
  /** The provider's id for the message this answers, for a channel with threaded replies. */
  readonly threadTo?: string | undefined;
  /** The one listed source whose preview card may show (decision WV5). Lost if this has to wait. */
  readonly linkPreview?: string | undefined;
  /**
   * The link is the message, sent on its own for them to pass on (a share link, PR6), so its card
   * may go as a message of its own where a channel sends it so. Left out, a card that would add a
   * message to one reply is not drawn (CBK17).
   */
  readonly linkStandsAlone?: boolean | undefined;
  /**
   * Told as each of these bubbles lands, where the channel says so bubble by bubble, so a reply is
   * timed as its bubbles landed (SS2, B2X4). Lost, like the preview card, if this has to wait.
   */
  readonly onLanded?: SayOptions["onLanded"];
  /** An earlier try at this failed, and they still have not heard it. */
  readonly retryFailed?: boolean | undefined;
  /**
   * A watch's line (core-fix, AE143): right before the channel is asked, its row must still be
   * `sending`, so a stop that dropped it after its reservation wins and nothing goes ("refused").
   */
  readonly whileSending?: boolean | undefined;
  /** Its row, already reserved by a caller that had more to settle at the same moment. */
  readonly reserved?: bigint | undefined;
  /** It arrives without a sound, for something they read when they look (the board, BD2). */
  readonly quiet?: boolean | undefined;
  /** One celebration on its last bubble, for good news only (BD8). */
  readonly effect?: "celebrate" | undefined;
  /**
   * A notice due now goes as its own last bubble, not folded onto the last (the EQ round, section
   * 2.5): a sad turn's, where a market has `features.noticeOwnBubble` on, which amends DN2.
   */
  readonly noticeApart?: boolean | undefined;
  /**
   * A line of ours that stays the last line of what is said: a code job's page link where the
   * channel draws no url buttons (MW3). A notice due now folds onto the words before it (JC9).
   */
  readonly keptLast?: string | undefined;
  /**
   * The words' first lines that tell them of a health need they let us keep (decision SXR3I-94):
   * a carrier takes the words only where its caption, cut to fit, still holds every one of them;
   * otherwise the words go as plain text, these lines with them, and the carrier after them.
   */
  readonly pinned?: string | undefined;
  /** Told the words of each message that landed, as they went, the caption as cut (SXR3I-95). */
  readonly onWordsLanded?: ((words: readonly string[]) => void) | undefined;
  /**
   * We are starting an interaction, as a follow-up after a moment does, so a notice due now is the
   * daily line, which says what this is (gate 1): where a state wants a notice at the beginning of
   * each interaction. None where one went in the last three hours (the exception, EQ72), and never
   * at `internal`, where no periodic notice goes (DN1).
   */
  readonly opensInteraction?: boolean | undefined;
  /**
   * A job's result, tried again under its key until it lands (OR-RESULTS-ONCE, decision RW1): its
   * attempt is stamped just before the provider is called, and a try that does not land is written
   * on its row as `failed` with how and what of it landed, never held back to go later by the
   * resend sweep, so every later try goes through the result's own reach again. What landed on an
   * earlier try is kept with it: its bubbles are empty here, each still in its place. `tries` and
   * `resends` are the row's counts with this try in them, so a failure that leaves no further try
   * is written as the end (decision OWN41).
   */
  readonly retakes?:
    | {
        readonly landedAt: readonly number[];
        readonly landedIds: readonly string[];
        readonly tries?: number | undefined;
        readonly resends?: number | undefined;
      }
    | undefined;
  /**
   * One fixed line of ours that opens what is said (decision OWN40): a result sent again because
   * nobody could tell whether the try before reached them, so two copies explain themselves. Words
   * that go alone open with it, a blank line after; ahead of a card or a file that carries the
   * words it is a message of its own, so the caption stays the first try's. Never part of the row's
   * body.
   */
  readonly opens?: string | undefined;
  /**
   * Where a channel holds a turn to a number of sends (`budget.mostSendsPerTurn`, decision RBC3),
   * this is held to go with the turn's next message instead of alone: `turn` while a turn is open,
   * `window` while the channel's service window is shut. Words only: a question, a file or a link
   * goes as it always did. Left out, it goes now, as everything did before.
   */
  readonly ride?: RideReason | undefined;
  /**
   * The one fact a held line says, such as an account connected (`connected:<account row>`): held
   * to ride, it replaces any line for that fact still held, which is then never sent (SXSY4-2).
   * Only with `ride`; a line that goes now says what it says.
   */
  readonly replaces?: string | undefined;
  /**
   * It rides with a turn because its sender read one open here (RBC3), a turn it is not part of, as
   * a job's result or a reminder that comes due does. That turn can end, and send what rode, between
   * that read and this line's hold, so the hold is written and the conversation read again: with no
   * turn open it goes at once, never `rideMs` late nor inside an answer to something else (SXR37).
   * A line held for a turn it belongs to, or one about to open, leaves it out.
   */
  readonly turnSeenOpen?: boolean | undefined;
  /**
   * It goes now or not at all (SLK27): never held to ride, never kept for a provider's wait. What
   * does not land takes its row back (`takeBackUnsentOutbound`), so nothing of it waits in outbound
   * to go later whatever its sender has decided since; one that landed in part counts as landed, so
   * it is never said twice. Its sender tries again on its own schedule, under the same key.
   */
  readonly nowOrNot?: boolean | undefined;
  /**
   * A sender that says what a send that may have reached them came to (a person's relayed line,
   * LAH1): a send the channel says left with its answer lost, or landed in part, is `unclear`,
   * never `refused`, so the sender never hears it did not go and nothing of ours sends it again.
   * Anything else is `refused`, as before (LAH7).
   */
  readonly saysUnclear?: boolean | undefined;
  /**
   * Where a held line goes in the message that carries it: `after`, as a footnote to the answer,
   * such as the line that a connection needs renewing (GPU17). Left out, ahead of it, as before.
   */
  readonly place?: "after" | undefined;
  /**
   * A turn's answer, which takes whatever is riding in its conversation into its one message
   * (RBC4). Nothing rides on a channel that states no budget, so there this changes nothing.
   */
  readonly carries?: boolean | undefined;
  /**
   * A turn's reply, so the turn's row marks when the channel was first asked for it
   * (`send_started`, decision BOB7). A mark only: what is sent, and when, is unchanged.
   */
  readonly replyPart?: boolean | undefined;
}

function controlFor(market: string, subject: string): Ctl {
  return {
    market,
    signal: new AbortController().signal,
    correlationHash: subject,
    trace: currentTrace(),
  };
}

function idsOf(outcomes: readonly (Outcome | undefined)[]) {
  return outcomes.flatMap((outcome) =>
    outcome && "id" in outcome && outcome.id ? [outcome.id] : []
  );
}

// The notice ------------------------------------------------------------------------

/**
 * Where a channel can put our name on someone's phone, this offers it, with the "(AI)" that
 * name carries. Nothing waits on it, it says nothing to anyone, and it can fail unnoticed: a
 * provider suggests doing this once a day, because nothing says whether anyone saved it.
 */
function offerOurName(conversation: ConversationRef, ctl: Ctl) {
  void productionComposition
    .stackFor(ctl.market)
    .channel.shareIdentity?.(conversation, ctl)
    .catch((cause: unknown) => {
      logFailure("contact name", cause);
    });
}

/**
 * The notice this next message has to carry at its end, if it has to carry one. None at all for a
 * founder in a market standing at `internal` (decision DN1); a closed-beta tester there is told (CBT2). A message that
 * starts an interaction (gate 1) carries the daily line, which says the most, wherever any notice
 * is due; where one went in the last three hours none is, which is gate 1's exception (decision
 * EQ72). The kind stays what fell due, so our name is still offered once a day.
 */
export async function noticeDue(
  conversationId: string,
  options: { readonly opensInteraction?: boolean | undefined } = {}
) {
  const state = await readNoticeState(db, conversationId);
  if (!state) return undefined;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, state.market);
  const founder = () =>
    state.externalId !== null &&
    isFounder(subjectHash(state.channel, state.externalId));
  if (market && !periodicNoticesAt(market.status, founder)) return undefined;
  const kind = decideNotice({
    now: Date.now(),
    timezone: statedZone(state, Date.now()),
    country: state.country ?? undefined,
    lastNoticeAt: (state.lastNoticeAt ?? state.disclosedAt)?.getTime(),
  });
  if (!kind) return undefined;
  const said = options.opensInteraction === true ? "daily" : kind;
  return { kind, line: noticeText(plane, said, state.market) };
}

function noteNotice(conversationId: string) {
  void recordNotice(db, conversationId, Date.now()).catch((cause: unknown) => {
    logFailure("notice record", cause);
  });
}

const nothingToNote = () => undefined;

/** The notice at the end of a fixed line, as an aside after it and never ahead of it (DN2). */
function foldedInto(text: string, line: string) {
  return withNoticeFolded([text], line)[0] ?? text;
}

/**
 * A fixed line that goes by the door, with the notice if one is due, because being told once
 * a day does not depend on how the first message of it was sent. Telling someone twice costs
 * a line and missing it is not allowed, so a record that cannot be read counts as due.
 * `stranger` is what to do for a thread we have no record of, and `market` is whose words to
 * say that in, where the caller knows and the record could not say.
 */
export async function withNoticeIfDue(
  conversation: ConversationRef,
  text: string,
  stranger: "as_it_is" | "say_so" = "as_it_is",
  market?: string
) {
  const { plane } = await productionComposition.source.effective();
  const sayingSo = {
    text: foldedInto(text, noticeText(plane, "daily", market)),
    landed: nothingToNote,
  };
  try {
    const conversationId = await findConversationId(
      db,
      conversation.channel,
      conversation.conversationId
    );
    if (conversationId === undefined) {
      return stranger === "say_so" ? sayingSo : { text, landed: nothingToNote };
    }
    const notice = await noticeDue(conversationId);
    return notice
      ? {
          text: foldedInto(text, notice.line),
          landed: () => {
            noteNotice(conversationId);
          },
        }
      : { text, landed: nothingToNote };
  } catch (cause) {
    logFailure("notice read", cause);
    return sayingSo;
  }
}

// What the door says ------------------------------------------------------------------

/**
 * Everything a door says on its own, in one place, so being told once a day holds there too.
 * `stranger` is what to do for a thread we have no record of: someone we have never met gets
 * the line as it is, and a failure with nothing to read says what this is anyway.
 */
export async function sayAtTheDoor(input: {
  readonly door: Pick<ChannelDoor, "decline" | "tell">;
  readonly conversation: ConversationRef;
  readonly text: string;
  readonly key: string;
  readonly ctl: Ctl;
  /** A decline is the only line that still reaches someone outside a channel's lane. */
  readonly as?: "decline" | "line" | undefined;
  readonly dismissPrompt?: boolean | undefined;
  readonly stranger?: "as_it_is" | "say_so" | undefined;
  /** It says what this is itself, or goes ahead of anyone being able to read a thread. */
  readonly withNotice?: boolean | undefined;
  /** A line's own buttons, such as an invite's [Send this invite] (ON-2). Never on a decline. */
  readonly buttons?: ButtonRows | undefined;
}) {
  const { door, conversation, key, ctl } = input;
  const { text, landed } =
    input.withNotice === false
      ? { text: input.text, landed: nothingToNote }
      : await withNoticeIfDue(
          conversation,
          input.text,
          input.stranger,
          ctl.market
        );
  const outcomes =
    input.as === "decline"
      ? await door.decline(conversation, text, key, ctl)
      : await door.tell(
          conversation,
          text,
          {
            idempotencyKey: key,
            dismissPrompt: input.dismissPrompt,
            buttons: input.buttons,
          },
          ctl
        );
  if (everyBubbleLanded(outcomes)) landed();
  return outcomes;
}

/** A step of the way in that asks something. Nobody can be read yet, and it is first contact. */
export function askAtTheDoor(input: {
  readonly door: Pick<ChannelDoor, "ask">;
  readonly conversation: ConversationRef;
  readonly prompt: string;
  readonly options: readonly ChoiceOption[];
  readonly key: string;
  readonly ctl: Ctl;
}) {
  return input.door.ask(
    input.conversation,
    input.prompt,
    input.options,
    input.key,
    input.ctl
  );
}

/**
 * The database is what normally makes a line once per turn. With it down, a person still hears
 * about it: the provider's own key stands in for it, and with nothing to say whether they have
 * been told today, the caller's words already say so.
 */
export async function sayWithNoRecord(input: {
  readonly market: string;
  readonly conversation: ConversationRef;
  readonly text: string;
  readonly key: string;
  readonly ctl: Ctl;
}) {
  return productionComposition
    .stackFor(input.market)
    .channel.say(
      input.conversation,
      [{ text: input.text }],
      { idempotencyKey: input.key },
      input.ctl
    );
}

// One attempt -----------------------------------------------------------------------

interface Attempt extends OwedSend {
  readonly rowId: bigint;
  readonly withNotice: boolean;
  /**
   * The notice folded onto these words, where one is (DN2): a caption cut to fit keeps it whole,
   * last, since the send records it as given (CBK16).
   */
  readonly noticeLine?: string | undefined;
  /** Set when this has waited already. */
  readonly earlier?: DeferredSend | undefined;
  /**
   * The send's own words, as its sender gave them, before anything rode in its message and before
   * the notice (EMC16): all a turn's answer by email may carry.
   */
  readonly ownWords?: readonly string[] | undefined;
}

/**
 * What one attempt's messages came to, each with the words it carried as they went (AMH26): a
 * caption cut to fit as cut, a choice's prompt, a file's caption, and nothing for a link's fixed
 * words beside its button.
 */
interface Delivered {
  readonly outcomes: readonly Outcome[];
  readonly words: readonly string[];
}

/** The words of each message that landed, as they went, and of none that did not. */
function wordsThatLanded({ outcomes, words }: Delivered) {
  return words.filter((_words, index) => {
    const mode = outcomes[index]?.mode;
    return mode === "native" || mode === "degraded";
  });
}

/**
 * Of a send's own words, the bubbles that reached them, each only where a message that landed
 * carries it whole (EMC16). What rode in the same message (a job's result, a report, a sign-in
 * code) and the notice are never among them, so they stay in the chat that holds them.
 */
function ownWordsThatLanded(
  own: readonly string[],
  delivered: Delivered
): readonly string[] {
  const landed = wordsThatLanded(delivered);
  return own.filter((bubble) => {
    const words = bubble.trim();
    return words !== "" && landed.some((message) => message.includes(words));
  });
}

/**
 * Marks their address told where words that reached them say it (AMH19, AMH26), whatever came of
 * the rest of the send: a message that landed reached them though the one after it was held, cut or
 * refused. Never throws.
 */
async function heardIn(attempt: Addressee, delivered: Delivered) {
  await heardTheirAddress({
    conversationId: attempt.conversationId,
    market: attempt.market,
    words: wordsThatLanded(delivered),
  });
}

async function deliver(given: Attempt, ctl: Ctl): Promise<Delivered> {
  const channel = productionComposition.stackFor(given.market).channel;
  // What is about one errand goes to its topic, where it has one (BD5).
  const attempt = await inItsTopic(given);
  // From here the provider may have it: a process that dies now leaves a row that says so (RW1).
  if (given.retakes) {
    await stampSendAttempt(db, given.rowId, {
      at: new Date(),
      buttons: given.buttons,
    });
  }
  const [prompt = ""] = attempt.bubbles;
  // Words that go with one file ride on it as its caption where one reply holds and it fits (ONR7).
  const caption =
    attempt.file && attempt.options === undefined && !attempt.handoff
      ? captionCarries({
          market: attempt.market,
          words: attempt.bubbles,
          wordButtons: (attempt.buttons?.length ?? 0) > 0,
          file: attempt.file,
        })
      : undefined;
  // Where a card or a picture carries or follows the words, it is the message's picture: no link
  // preview beside it (CBK12). Where the channel sends a previewed link as a message of its own
  // (iMessage through Linq), one reply holds, and words go beside it, none either (CBK17).
  const linkPreview =
    attempt.file === undefined &&
    attempt.carrier === undefined &&
    attempt.linkPreview !== undefined &&
    !(await previewAddsAMessage(channel, attempt, ctl))
      ? attempt.linkPreview
      : undefined;
  // What the words answer, for whatever carries them first: a message, or a file (LNM4).
  const replyTo = attempt.threadTo
    ? { conversation: attempt.conversation, messageId: attempt.threadTo }
    : undefined;
  // A resend's opening line (OWN40), where a card or a file was given to carry the words: said
  // ahead of it as a message of its own, once. Where that did not go, or the words go alone after
  // all, it opens the words.
  let opened = attempt.opens === undefined;
  // A job's result keeps no turn waiting, so its channel's answer is waited for longer: a slow one
  // then reads as landed, not as a try nobody can know the landing of (decision OWN42).
  const unhurried = attempt.retakes === undefined ? undefined : true;
  const sayOpening = async (line: string) => {
    const outcomes = await channel
      .say(
        attempt.conversation,
        [{ text: line }],
        {
          idempotencyKey: `${attempt.key}:again`,
          quiet: attempt.quiet,
          unhurried,
        },
        ctl
      )
      .catch((cause: unknown) => {
        logFailure("resend line", cause);
        return [];
      });
    return outcomes.length > 0 && everyBubbleLanded(outcomes);
  };
  const sayWords = () =>
    channel.say(
      attempt.conversation,
      (opened
        ? attempt.bubbles
        : openedWith(attempt.bubbles, attempt.opens)
      ).map((text) => ({ text })),
      {
        idempotencyKey: attempt.key,
        linkPreview,
        buttons: attempt.buttons,
        quiet: attempt.quiet,
        effect: attempt.effect,
        onLanded: attempt.onLanded,
        replyTo,
        unhurried,
      },
      ctl
    );
  // A job's words ride on the one file it made, as its caption, where they fit (OF1). One that cuts
  // to fit is one message whatever its length: its lead, then where the rest is (CBK8), then the
  // notice and our kept last line, which are never cut, after what the carrier puts under the
  // words (CBK16).
  const fitted =
    attempt.carrier?.cutsToFit === true && attempt.options === undefined
      ? leadWithin(attempt.bubbles, oneReply.captionChars, {
          rest: attempt.carrier.restLine,
          notice: attempt.withNotice ? attempt.noticeLine : undefined,
          keptLast: attempt.keptLast,
          // The question an offer's [Yes] [No] answer ends the caption whatever the cut (JN3):
          // the keyboard rule ran on these words, so the cut must not take its line away.
          asks:
            attempt.carrier.takesButtons === true
              ? askedByButtons(attempt.bubbles, attempt.buttons)
              : undefined,
        })
      : undefined;
  // What tells them of a health need they let us keep rides on a carrier only where the caption, as
  // it is cut to fit, still holds every word of it; otherwise the words go as plain text, those lines
  // in them, and the carrier follows (decision SXR3I-94). Fail closed: never the caption without them.
  const keepsPinned =
    attempt.pinned === undefined ||
    fitted === undefined ||
    wordsHeldBy(fitted.lead, attempt.pinned);
  const carried =
    attempt.carrier && !attempt.file && caption === undefined && keepsPinned
      ? captionCarries({
          market: attempt.market,
          words:
            attempt.options !== undefined
              ? []
              : fitted !== undefined
                ? [`${fitted.lead}${fitted.closing}`]
                : attempt.bubbles,
          wordButtons:
            attempt.handoff !== undefined ||
            (attempt.carrier.takesButtons !== true &&
              (attempt.buttons?.length ?? 0) > 0),
          file: { mediaType: attempt.carrier.mediaType },
        })
      : undefined;
  if (carried !== undefined && attempt.carrier) {
    if (attempt.opens !== undefined) opened = await sayOpening(attempt.opens);
    const shown = await attempt.carrier
      .send(
        fitted?.lead ?? carried,
        attempt.conversation,
        attempt.carrier.takesButtons === true ? attempt.buttons : undefined,
        fitted?.closing,
        replyTo
      )
      .catch((cause: unknown) => {
        logFailure("words on their file", cause);
        return undefined;
      });
    // Where it could not go, the words go alone as before, and the file after them (DZ3).
    if (shown !== undefined && shown.mode !== "skipped") {
      return {
        outcomes: [shown],
        words: [
          fitted === undefined ? carried : `${fitted.lead}${fitted.closing}`,
        ],
      };
    }
  }
  // The words each of `said` carried, in its place.
  const saidWords =
    caption !== undefined ? [] : attempt.options ? [prompt] : attempt.bubbles;
  const said =
    caption !== undefined
      ? []
      : attempt.options
        ? [
            await channel.askChoice(
              attempt.conversation,
              prompt,
              attempt.options,
              attempt.key,
              ctl
            ),
          ]
        : attempt.bubbles.length > 0
          ? await sayWords()
          : [];
  if (attempt.file && !said.some(({ mode }) => mode === "blocked")) {
    const { caption: own, links, buttons, ...file } = attempt.file;
    const shown = await channel.sendFile(
      attempt.conversation,
      file,
      {
        idempotencyKey: `${attempt.key}:file`,
        caption: caption ?? own,
        links,
        buttons,
        // The file is the message only where the words ride on it; after words, it follows them.
        replyTo: caption !== undefined ? replyTo : undefined,
      },
      ctl
    );
    // A channel that cannot show it says so. To the caller that is a send that did not go,
    // because the words it stands for are still owed.
    const notShown: Outcome = { mode: "blocked", reason: "policy" };
    if (shown.mode !== "skipped") {
      return {
        outcomes: [...said, shown],
        words: [...saidWords, caption ?? own ?? ""],
      };
    }
    // Words that were to ride on it as its caption go on their own, as they went before (DZ3).
    return caption !== undefined
      ? {
          outcomes: [...(await sayWords()), notShown],
          words: [...attempt.bubbles, ""],
        }
      : { outcomes: [...said, notShown], words: [...saidWords, ""] };
  }
  // The words come first, and a link with no words to its name waits with them.
  if (!attempt.handoff || said.some(({ mode }) => mode === "blocked")) {
    return { outcomes: said, words: saidWords };
  }
  const link = await channel.handoff(
    attempt.conversation,
    attempt.handoff.purpose,
    attempt.handoff.url,
    `${attempt.key}:link`,
    ctl,
    attempt.handoff.words
  );
  return { outcomes: [...said, link], words: [...saidWords, ""] };
}

/**
 * Whether a link's preview card would make one reply two messages or more (CBK17): the channel
 * sends a previewed link as a message of its own (`linkPreview: "own_message"`), one reply holds
 * in this market, and the words hold more than that address. A share link of ours that is the
 * message stays as it was (PR6). The address already passed WV5, so this is about the count alone:
 * a channel that cannot say keeps its card, as Linq's adapter always says (it reads no network).
 */
async function previewAddsAMessage(
  channel: ReturnType<typeof productionComposition.stackFor>["channel"],
  attempt: Attempt,
  ctl: Ctl
) {
  if (attempt.linkStandsAlone === true || !oneReplyIn(attempt.market)) {
    return false;
  }
  const words = attempt.bubbles.join("\n").trim();
  if (words === (attempt.linkPreview ?? "")) return false;
  const capabilities = await Promise.resolve()
    .then(() => channel.capabilities(attempt.conversation, ctl))
    .catch(() => undefined);
  return capabilities?.linkPreview === "own_message";
}

/**
 * A send about one errand that has a topic of its own goes into that topic (decision BD5, the
 * founders' trial), whoever sends it: its card, its pictures, its questions and its result. Only where
 * a conversation has a topic at all, so everyone else pays nothing for this.
 */
async function inItsTopic<T extends OwedSend>(given: T): Promise<T> {
  // A booking the site confirmed goes with one celebration, and nothing else does (BD8).
  const attempt =
    given.effect === undefined &&
    (await celebratesBooking(given).catch(() => false))
      ? { ...given, effect: "celebrate" as const }
      : given;
  if (attempt.conversation.threadId !== undefined) return attempt;
  const threadId = await topicForSend(
    attempt.conversationId,
    attempt.market,
    attempt.key
  ).catch(() => undefined);
  return threadId === undefined
    ? attempt
    : {
        ...attempt,
        conversation: { ...attempt.conversation, threadId },
        // A reply in the main thread cannot be quoted from inside a topic.
        threadTo: undefined,
      };
}

/** What has not reached them yet, each in its place, so each keeps its key. */
function stillOwed(
  bubbles: readonly string[],
  outcomes: readonly Outcome[]
): readonly string[] {
  return bubbles.map((text, index) => {
    const outcome = outcomes[index];
    return outcome?.mode === "native" || outcome?.mode === "degraded"
      ? ""
      : text;
  });
}

async function holdBack(
  attempt: Attempt,
  outcomes: readonly Outcome[],
  retryAfter: string
) {
  const now = Date.now();
  const firstDeferredAt =
    attempt.earlier?.firstDeferredAt ?? new Date(now).toISOString();
  const firstAt = Date.parse(firstDeferredAt);
  if (now - firstAt > deferLimitMs) return false;
  // A wait longer than a model's line is worth still ends at the limit, when they get told.
  const wait = Date.parse(retryAfter);
  const retryAt = isModelLine(attempt.key)
    ? new Date(
        Math.min(
          Number.isNaN(wait) ? Infinity : wait,
          firstAt + deferLimitMs + 1000
        )
      ).toISOString()
    : retryAfter;
  await deferOutboundMessage(db, attempt.rowId, {
    retryAt,
    firstDeferredAt,
    bubbles: stillOwed(attempt.bubbles, outcomes),
    landedIds: [...(attempt.earlier?.landedIds ?? []), ...idsOf(outcomes)],
    inboundId: attempt.inboundId?.toString(),
    choice: attempt.options
      ? { prompt: attempt.bubbles[0] ?? "", options: attempt.options }
      : undefined,
    buttons: attempt.buttons,
    handoff: attempt.handoff,
    withNotice: attempt.withNotice,
    traceId: currentTrace()?.traceId,
    // Held back, it still goes as it was meant to: quietly, or with its one effect (wave 7, 11).
    quiet: attempt.quiet,
    effect: attempt.effect,
    // A turn's reply still answers a mail they wrote with its own words alone (EMC16).
    ownWords: attempt.ownWords,
  });
  comeBackAt(attempt.rowId, retryAt);
  return true;
}

/**
 * Whether a result's failed try was its last, by the policy every later look reads
 * (`nextResultTry`), so the row itself says it is over and why (decision OWN41): `lost` where every
 * try is used, a second failure nobody can know the landing of among them (RW2), and `refused`
 * where the refusal would hold every time. Undefined while a try may still go.
 */
function endedBy(
  attempt: Attempt,
  failure: NonNullable<SendAttempt["failure"]>
): SendAttempt["ended"] {
  const at = Date.parse(failure.at);
  const next = nextResultTry(
    {
      status: "failed",
      takenAt: at,
      tries: attempt.retakes?.tries ?? 1,
      resends: attempt.retakes?.resends ?? 0,
      failure: {
        transient: failure.transient,
        resendable: failure.resendable,
        at,
        retryAt:
          failure.retryAt === undefined
            ? undefined
            : Date.parse(failure.retryAt),
      },
    },
    { now: at, endedAt: at }
  );
  return next.action === "stop" ? next.why : undefined;
}

/**
 * A result's try that did not land, on its row (RW1): how it failed, as codes, every bubble that has
 * landed so far by its place, this try's and the earlier ones', so the next sends only the rest, and
 * whether it was the last (OWN41).
 */
async function failRetake(
  attempt: Attempt,
  outcomes: readonly Outcome[],
  failure: NonNullable<SendAttempt["failure"]>
) {
  const landedNow = outcomes.flatMap((outcome, index) =>
    (outcome.mode === "native" || outcome.mode === "degraded") &&
    (attempt.bubbles[index] ?? "") !== ""
      ? [index]
      : []
  );
  await failResultMessage(db, attempt.rowId, {
    failure,
    ended: endedBy(attempt, failure),
    landedAt: [
      ...new Set([...(attempt.retakes?.landedAt ?? []), ...landedNow]),
    ].toSorted((a, b) => a - b),
    landedIds: [
      ...new Set([...(attempt.retakes?.landedIds ?? []), ...idsOf(outcomes)]),
    ],
  });
}

/**
 * A send that goes now or not at all and did not land whole (SLK27): with nothing of it landed, its
 * row is taken back and it is refused, so nothing waits to go later; with part of it landed, it
 * went, and is never sent twice. A throw whose landing is unknown keeps its row as failed, as any
 * send's does, so its sender can see that a try may have gone (`reachFailed`).
 */
async function notNow(
  attempt: Attempt,
  outcomes: readonly Outcome[]
): Promise<SendResult> {
  const landedIds = idsOf(outcomes);
  if (landedIds.length > 0) {
    await finishOutboundMessage(
      db,
      attempt.rowId,
      "sent",
      landedIds,
      attempt.withNotice
    );
    if (attempt.withNotice) noteNotice(attempt.conversationId);
    return "landed";
  }
  await takeBackUnsentOutbound(db, attempt.rowId);
  return "refused";
}

async function tryToSend(attempt: Attempt): Promise<SendResult> {
  const { rowId, turnKey } = attempt;
  // A watch's line whose row a stop dropped since it was reserved or claimed does not go (AE143,
  // AE154): the last read, right before the channel is asked, after every other read and claim of
  // the send, and it writes nothing, so a refusal here leaves the dropped row as it is.
  if (
    attempt.whileSending === true &&
    !(await outboundStillSending(db, rowId))
  ) {
    return "refused";
  }
  let outcomes: readonly Outcome[];
  try {
    const delivered = await deliver(
      attempt,
      controlFor(attempt.market, attempt.subjectHash)
    );
    outcomes = delivered.outcomes;
    // Words that reached them and say their own address are the proof they were told it (AMH19),
    // whatever came of the rest: a message that landed before one was held, cut or refused, and a
    // caption as it was cut to fit (AMH26).
    await heardIn(attempt, delivered);
    // And of what a job's hand-back told them, for its second look (SXR3I-95).
    attempt.onWordsLanded?.(wordsThatLanded(delivered));
    // A turn's reply or question to a mail they wrote goes to that one address by email too, as
    // it reached them here (EMC5): once a mail, whatever else this turn says after it. Only the
    // turn's own words go (EMC16): a line that rode in the same message, such as a sign-in code
    // sent to their chat while the turn ran, or a job's result, and the notice stay in the chat.
    // A held reply that a stop, or a forget that named what it says, dropped while its chat send
    // was on its way has reached their chat and goes no further (SXR14); a read that fails sends no
    // mail either, and never makes what landed read as failed.
    if (
      turnKey !== undefined &&
      (attempt.key.startsWith(`${turnKey}:reply:`) ||
        attempt.key.startsWith(`${turnKey}:ask:`)) &&
      (attempt.whileSending !== true ||
        (await outboundStillSending(db, rowId).catch(() => false)))
    ) {
      await answerByMail({
        conversationId: attempt.conversationId,
        turnKey,
        market: attempt.market,
        subjectHash: attempt.subjectHash,
        words: ownWordsThatLanded(attempt.ownWords ?? [], delivered),
        asks: attempt.key.startsWith(`${turnKey}:ask:`),
      });
    }
  } catch (cause) {
    logFailure("send", cause);
    // A send of words alone that broke off part way: the bubbles before the break landed (RW1).
    if (
      attempt.file === undefined &&
      attempt.options === undefined &&
      attempt.handoff === undefined
    ) {
      const partly = {
        outcomes: sendFailureOf(cause).landed,
        words: attempt.bubbles,
      };
      await heardIn(attempt, partly);
      attempt.onWordsLanded?.(wordsThatLanded(partly));
    }
    if (attempt.nowOrNot === true) {
      const failed = sendFailureOf(cause);
      if (failed.landing === "not_sent") return notNow(attempt, failed.landed);
    }
    // Only the channel's own word that the request left and its answer was lost, or that part of
    // it landed, is `unclear` (LAH7): a vendor's plain refusal, a failure before anything left and
    // any throw no adapter classed are `refused`, as before LAH1, and stay retryable.
    if (attempt.saysUnclear === true && cause instanceof ChannelSendError) {
      if (
        cause.landing === "unknown" ||
        cause.landed.some(
          ({ mode }) => mode === "native" || mode === "degraded"
        )
      ) {
        await finishOutboundMessage(db, rowId, "failed").catch(() => undefined);
        return "unclear";
      }
    }
    if (attempt.retakes) {
      const failed = sendFailureOf(cause);
      await failRetake(attempt, failed.landed, {
        class: failed.failure,
        landing: failed.landing,
        resendable: failed.resendable,
        transient: failed.transient,
        at: new Date().toISOString(),
      }).catch(() => undefined);
      return "refused";
    }
    await finishOutboundMessage(db, rowId, "failed").catch(() => undefined);
    return "refused";
  }
  const blocked = outcomes.find(({ mode }) => mode === "blocked");
  if (blocked?.mode === "blocked") {
    if (turnKey) recordTag(turnKey, "send_blocked", blocked.reason);
    // Never kept for a provider's wait: refused, its row taken back, tried again by its sender.
    if (attempt.nowOrNot === true) return notNow(attempt, outcomes);
    if (attempt.retakes) {
      // A result's flood wait is its next try's time, on its own path, not a held row (RW1).
      const rate = blocked.reason === "rate";
      await failRetake(attempt, outcomes, {
        class: rate ? "rate" : "blocked",
        landing: "not_sent",
        resendable: true,
        transient: rate,
        retryAt: rate ? blocked.retryAfter : undefined,
        at: new Date().toISOString(),
      });
      return "refused";
    }
    if (
      blocked.reason === "rate" &&
      !attempt.file &&
      blocked.retryAfter &&
      (await holdBack(attempt, outcomes, blocked.retryAfter))
    ) {
      return "deferred";
    }
    await finishOutboundMessage(db, rowId, "failed");
    return "refused";
  }
  // Something with words in it that did not go, such as a send cut off part way.
  const unsent = outcomes.some(
    (outcome, index) =>
      outcome.mode === "skipped" && (attempt.bubbles[index] ?? "") !== ""
  );
  if (unsent) {
    if (attempt.nowOrNot === true) return notNow(attempt, outcomes);
    if (attempt.retakes) {
      // The provider would not take it as it is, and taking it again changes nothing.
      await failRetake(attempt, outcomes, {
        class: "other",
        landing: "not_sent",
        resendable: true,
        transient: false,
        at: new Date().toISOString(),
      });
      return "refused";
    }
    await finishOutboundMessage(db, rowId, "failed");
    return "refused";
  }
  // A person can react to any bubble, so each one has to find its way back here.
  await finishOutboundMessage(
    db,
    rowId,
    "sent",
    [
      ...new Set([
        ...(attempt.earlier?.landedIds ?? []),
        ...(attempt.retakes?.landedIds ?? []),
        ...idsOf(outcomes),
      ]),
    ],
    attempt.withNotice
  );
  if (attempt.withNotice) noteNotice(attempt.conversationId);
  return "landed";
}

// A send budget per channel (decisions RBC1 to RBC9) -----------------------------------------

/** A send of words alone, which can ride with another message or carry what rides. */
function wordsOnly(input: OwedSend) {
  return (
    input.bubbles.some((bubble) => bubble !== "") &&
    input.options === undefined &&
    input.file === undefined &&
    input.handoff === undefined
  );
}

type Riding = Awaited<ReturnType<typeof ridersOf>>[number];

const asRider = (row: Riding): Rider => ({
  id: row.id,
  bubbles: row.deferred.bubbles,
  buttons: (row.deferred.buttons?.length ?? 0) > 0,
  after: row.after,
});

/** How a held line went, counted for the operators by channel and why, never what it said. */
function countRide(
  input: Pick<OwedSend, "market" | "conversation">,
  outcome: "hold" | "sent",
  why: RideReason,
  count = 1
) {
  traceMetric("channel.outcome", count, {
    market: input.market,
    channel: input.conversation.channel,
    kind: "proactive",
    outcome,
    // A turn's budget, or a window the channel will not send freely into (RBC6).
    id: why === "turn" ? "channel_budget" : "window",
  });
}

/**
 * Held to go with the turn's next message (RBC3, RBC6). It is never dropped: a hand-back that no
 * answer takes goes on its own after `rideMs`, and a line held for the window waits for the person's
 * next message, looked at again by the sweep every `windowRideMs`. An approved template would reach
 * them sooner, and none is configured: a cold start stays the one path `outbound-paths.test.ts`
 * allows, so sending one here waits for that to be reviewed (RBC7).
 */
async function rideLater(
  input: OwedSend,
  rowId: bigint,
  why: RideReason
): Promise<SendResult> {
  const now = Date.now();
  const retryAt = new Date(
    now + (why === "turn" ? sendBudget.rideMs : sendBudget.windowRideMs)
  ).toISOString();
  const riding: RidingSend = {
    retryAt,
    firstDeferredAt: new Date(now).toISOString(),
    bubbles: input.bubbles,
    landedIds: [],
    buttons: input.buttons,
    withNotice: false,
    traceId: currentTrace()?.traceId,
    quiet: input.quiet,
    effect: input.effect,
    rides: why,
    place: input.place,
    replaces: input.replaces,
  };
  await holdToRide(db, rowId, riding);
  // The newest line for its fact replaces any held before it (SXSY4-2): a failed look leaves both,
  // as before, so nothing is ever lost, only said twice.
  if (input.replaces !== undefined) {
    await supersedeRiders(db, {
      conversationId: input.conversationId,
      replaces: input.replaces,
      newest: rowId,
    }).catch((cause: unknown) => {
      logFailure("riders", cause);
    });
  }
  // A hand-back no answer takes goes on its own soon, from this process if it is still here.
  if (why === "turn") comeBackAt(rowId, retryAt);
  countRide(input, "hold", why);
  if (why === "turn" && input.turnSeenOpen === true) {
    await goneWithItsTurn(input).catch((cause: unknown) => {
      logFailure("riders", cause);
    });
  }
  return "deferred";
}

/**
 * A line held because a turn was open goes now if that turn has ended since (SXR37). The hold is
 * written before the turn is read, as a turn writes its end before it reads what rides
 * (`settleConversationTurn`, then `sendRiders`): so either the turn's end saw this hold, or this
 * sees the turn ended, and `claimRiders` lets only one of the two send it. A crisis pause holds it
 * still, as a crisis turn's end sends nothing that rode (RBC5): the resend waits the pause out.
 */
async function goneWithItsTurn(input: OwedSend) {
  if (await turnOpenIn(db, input.conversationId)) return;
  const crisisUntil = Math.max(
    (await crisisUntilOfPersonAt(db, input.conversationId)) ?? 0,
    crisisHeldHere(input.conversationId) ?? 0
  );
  if (crisisUntil > Date.now()) return;
  await sendRiders(input);
}

/** What rides in this conversation, claimed for one answer, as that answer's message carries it. */
async function takeRiders(input: OwedSend) {
  const rows = await ridersOf(db, input.conversationId);
  if (rows.length === 0) return undefined;
  const folded = foldRiders({
    answer: input.bubbles,
    answerHasButtons: (input.buttons?.length ?? 0) > 0,
    riders: rows.map(asRider),
    chars: sendBudget.foldChars,
  });
  const claimed = new Set(await claimRiders(db, folded.taken));
  if (claimed.size === 0) return undefined;
  if (claimed.size < folded.taken.length) {
    // Someone else took part of it: what this one claimed goes back, to go whole with the next.
    await settleRiders(
      rows.filter((row) => claimed.has(row.id)),
      false,
      input
    );
    return undefined;
  }
  const taken = rows.filter((row) => claimed.has(row.id));
  const buttons = taken.find((row) => row.id === folded.buttonsFrom)?.deferred
    .buttons;
  return { rows: taken, before: folded.before, after: folded.after, buttons };
}

/** Riders that went in a message are sent; ones whose message did not land are held again. */
async function settleRiders(
  rows: readonly Riding[],
  landed: boolean,
  input: Pick<OwedSend, "market" | "conversation">
) {
  /* oxlint-disable eslint/no-await-in-loop -- Each row its own update, in the order held. */
  for (const row of rows) {
    if (landed) {
      await finishOutboundMessage(db, row.id, "sent");
    } else {
      await holdToRide(db, row.id, row.deferred);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (landed && rows.length > 0) {
    for (const why of ["turn", "window"] as const) {
      const count = rows.filter((row) => row.rides === why).length;
      if (count > 0) countRide(input, "sent", why, count);
    }
  }
}

/**
 * What still rides in a conversation once its turn is over, because no answer could carry it: a
 * hand-back beside an answer with buttons of its own, or a held line on a turn that said nothing
 * (RBC5). As few messages as hold them, each its own send, and never dropped: one that does not
 * land is held again.
 */
export async function sendRiders(input: Addressee) {
  const rows = await ridersOf(db, input.conversationId);
  if (rows.length === 0) return;
  const messages = ridersAlone(rows.map(asRider), sendBudget.foldChars);
  /* oxlint-disable eslint/no-await-in-loop -- One message at a time, in the order held. */
  for (const message of messages) {
    const claimed = new Set(await claimRiders(db, message.taken));
    const taken = rows.filter((row) => claimed.has(row.id));
    const [first] = taken;
    if (!first) continue;
    if (taken.length < message.taken.length) {
      await settleRiders(taken, false, input);
      continue;
    }
    const notice = await noticeDue(input.conversationId);
    const bubbles = [...message.before, ...message.after];
    const delivered = await deliver(
      {
        ...input,
        key: first.key,
        body: "",
        rowId: first.id,
        bubbles: oneMessageIn(
          input.market,
          notice ? withNoticeFolded(bubbles, notice.line) : bubbles
        ),
        buttons: taken.find((row) => row.id === message.buttonsFrom)?.deferred
          .buttons,
        withNotice: notice !== undefined,
      },
      controlFor(input.market, input.subjectHash)
    ).catch((cause: unknown) => {
      logFailure("riders", cause);
      return undefined;
    });
    if (delivered !== undefined) await heardIn(input, delivered);
    const outcomes = delivered?.outcomes;
    const landed = outcomes !== undefined && everyBubbleLanded(outcomes);
    if (landed) {
      await finishOutboundMessage(
        db,
        first.id,
        "sent",
        idsOf(outcomes),
        notice !== undefined
      );
      if (notice) noteNotice(input.conversationId);
      await settleRiders(taken.slice(1), true, input);
      countRide(input, "sent", first.rides);
    } else {
      await settleRiders(taken, false, input);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** A send's bubbles as one message where one reply holds and the send may be joined (ONR4). */
function oneMessageIn(
  market: string,
  bubbles: readonly string[],
  joins = true
): readonly string[] {
  return joins && oneReplyIn(market) ? asOneMessage(bubbles) : bubbles;
}

/** Reserve, say it, record how that went. A replayed event cannot message anyone twice. */
export async function sendOwed(input: OwedSend): Promise<SendResult> {
  // In hand from before the row can read `sending` until it is marked, so no sweep calls it stuck.
  const inHand = sendingKey(input.conversationId, input.key);
  sendingHere.set(inHand, (sendingHere.get(inHand) ?? 0) + 1);
  try {
    return await reserveAndSay(input);
  } finally {
    const left = (sendingHere.get(inHand) ?? 1) - 1;
    if (left > 0) sendingHere.set(inHand, left);
    else sendingHere.delete(inHand);
  }
}

async function reserveAndSay(input: OwedSend): Promise<SendResult> {
  const reserved =
    input.reserved ??
    (await reserveOutboundMessage(db, {
      conversationId: input.conversationId,
      channel: input.conversation.channel,
      idempotencyKey: input.key,
      turnKey: input.turnKey,
      body: input.body,
      cutAt: input.cutAt,
    })) ??
    (input.retryFailed
      ? await retryFailedOutboundMessage(db, {
          conversationId: input.conversationId,
          idempotencyKey: input.key,
        })
      : undefined);
  // This exact send already happened, or someone has it in hand.
  if (reserved === undefined) return "landed";
  if (input.ride !== undefined && wordsOnly(input)) {
    // What goes now or not at all never rides (SLK27): it is not held, its row is taken back.
    if (input.nowOrNot === true) {
      await takeBackUnsentOutbound(db, reserved);
      return "refused";
    }
    // Held to ride, it goes as words alone, so a line that opens it is their first (OWN40).
    return rideLater(
      { ...input, bubbles: openedWith(input.bubbles, input.opens) },
      reserved,
      input.ride
    );
  }
  // What rides in this conversation goes in this answer's one message, where it fits (RBC4).
  const riding =
    input.carries === true && wordsOnly(input)
      ? await takeRiders(input).catch((cause: unknown) => {
          logFailure("riders", cause);
          return undefined;
        })
      : undefined;
  const notice = await noticeDue(input.conversationId, {
    opensInteraction: input.opensInteraction,
  });
  // A line of ours that opens the words is their first lines where they go alone (OWN40); where
  // a card or a file may carry them, `deliver` places it.
  const own =
    input.carrier === undefined
      ? openedWith(input.bubbles, input.opens)
      : input.bubbles;
  const said = riding ? [...riding.before, ...own, ...riding.after] : own;
  // When the channel is asked for the reply, after every check and read of the send, so the send's
  // time splits into our code and the channel's own trip. The first write is kept, as the turn's
  // first bubble is (`first_delivered`), so the two pair up; a row written before this mark has no
  // such key, which reads as not measured, never as zero (BOB7).
  if (input.replyPart === true && input.turnKey !== undefined) {
    void recordTurnProgress(db, input.turnKey, {
      firstStages: { send_started: Date.now() },
    }).catch((cause: unknown) => {
      logFailure("trace", cause);
    });
  }
  const sent = await tryToSend({
    ...input,
    opens: input.carrier === undefined ? undefined : input.opens,
    rowId: reserved,
    // What this send says itself, before what rides in it and the notice (EMC16).
    ownWords: input.bubbles,
    buttons: riding?.buttons ?? input.buttons,
    // Both notices go at the end of what is said, the daily one too: it is still the first
    // message of their day, and the answer comes first (decision DN2). On a sad turn a market may
    // send it as a bubble of its own instead, still after the answer (the EQ round, section 2.5).
    // Where one reply holds, what was bubbles goes as one message, notice and riders in it (ONR4).
    // A question's prompt and a result's tries keep their places (RW1), shaped by their senders.
    // A page's link that is the words' last line stays last, the notice before it (MW3, JC9).
    bubbles: oneMessageIn(
      input.market,
      notice
        ? withNotice(
            said,
            notice.line,
            input.noticeApart === true ? "apart" : "folded",
            input.keptLast
          )
        : said,
      input.options === undefined && input.retakes === undefined
    ),
    withNotice: notice !== undefined,
    noticeLine: notice?.line,
  });
  // Held for a provider's wait, the answer still owes what rides in it, and goes with it then.
  if (riding) await settleRiders(riding.rows, sent !== "refused", input);
  if (notice && sent === "landed") {
    traceMetric("disclosure.sent", 1, {
      trigger: notice.kind,
      market: input.market,
      channel: input.conversation.channel,
    });
    if (notice.kind === "daily") {
      offerOurName(
        input.conversation,
        controlFor(input.market, input.subjectHash)
      );
    }
  }
  // Anything said to the turn itself, an answer or a line about the work, takes the place of the
  // turn's quiet status (QM2).
  const turnKey = input.turnKey;
  if (
    sent === "landed" &&
    turnKey !== undefined &&
    input.key.startsWith(`${turnKey}:reply:`)
  ) {
    await statusGivesWay({ ...input, turnKey });
  }
  return sent;
}

/**
 * They have reached their spend ceiling, and this says so with when it lifts. Once a window,
 * whichever way they got here, because a turn that ran into it and a message that came after
 * were each saying it once. Someone telling us about a death or a danger hears it each time,
 * in other words, because "i've hit my limit" alone is not a thing to say to that.
 */
export async function tellOfCeiling(
  input: Addressee & {
    readonly turnKey: string;
    readonly inboundId?: bigint | undefined;
    readonly grave: boolean;
  }
) {
  const now = Date.now();
  const { plane } = await productionComposition.source.effective();
  const window = ownEntry(plane.markets, input.market)?.spend?.window ?? "day";
  const facts = await zoneFactsOf(db, input.conversationId);
  const text = spendCeilingText(plane, {
    now,
    window,
    zone: facts ? personZone(facts, now).zone : undefined,
    grave: input.grave,
    testing: testingCapOn(ownEntry(plane.markets, input.market), () =>
      isFounder(input.subjectHash)
    ),
  });
  return sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subjectHash,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    key: input.grave
      ? `${input.turnKey}:grave`
      : `spend:${String(spendWindowStart(now, window))}`,
    body: text,
    bubbles: [text],
    // An earlier try at this one failed, so the person still has not heard it.
    retryFailed: true,
  });
}

/**
 * Kept for later with no attempt now: something has to land ahead of it that has not yet.
 * The sweep comes round, sends that first, and then this.
 */
export async function owedLater(input: OwedSend, retryAfterMs: number) {
  const reserved = await reserveOutboundMessage(db, {
    conversationId: input.conversationId,
    channel: input.conversation.channel,
    idempotencyKey: input.key,
    turnKey: input.turnKey,
    body: input.body,
  });
  if (reserved === undefined) return;
  const now = Date.now();
  await deferOutboundMessage(db, reserved, {
    retryAt: new Date(now + retryAfterMs).toISOString(),
    firstDeferredAt: new Date(now).toISOString(),
    bubbles: input.bubbles,
    landedIds: [],
    inboundId: input.inboundId?.toString(),
    withNotice: false,
  });
}

// The first bubble ------------------------------------------------------------------

export type DisclosureResult =
  | "told"
  /** It did not go, and it might yet. Nothing goes out ahead of it. */
  | "held"
  /** The provider will not carry it, and asking again changes nothing. */
  | "refused";

/** What says this person will not hear it however long anyone waits. */
const finalBlocks: ReadonlySet<string> = new Set([
  "opt_out",
  "policy",
  "market",
  "window",
]);

/** One try at the first bubble. `told` only when it actually went out. */
export async function sendDisclosure(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly senderId: string;
  readonly ctl: Ctl;
}): Promise<DisclosureResult> {
  const { conversationId, conversation, senderId, ctl } = input;
  const { plane } = await productionComposition.source.effective();
  const plain = disclosureText(plane, ctl.market);
  if (!plain) return "held";
  // Greeted by the name they gave on the sign-up page, since Linq gives none (FI3, wave 6
  // leftover 18). Only where the market says the plain line, so a market's own words stand.
  const callName =
    plain === onboardingText(plane, "disclosure")
      ? await callNameOf(db, conversation.channel, senderId).catch(
          () => undefined
        )
      : undefined;
  const disclosure = greetingText(
    { named: onboardingText(plane, "disclosureNamed"), plain },
    callName ?? undefined
  );
  // This runs where a channel has no consent step (iMessage), so no welcome follows a tap there:
  // the first bubble says where the beta stands too, after what this is, as Telegram's welcome
  // does (decision LM11). Nothing is lost if it cannot be read: the disclosure goes on its own.
  const welcome = await welcomeLine({
    market: ctl.market,
    subject: ctl.correlationHash ?? "",
  }).catch(() => undefined);
  const text = welcome === undefined ? disclosure : `${disclosure} ${welcome}`;
  const reserved = await claimDisclosureSend(db, {
    conversationId,
    channel: conversation.channel,
    body: text,
  });
  if (reserved === undefined) return "held";
  let outcomes: readonly Outcome[];
  try {
    outcomes = await productionComposition.stackFor(ctl.market).channel.say(
      conversation,
      [{ text }],
      // By its row, so a retry of this try is deduped and a retry after a provider said it
      // never landed is not. That one is a new row: see `forgetDisclosure`.
      { idempotencyKey: `disclosure:${reserved.toString()}` },
      ctl
    );
  } catch (cause) {
    logFailure("disclosure", cause);
    await finishOutboundMessage(db, reserved, "failed");
    return "held";
  }
  if (!everyBubbleLanded(outcomes)) {
    await finishOutboundMessage(db, reserved, "failed");
    return outcomes.some(
      (outcome) => outcome.mode === "blocked" && finalBlocks.has(outcome.reason)
    )
      ? "refused"
      : "held";
  }
  await finishOutboundMessage(db, reserved, "sent", idsOf(outcomes));
  await markDisclosed(db, conversation.channel, senderId);
  await recordNotice(db, conversationId, Date.now());
  offerOurName(conversation, ctl);
  traceMetric("disclosure.sent", 1, {
    trigger: "first",
    market: ctl.market,
    channel: conversation.channel,
  });
  auditLater({
    type: "disclosure.first_sent",
    actor: { kind: "system" },
    subject: ctl.correlationHash,
    market: ctl.market,
    channel: conversation.channel,
    traceId: ctl.trace?.traceId,
  });
  return "told";
}

// When the wait is over -------------------------------------------------------------

type DeferredRow = Awaited<ReturnType<typeof listDueDeferred>>["held"][number];
/** A held send whose words no key we hold opens (DAR13): it keeps only its codes. */
type LostRow = Awaited<ReturnType<typeof listDueDeferred>>["lost"][number];

/** A failure line is said once, so it is never asked to apologize for itself. */
async function tellItBroke(
  row: Pick<DeferredRow, "turnKey" | "idempotencyKey">,
  addressee: Addressee,
  kind: "turn_failed" | "reply_unsure",
  inboundId: string | undefined
) {
  if (!row.turnKey || row.idempotencyKey?.endsWith(":failure")) return;
  const { plane } = await productionComposition.source.effective();
  const text = failureText(plane, kind);
  await sendOwed({
    ...addressee,
    key: `${row.turnKey}:failure`,
    turnKey: row.turnKey,
    inboundId: inboundId ? BigInt(inboundId) : undefined,
    body: text,
    bubbles: [text],
  });
}

/**
 * A held send whose words no key we hold opens can never go (DAR13). The replica whose `take`
 * gets it ends it, it is counted by its place and never its words, and they hear the one line that
 * it broke, as for a line past its limit, unless it was only a status line or anything has stopped
 * messages to them since (a stop that cannot be read throws, and nothing is said). The rest of the
 * sweep goes on.
 */
async function endLost(row: LostRow, take: () => Promise<boolean>) {
  if (!(await take())) return;
  logFailure("fields at rest", row.why);
  if (isStatusLine(row.idempotencyKey ?? "")) return;
  const found = await addresseeOf(row);
  if (!found || (await whatStopsIt(row, found.identity)) !== undefined) return;
  await tellItBroke(row, found.addressee, "turn_failed", row.inboundId);
}

/** Who a held row is for, and what it takes to reach them with no webhook in hand. */
async function addresseeOf(
  row: Pick<
    DeferredRow,
    | "channel"
    | "userId"
    | "conversationId"
    | "providerConversationId"
    | "deliveryHint"
    | "market"
  >
) {
  const channel = channelIdSchema.safeParse(row.channel);
  const identity = await findIdentityForConversation(
    db,
    row.channel,
    row.userId
  );
  if (!channel.success || !identity) return undefined;
  const addressee: Addressee = {
    conversationId: row.conversationId,
    conversation: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
    market: row.market,
    subjectHash: subjectHash(channel.data, identity.externalId),
  };
  return { addressee, identity };
}

/**
 * What they were told stops messages, read again for a line held since (decision A2B5): a stop on
 * any chat of theirs, their account paused, or under age on any of them ends it. A crisis pause
 * holds a line we started until the pause ends (epoch ms). Read fresh, and a read that fails
 * throws, so nothing goes on a record nobody could read.
 */
async function whatStopsIt(
  row: Pick<DeferredRow, "userId" | "idempotencyKey" | "conversationId">,
  identity: { readonly phoneE164: string | null }
): Promise<"stop" | number | undefined> {
  const person = await identitiesOfPerson(db, {
    userId: row.userId,
    phoneE164: identity.phoneE164,
  });
  if (person.some((one) => one.ageStatus === "minor")) return "stop";
  const withdrawn = await Promise.all(
    person.map((one) =>
      hasWithdrawn(db, one.channel, subjectHash(one.channel, one.externalId))
    )
  );
  if (withdrawn.some(Boolean)) return "stop";
  const accounts = [
    ...new Set([row.userId, ...person.map((one) => one.userId)]),
  ];
  if ((await pauseOver(db, accounts)) !== undefined) return "stop";
  if (!row.idempotencyKey?.startsWith(proactiveKeyPrefix)) return undefined;
  const crisisUntil = await crisisUntilOfPersonAt(db, row.conversationId);
  return crisisUntil !== undefined && crisisUntil > Date.now()
    ? crisisUntil
    : undefined;
}

async function resend(row: DeferredRow) {
  const { deferred, idempotencyKey } = row;
  if (!deferred || idempotencyKey === null) return false;
  // A timer set for an earlier wait, when another resend has since been told to wait longer.
  if (Date.parse(deferred.retryAt) > Date.now()) return false;
  if (!(await claimDeferredOutbound(db, row.id))) return false;
  const found = await addresseeOf(row);
  if (!found) {
    await finishOutboundMessage(db, row.id, "failed");
    return false;
  }
  const { addressee, identity } = found;
  // A stop of any kind since it was held, on any chat of theirs, ends it; a crisis pause waits.
  const stops = await whatStopsIt(row, identity);
  if (stops === "stop") {
    await suppressOutboundMessage(db, row.id);
    if (row.turnKey) recordTag(row.turnKey, "reply_dropped", "stopped");
    return false;
  }
  if (stops !== undefined) {
    await deferOutboundMessage(db, row.id, {
      ...deferred,
      retryAt: new Date(stops).toISOString(),
    });
    return false;
  }
  // A held line goes on its own only into an open window, and otherwise waits for their next
  // message, held again: never dropped, whatever the channel says (RBC6).
  const rides = rideOf(deferred);
  if (rides !== undefined) {
    const policy = await productionComposition
      .stackFor(row.market)
      .channel.policy(
        addressee.conversation,
        controlFor(row.market, addressee.subjectHash)
      )
      .catch(() => undefined);
    if (policy?.canSendFreeform !== true) {
      await holdToRide(db, row.id, {
        ...deferred,
        retryAt: new Date(Date.now() + sendBudget.windowRideMs).toISOString(),
        rides: "window",
      });
      return false;
    }
  }
  const inboundId = deferred.inboundId ? BigInt(deferred.inboundId) : undefined;
  const newer =
    inboundId !== undefined &&
    (await newestInboundId(db, row.conversationId)) > inboundId;
  // They have moved on and the next turn answers everything, or they said stop.
  if (
    newer ||
    (await hasWithdrawn(
      db,
      addressee.conversation.channel,
      addressee.subjectHash
    ))
  ) {
    await suppressOutboundMessage(db, row.id);
    if (row.turnKey) recordTag(row.turnKey, "reply_dropped", "stale");
    return false;
  }
  // Work in progress, and the work has shown itself since, so it would only arrive after the reply.
  if (
    isStatusLine(idempotencyKey) &&
    row.turnKey &&
    (await turnDeliveryState(db, row.turnKey)).answered
  ) {
    await suppressOutboundMessage(db, row.id);
    return false;
  }
  // Past the limit it is over, whatever the wait said, before anything is sent. A model's
  // line answers a moment that has gone. They hear that it broke instead.
  if (
    isModelLine(idempotencyKey) &&
    Date.now() - Date.parse(deferred.firstDeferredAt) > deferLimitMs
  ) {
    await finishOutboundMessage(db, row.id, "failed");
    if (!isStatusLine(idempotencyKey)) {
      await tellItBroke(row, addressee, "turn_failed", deferred.inboundId);
    }
    return false;
  }
  // A wait can run past midnight, and what goes first in a day says what this is.
  const notice =
    identity.disclosedAt === null || deferred.withNotice === true
      ? undefined
      : await noticeDue(row.conversationId);
  // A line held to ride that goes on its own is one message too (ONR4); one partly landed keeps
  // its places, since `asOneMessage` leaves bubbles with a landed one among them as they are.
  const owed = deferred.choice
    ? [deferred.choice.prompt]
    : oneMessageIn(row.market, deferred.bubbles);
  const attempt: Attempt = {
    ...addressee,
    key: idempotencyKey,
    turnKey: row.turnKey ?? undefined,
    inboundId,
    body: "",
    rowId: row.id,
    // The notice goes at the end of what is still to go, since what landed has landed (DN2).
    bubbles: notice ? withNoticeFolded(owed, notice.line) : owed,
    options: deferred.choice?.options,
    buttons: deferred.buttons,
    handoff: deferred.handoff,
    quiet: deferred.quiet,
    effect: deferred.effect,
    withNotice: deferred.withNotice === true || notice !== undefined,
    earlier: deferred,
    // Its own words as first given (EMC16): a row held before they were kept answers no mail.
    ownWords: deferred.ownWords,
    // A held line claimed back here asks, right before the channel, that nothing dropped it since
    // the claim: a stop (a watch's line, AE154, and any other), or a forget that named what it
    // says (SXR14). Dropped, it never goes.
    whileSending: true,
  };
  if (identity.disclosedAt === null) {
    const told = await sendDisclosure({
      conversationId: row.conversationId,
      conversation: addressee.conversation,
      senderId: identity.externalId,
      ctl: controlFor(row.market, addressee.subjectHash),
    });
    if (told !== "told") {
      const again = new Date(Date.now() + 30_000).toISOString();
      // Past the limit it is over. Nothing may go out ahead of what they have to be told.
      if (!(await holdBack(attempt, [], again))) {
        await finishOutboundMessage(db, row.id, "failed");
      }
      return false;
    }
  }
  const sent = await tryToSend(attempt);
  if (sent === "landed" && row.turnKey) recordStage(row.turnKey, "delivered");
  // Refused, it broke and they hear so; refused because a stop or a forget dropped it since the
  // claim, nothing broke, and it stays as it was dropped (SXR14). Unread, it broke, as before.
  if (
    sent === "refused" &&
    (await outboundEndedFailed(db, row.id).catch(() => true))
  ) {
    await tellItBroke(row, addressee, "turn_failed", deferred.inboundId);
  }
  return sent === "landed";
}

/** It carries on the trace it started on, so a message held back can still be walked back. */
function resendInTrace(row: DeferredRow) {
  const traceId = row.deferred?.traceId;
  return withTrace(
    traceId ? { traceId, turnKey: row.turnKey ?? undefined } : undefined,
    () => resend(row)
  );
}

function onResendFailed(cause: unknown) {
  logFailure("resend", cause);
}

/** On this process, when the wait is over. If it is gone by then, the sweep does this. */
function comeBackAt(id: bigint, retryAfter: string) {
  const timer = setTimeout(
    () => {
      void readDeferredOutbound(db, id)
        .then((row) => (row ? resendInTrace(row) : false))
        .catch(onResendFailed);
    },
    Math.max(0, Date.parse(retryAfter) - Date.now())
  );
  // Nothing should stay alive just for this: the row is what makes it durable.
  timer.unref();
}

/**
 * A claim nobody finished: the process that held it died mid-send. Nobody can say whether it
 * landed, and a provider with no idempotency key would say a model's line twice if asked
 * again, so that line ends in the honest one. A fixed line is worth saying twice to be sure.
 */
async function settleExpiredClaims(now: number) {
  const claimedBefore = new Date(now - claimLeaseMs);
  const { held: expired, lost } = await listExpiredDeferredClaims(db, {
    claimedBefore,
    limit: dueBatch,
  });
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each can be a message to a person. */
  for (const row of expired) {
    const key = row.idempotencyKey ?? "";
    const taken = await settleExpiredDeferredClaim(db, {
      id: row.id,
      claimedBefore,
      again: !isModelLine(key),
    });
    if (taken && isModelLine(key) && !isStatusLine(key)) {
      const found = await addresseeOf(row);
      if (found) {
        await tellItBroke(
          row,
          found.addressee,
          "turn_failed",
          row.deferred?.inboundId
        );
      }
    }
  }
  // Never put back to go again: what it would send cannot be read (DAR13).
  for (const row of lost) {
    await endLost(row, () =>
      settleExpiredDeferredClaim(db, {
        id: row.id,
        claimedBefore,
        again: false,
      })
    ).catch(onResendFailed);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

type StuckReply = Awaited<ReturnType<typeof listStuckReplies>>[number];

/**
 * Whether the person hears the honest line for a reply that may never have reached them (DL-1,
 * ruling R8). Not when a later reply on the turn was sent, not past the cut-off, and not when they
 * have said stop since. A stop that cannot be read throws, and the caller counts that as not told:
 * a missing read never reads as allowed.
 */
async function tellOfStuckReply(row: StuckReply, now: number) {
  if (row.laterReplySent) return "later_reply";
  if (now - row.createdAt.getTime() >= stuckReplies.tellWithinMs) return "old";
  const found = await addresseeOf(row);
  if (!found) return "no_one";
  if ((await whatStopsIt(row, found.identity)) !== undefined) return "stopped";
  await tellItBroke(
    row,
    found.addressee,
    "reply_unsure",
    row.deferred?.inboundId
  );
  return "told";
}

/**
 * The sends this process has in hand, by chat and key, counted from before the row is reserved or
 * taken again until the send is marked (decision G7V2). A row in it is still with the provider,
 * however long that takes (a slow upload, a stall, the machine asleep), so the stuck-reply sweep
 * leaves it. It holds for this process alone: a second replica would need a lease of its own.
 */
const sendingHere = new Map<string, number>();

function sendingKey(conversationId: string, key: string) {
  return `${conversationId}\u0000${key}`;
}

/**
 * A turn's reply a process died sending: reserved, then never marked, so it stayed `sending` for
 * good, read as said by everything that asks and kept past retention (DL-1). Nobody can say whether
 * it landed, and a provider with no idempotency key would say it twice if asked again, so it ends
 * `failed`, for one replica alone, and retention takes it on its own schedule.
 */
async function settleStuckReplies(now: number) {
  const reservedBefore = new Date(now - claimLeaseMs);
  const stuck = await listStuckReplies(db, { reservedBefore, limit: dueBatch });
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each can be a message to a person. */
  for (const row of stuck) {
    const inHand =
      row.idempotencyKey !== null &&
      sendingHere.has(sendingKey(row.conversationId, row.idempotencyKey));
    if (inHand) continue;
    if (!(await settleStuckReply(db, { id: row.id, reservedBefore }))) continue;
    const outcome = await tellOfStuckReply(row, now).catch((cause: unknown) => {
      logFailure("resend", cause);
      return "unread" as const;
    });
    traceMetric("send.stuck_settled", 1, { channel: row.channel, outcome });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Whatever has waited long enough. Each is one atomic claim, so replicas can all run this. */
export async function resendDueMessages(now: number) {
  await settleExpiredClaims(now);
  await settleStuckReplies(now);
  const { held: due, lost } = await listDueDeferred(db, {
    now,
    limit: dueBatch,
  });
  let resent = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each is a message to a person. */
  for (const row of due) {
    if (await resendInTrace(row).catch(onResendFailed)) resent += 1;
  }
  // Ended for good, by the replica that claims each, so none of them stays at the head (DAR13).
  for (const row of lost) {
    await endLost(row, async () => {
      if (!(await claimDeferredOutbound(db, row.id))) return false;
      await finishOutboundMessage(db, row.id, "failed");
      return true;
    }).catch(onResendFailed);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return resent;
}

/**
 * A turn's one quiet status ("Reading it now.", "One sec.") makes way for the answer once that is
 * on their screen (QM2): it was there for the wait, and the answer takes its place, so a person
 * reads the answer and not the machinery before it. Where a channel cannot take a message back it
 * stays. Only its row is read before the send returns, and a failure leaves the line where it was.
 */
async function statusGivesWay(turn: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly turnKey: string;
}) {
  try {
    const row = await outboundByKey(db, {
      conversationId: turn.conversationId,
      key: `${turn.turnKey}:status`,
    });
    if (row?.status !== "sent" || row.providerMessageId === null) return;
    // The channel's own pace can hold a take-back a moment: nothing that sends waits on it.
    void productionComposition
      .stackFor(turn.market)
      .channel.unsendMany?.(
        turn.conversation,
        [row.providerMessageId, ...(row.laterProviderMessageIds ?? [])],
        {
          market: turn.market,
          signal: AbortSignal.timeout(10_000),
          correlationHash: turn.subjectHash,
        }
      )
      .catch((cause: unknown) => {
        logFailure("status line", cause);
      });
  } catch (cause) {
    logFailure("status line", cause);
  }
}
