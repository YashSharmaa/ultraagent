/**
 * The way in, on a channel that gives us no number and asks for consent first, and the way
 * out on every channel. Everything here runs before the gate has passed: no model is
 * involved and nothing a person wrote is stored, so someone who never gets in leaves a
 * hash and a count behind. Their first message's own words wait in this process's memory
 * alone, to be answered once they are in (SXS2-8, `./first-words.ts`). See
 * docs/architecture.md section 13.
 */
import { createHash } from "node:crypto";
import { freezeCounts } from "../usage/count";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { decideNotice, withNoticeFolded } from "@core/turn/disclosure";
import {
  fillName,
  noticeText,
  onboardingText,
  senderIsProven,
} from "@core/turn/entry";
import { greetingName, greetingText } from "@core/turn/greeting";
import {
  consentOptionId,
  contactOptionId,
  decideOnboarding,
  decideWithdrawal,
  onboardingSignal,
  provedConsentOptionId,
  provedConsentTagOf,
  withdrawalSignal,
} from "@core/turn/onboarding";
import type { OnboardingMove, OnboardingState } from "@core/turn/onboarding";
import type {
  ChannelEvent,
  ChoiceOption,
  ConversationRef,
  InboundMessage,
  Outcome,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { ChannelId } from "@core/control-plane/types";
import type { ConsentSource } from "@core/rights/consent";
import { db } from "@db";
import {
  conversationOwner,
  findChannelIdentity,
  markDisclosed,
  recordTurnProgress,
} from "@db/services/messaging";
import {
  claimDoorEvent,
  findOnboarding,
  markStoppedInTranscript,
  moveOnboarding,
  releaseDoorEvent,
  undoOnboardingMove,
} from "@db/services/onboarding";
import type { OnboardingRow } from "@db/services/onboarding";
import { pauseSchedulesOf } from "@db/services/proactive";
import { forgetConsent, recordConsent } from "@db/services/rights";
import { endWorkOf } from "../orchestration/ending";
import { admit } from "./admission";
import { askAtTheDoor, sayAtTheDoor } from "./delivery";
import { publicWebOrigin } from "@shared/environment/origin";
import { acceptInboundMessage, declineOnce } from "./inbound";
import {
  answerFirstWords,
  answerWaits,
  forgetFirstWords,
  keepFirstWordsOf,
} from "./first-words";
import { asOneStep } from "./one-reply";
import { holdInviteFrom } from "./invites";
import { holdCircleCodeFrom } from "../circles/door";
import { maskedNumber } from "@core/portal/number";
import { claimStartFrom, proofWaitingFor, takeProofOf } from "./portal";
import { setCallName } from "@db/services/portal";
import { noteChannelLanguage } from "@db/services/channel-links";
import type { TurnSender } from "./inbound";
import { sayWelcomeBack, welcomeAfterConsent } from "./welcome";
import { captureSecondChannel } from "./second-channel";
import { subjectHash } from "./subject";
import {
  auditLater,
  currentTrace,
  logFailure,
  noteStopHeld,
  traceMetric,
} from "./trace";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;
type OptOutEvent = Extract<ChannelEvent, { readonly type: "opt_out" }>;

export type DoorGate =
  /** Past the gate. This goes on to a turn like any other message. */
  | { readonly outcome: "pass" }
  /** Answered here. What is left runs behind the webhook's acknowledgement. */
  | {
      readonly outcome: "handled";
      readonly answer?: (() => Promise<void>) | undefined;
    };

const handled: DoorGate = { outcome: "handled" };

function doorCtl(subject: string, market = "door"): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: subject,
    trace: currentTrace(),
  };
}

/**
 * What someone agreed to changed, whichever path changed it. A stop must work whatever the
 * ledger is doing, so a failure here is loud and stops nothing. Someone turned away has their
 * link to it destroyed: they leave a hash, and nothing about what they agreed to.
 */
async function moveAndRecord(
  input: Parameters<typeof moveOnboarding>[1],
  how: ConsentSource = "onboarding_tap"
): ReturnType<typeof moveOnboarding> {
  const moved = await moveOnboarding(db, input);
  if (!moved) return moved;
  const { consent, consentWording } = input.to;
  const fields = {
    actor: { kind: "user" as const },
    subject: input.handleHash,
    channel: input.channel,
    reasonCode: "ai_processing",
  };
  /** Every consent and withdrawal is on this ledger too. A failure there stops no stop. */
  const onConsentLedger = (
    action: "given" | "withdrawn",
    source: ConsentSource
  ) => {
    void recordConsent(db, {
      subjectHash: input.handleHash,
      channel: input.channel,
      scope: "ai_processing",
      action,
      source,
      template: consentWording ?? undefined,
    }).catch((cause: unknown) => {
      logFailure("consent ledger", cause);
    });
  };
  if (consent === "give") {
    onConsentLedger("given", how);
    auditLater({
      ...fields,
      type: "consent.recorded",
      detail: consentWording ? { consentTemplate: consentWording } : undefined,
    });
  }
  if (consent === "revoke") {
    onConsentLedger("withdrawn", how);
    auditLater({ ...fields, type: "consent.revoked" });
    // A stop counts nothing more, and what was counted freezes and ages out (D14).
    freezeCounts(input.handleHash);
    traceMetric("channel.opt_out_received", 1, { channel: input.channel });
  }
  if (consent === "forget") {
    void forgetConsent(db, input.handleHash).catch((cause: unknown) => {
      logFailure("consent forget", cause);
    });
    void productionComposition.ledger
      .forgetSubject(input.handleHash)
      .catch((cause: unknown) => {
        logFailure("consent forget", cause);
      });
  }
  return moved;
}

function stateOf(row: OnboardingRow | undefined): OnboardingState | undefined {
  return row
    ? {
        stage: row.stage,
        prompts: row.prompts,
        promptedAt: row.promptedAt?.getTime(),
        consented: row.consentedAt !== null && row.revokedAt === null,
      }
    : undefined;
}

/** Which words someone agreed to, so that can be shown later. Not the words. */
function wordingDigest(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function landed(outcomes: readonly Outcome[]) {
  return !outcomes.some((outcome) => outcome.mode === "blocked");
}

async function currentPlane() {
  return (await productionComposition.source.effective()).plane;
}

/**
 * Someone asked yesterday and writing today gets the notice with the reminder, because it is
 * the first message of their day whoever they are. There is no thread here to read, and the
 * time they were last asked is the time they were last told.
 */
function withWayInNotice(
  plane: Awaited<ReturnType<typeof currentPlane>>,
  text: string,
  lastAskedAt: number | undefined
) {
  if (lastAskedAt === undefined) return text;
  const kind = decideNotice({ now: Date.now(), lastNoticeAt: lastAskedAt });
  // At the end, after what is asked, as everywhere else (decision DN2).
  return kind
    ? (withNoticeFolded([text], noticeText(plane, kind))[0] ?? text)
    : text;
}

/**
 * The public page the consent step links, or none where a phone could not open it, and then the
 * sentence that links it goes (decisions LB7, LK1).
 */
function trustPage() {
  const origin = publicWebOrigin();
  return origin === undefined ? undefined : `${origin}/trust`;
}

/**
 * The share-number question. Someone the page already told hears it confirms the number they typed
 * there, and "Same as on the site", which every way in on the page now shows (OB-3).
 */
function agreeAndShareWords(
  plane: Awaited<ReturnType<typeof currentPlane>>,
  fromThePage: boolean
) {
  return onboardingText(plane, "agreeAndShare", { trust: trustPage() })
    .replaceAll(
      "{{lead}}",
      fillName(
        plane,
        fromThePage
          ? plane.copy.onboarding.agreeAndShareSame
          : plane.copy.onboarding.agreeAndShareLead
      )
    )
    .replaceAll(/\s{2,}/gu, " ");
}

/** A question of the way in: its words, with the notice where a reminder owes one, and its button. */
interface Asking {
  readonly part: string;
  readonly words: string;
  readonly options: readonly ChoiceOption[];
}

/** Says the steps of getting in. Each one is fixed text from the control plane. */
function stepSender(input: {
  readonly door: ChannelDoor;
  readonly conversation: ConversationRef;
  readonly eventId: string;
  readonly subject: string;
  /** Epoch ms of the prompt this would be a reminder of, on a thread nobody can read yet. */
  readonly promptedAt?: number | undefined;
  /** The first name their channel shows, to greet them by (decision OB1). */
  readonly senderName?: string | undefined;
  /** They came from the sign-up page, which already said what happens to what they write. */
  readonly fromThePage?: boolean | undefined;
  /**
   * The number the page proved, still waiting for this chat (SMS10): the consent ask names it,
   * masked, and its yes carries the proof's tag, so only that yes takes it.
   */
  readonly proof?:
    | { readonly masked: string; readonly tag: string }
    | undefined;
  /** Who is coming back, for the welcome back's line from its set (R2, PSB3). */
  readonly returning?:
    | {
        readonly userId: string;
        readonly market: string;
        readonly zone: string | null;
      }
    | undefined;
  /** What they sent, which says what language the welcome back goes out in. */
  readonly words?: string | undefined;
}) {
  const { door, conversation, eventId, subject } = input;
  const key = (part: string) => `onboarding:${eventId}:${part}`;
  /** The first bubble greets them by name where their channel shows one that reads as a name. */
  const wordsOf = (
    plane: Awaited<ReturnType<typeof currentPlane>>,
    part: "disclosure" | "help"
  ) =>
    part === "disclosure"
      ? greetingText(
          {
            named: onboardingText(plane, "disclosureNamed"),
            plain: onboardingText(plane, "disclosure"),
          },
          input.senderName
        )
      : onboardingText(plane, part);
  const say = async (part: "disclosure" | "help", dismissPrompt = false) =>
    sayAtTheDoor({
      door,
      conversation,
      text: wordsOf(await currentPlane(), part),
      key: key(part),
      ctl: doorCtl(subject),
      dismissPrompt,
      // Each says what this is itself.
      withNotice: false,
    });
  const consentAsk = async (
    part: "consent" | "consentReminder"
  ): Promise<Asking> => {
    const current = await currentPlane();
    const { proof } = input;
    // A proved number is named first, masked, so whoever opened the link sees whose it is before
    // the yes that takes it (SMS10).
    const named =
      proof === undefined
        ? ""
        : `${onboardingText(current, "provedNumber").replaceAll("{{masked}}", proof.masked)} `;
    return {
      part,
      words: withWayInNotice(
        current,
        `${named}${onboardingText(current, part, { trust: trustPage() })}`,
        part === "consentReminder" ? input.promptedAt : undefined
      ),
      options: [
        {
          id:
            proof === undefined
              ? consentOptionId
              : provedConsentOptionId(proof.tag),
          label: onboardingText(current, "consentButton"),
        },
      ],
    };
  };
  /** Consent and the number in one tap, under a button that says Agree (decision FI4). */
  const agreeAndShareAsk = async (
    part: "agreeAndShare" | "agreeAndShareReminder"
  ): Promise<Asking> => {
    const current = await currentPlane();
    return {
      part,
      words: withWayInNotice(
        current,
        part === "agreeAndShare"
          ? agreeAndShareWords(current, input.fromThePage === true)
          : onboardingText(current, part),
        part === "agreeAndShareReminder" ? input.promptedAt : undefined
      ),
      options: [
        {
          id: contactOptionId,
          label: onboardingText(current, "agreeAndShareButton"),
          requests: "contact",
        },
      ],
    };
  };
  /** `prompt` is the question's words with what goes before them in the same message (OBM1). */
  const put = (asking: Asking, prompt = asking.words) =>
    askAtTheDoor({
      door,
      conversation,
      prompt,
      options: asking.options,
      key: key(asking.part),
      ctl: doorCtl(subject),
    });
  return {
    say,
    async finish(part: "welcome" | "welcomeBack" | "stopped") {
      // Someone known coming back hears a line from the set, on the record so the next one can
      // leave it out; anything that fails says today's line the way it always has (PSB3).
      if (part === "welcomeBack" && input.returning !== undefined) {
        const said = await sayWelcomeBack({
          door,
          conversation,
          ...input.returning,
          subject,
          eventId,
          person: greetingName(input.senderName),
          words: input.words ?? "",
        }).catch((cause: unknown) => {
          logFailure("welcome back", cause);
          return undefined;
        });
        if (said !== undefined) return;
      }
      await sayAtTheDoor({
        door,
        conversation,
        text: onboardingText(await currentPlane(), part),
        key: key(part),
        ctl: doorCtl(subject),
        dismissPrompt: true,
        // The other two say what this is themselves, and this one is a line like any other.
        withNotice: part === "stopped",
      });
    },
    async askConsent(part: "consentReminder") {
      return put(await consentAsk(part));
    },
    async askAgreeAndShare(part: "agreeAndShareReminder") {
      return put(await agreeAndShareAsk(part));
    },
    /**
     * The disclosure and the first ask as the one message this step sends, under the ask's button
     * (decision OBM1): the disclosure first and word for word, a blank line, then the ask's own
     * words, so the button sits on the words someone agrees to. Where the two cannot go as one
     * (OBM2), the disclosure goes alone and the ask only once it landed, as before.
     */
    async discloseAndAsk(part: "consent" | "agreeAndShare") {
      const current = await currentPlane();
      const asking =
        part === "consent"
          ? await consentAsk(part)
          : await agreeAndShareAsk(part);
      const joined = asOneStep(wordsOf(current, "disclosure"), asking.words, {
        chars: door.entry.askChars,
      });
      if (joined !== undefined) return [await put(asking, joined)];
      const disclosed = await say("disclosure", true);
      return landed(disclosed) ? [await put(asking)] : disclosed;
    },
    async askContact(part: "contact" | "contactReminder") {
      const current = await currentPlane();
      return askAtTheDoor({
        door,
        conversation,
        prompt: withWayInNotice(
          current,
          onboardingText(current, part),
          part === "contactReminder" ? input.promptedAt : undefined
        ),
        options: [
          {
            id: contactOptionId,
            label: onboardingText(current, "contactButton"),
            requests: "contact",
          },
        ],
        key: key(part),
        ctl: doorCtl(subject),
      });
    },
  };
}

/**
 * A person with a conversation here has work that has to stop with them. Only theirs: a
 * stop from anyone else in the same chat id says nothing about whose thread this is.
 */
async function stopTheirWork(input: {
  readonly conversation: ConversationRef;
  readonly eventId: string;
  readonly userId: string;
  readonly sender: (conversationId: string) => TurnSender;
}) {
  const channel = input.conversation.channel;
  const conversationId = await markStoppedInTranscript(db, {
    channel,
    providerConversationId: input.conversation.conversationId,
    providerEventId: `${channel}:${input.eventId}`,
    userId: input.userId,
  });
  // What they set up stays stopped too, until they say. Starting again is not saying that.
  await pauseSchedulesOf(db, [input.userId]);
  // Work under way ends here, in the row, and whatever it was doing is told to stop.
  await endWorkOf({ conversationId, reason: "stopped" });
  return async () => {
    if (conversationId) await input.sender(conversationId).restart();
  };
}

/**
 * Starting again does not undo what their age did, and nothing is recorded as if it could. The
 * gate, which every message goes through, is who tells them, and only as often as a decline may.
 */
function startsAMinor(
  step: { readonly action: string },
  identity: { readonly ageStatus: string } | undefined
) {
  return step.action === "welcome_back" && identity?.ageStatus === "minor";
}

async function admitWithEvidence(input: {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly row: OnboardingRow | undefined;
  readonly subject: string;
  /** The number came from the one-tap button that said Agree, so it is their consent too. */
  readonly consentWithNumber?: boolean | undefined;
  /** Who answers their first message as a turn, once they are in (SXS2-8). */
  readonly sender: (conversationId: string) => TurnSender;
  /**
   * Their yes was the consent button, and the number the one the page proved by its code (SMS1):
   * recorded on the consent step's own words, as a tap on that button always is.
   */
  readonly consentByTap?: boolean | undefined;
  /** The number came from the page's proof, through a link, and not from the channel (SMS10). */
  readonly numberFromPage?: boolean | undefined;
}): Promise<DoorGate> {
  const { door, message, row, subject } = input;
  const channel = message.conversation.channel;
  const admission = await admit(message, door, new AbortController().signal, {
    numberFromPage: input.numberFromPage === true,
  });
  if (admission.outcome === "ignored") return handled;
  if (admission.outcome === "declined") {
    // Turned away, they leave a hash and where they got to, not what they agreed to, and nothing
    // they wrote waits for them (SXS2-8).
    forgetFirstWords(channel, subject);
    await moveAndRecord({
      channel,
      handleHash: subject,
      from: row,
      to: { stage: "declined", prompts: 0, prompted: false, consent: "forget" },
    });
    return {
      outcome: "handled",
      answer: () => declineOnce(door, message, admission),
    };
  }
  // Asked in one tap, the agreement is the wording that button sat under (decision FI4).
  const agreed =
    input.consentWithNumber === true
      ? wordingDigest(
          agreeAndShareWords(
            await currentPlane(),
            admission.bound !== undefined
          )
        )
      : input.consentByTap === true
        ? wordingDigest(
            onboardingText(await currentPlane(), "consent", {
              trust: trustPage(),
            })
          )
        : undefined;
  await moveAndRecord({
    channel,
    handleHash: subject,
    from: row,
    to:
      agreed === undefined
        ? { stage: "admitted", prompts: 0, prompted: false }
        : {
            stage: "admitted",
            prompts: 0,
            prompted: false,
            consent: "give",
            consentWording: agreed,
          },
  });
  // The name they go by: the page's, or else the first name their channel shows (FI3).
  const channelName = greetingName(message.senderName);
  if (admission.bound?.callName === undefined && channelName !== undefined) {
    await setCallName(db, {
      channel,
      externalId: message.senderId,
      name: channelName,
      source: "channel",
    }).catch((cause: unknown) => {
      logFailure("call name", cause);
    });
  }
  // The language their app is set to, as the channel says it, below anything they say (ID9).
  if (message.languageCode !== undefined) {
    await noteChannelLanguage(db, {
      channel,
      externalId: message.senderId,
      language: message.languageCode,
    }).catch((cause: unknown) => {
      logFailure("channel language", cause);
    });
  }
  // Their number is a way to reach them if this one goes, with nothing to ask.
  await captureSecondChannel({
    channel,
    externalId: message.senderId,
    phoneE164: admission.identity.phoneE164,
    market: admission.market,
  });
  // They read the disclosure before they could get this far.
  await markDisclosed(db, channel, message.senderId);
  traceMetric("disclosure.sent", 1, {
    trigger: "first",
    market: admission.market,
    channel,
  });
  auditLater({
    type: "disclosure.first_sent",
    actor: { kind: "system" },
    subject,
    market: admission.market,
    channel,
    reasonCode: "consent_step",
  });
  const steps = stepSender({
    door,
    conversation: message.conversation,
    eventId: message.eventId,
    subject,
  });
  return {
    outcome: "handled",
    answer: async () => {
      // The welcome, where the beta stands with their invites, and one question: their age where
      // the market asks it, else the get-to-know one (decisions OB2 to OB5), or none where their
      // first message asked for something, which is answered next (SXS2-8).
      const proven = admission.identity.phoneE164;
      const welcomed = await welcomeAfterConsent({
        door,
        conversation: message.conversation,
        senderId: message.senderId,
        userId: admission.identity.userId,
        market: admission.market,
        subject,
        eventId: message.eventId,
        // A typed number that is not the one proven is said once, masked (design 1.3, rule 2).
        lead:
          admission.bound?.numberDiffers === true && proven
            ? fillName(
                await currentPlane(),
                (await currentPlane()).copy.onboarding.numberMismatch
              ).replaceAll("{{masked}}", maskedNumber(proven))
            : undefined,
        // Read only where no age is asked; where it is, once their year is in (`passAgeStep`).
        answering: () =>
          answerWaits({ market: admission.market, channel, subject }),
      }).catch((cause: unknown) => {
        logFailure("welcome", cause);
        return { said: false, askedAge: false, answering: false };
      });
      if (!welcomed.said) await steps.finish("welcome");
      // Their first message, as their first turn: now, or once the age the welcome asked is
      // answered (`passAgeStep`), so nothing they wrote is read or kept before that check (OB5).
      if (welcomed.answering && !welcomed.askedAge) {
        await answerFirstWords({
          door,
          event: message,
          subject,
          sender: input.sender,
          accept: acceptInboundMessage,
        });
      }
    },
  };
}

/**
 * The message the door admits a proved number by (SMS1): the event's own conversation, sender and
 * time, carrying the number the page proved by its code as the number the channel would have
 * vouched for, and the first name and language a tap's sender shows, as a message would, so the
 * chat keeps the name the channel shows (FI3). A tap carries no words, so none are read from it.
 */
function provedMessage(
  event: InboundMessage | ChoiceEvent,
  e164: string
): InboundMessage {
  if (event.type !== "choice.in") return { ...event, verifiedPhone: e164 };
  return {
    type: "message.in",
    conversation: event.conversation,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
    message: event.message,
    senderId: event.senderId,
    transport: event.transport,
    text: "",
    attachments: [],
    verifiedPhone: e164,
    marketLane: event.marketLane,
    senderName: event.senderName,
    languageCode: event.languageCode,
  };
}

/** The work behind this event did not get done, so a provider's retry has to be able to. */
function letTheRetryThrough(channel: string, eventId: string) {
  return async (cause: unknown): Promise<never> => {
    await releaseDoorEvent(db, channel, eventId).catch(() => undefined);
    throw cause;
  };
}

/**
 * Whether this message goes on to a turn, and if not, what answers it. A step that moves
 * someone is one atomic write, so of two deliveries or two replicas only one speaks.
 */
export async function passOnboarding(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage | ChoiceEvent;
  readonly sender: (conversationId: string) => TurnSender;
}): Promise<DoorGate> {
  const { door, event, sender } = input;
  const { conversation, eventId, senderId } = event;
  const channel = conversation.channel;
  const subject = subjectHash(channel, senderId);
  // An invite link opens as /start with its code, before anyone knows their number.
  if (event.type !== "choice.in") await holdInviteFrom(event.text, subject);
  // So is a circle invite's, whose card comes once they are through the door (9A, CR2).
  if (event.type !== "choice.in") await holdCircleCodeFrom(event.text, subject);
  // A start link from the sign-up page claims its visit for this chat (decision FI1).
  const visit =
    event.type === "choice.in"
      ? undefined
      : await claimStartFrom({ text: event.text, channel, subject });
  const [row, identity, plane] = await Promise.all([
    findOnboarding(db, channel, subject),
    findChannelIdentity(db, channel, senderId),
    currentPlane(),
  ]);
  // A link from the page that proved the number by its code by text (SMS1): this chat claimed it,
  // with this message or one before, and its proof still waits. Read only for someone not yet in.
  // Only a yes under the ask that named this proof's number takes it (SMS10).
  const proof =
    row?.stage === "admitted" && identity !== undefined
      ? undefined
      : await proofWaitingFor({ channel, subject, claimed: visit });
  const decide = (provedNumber: boolean) =>
    decideOnboarding({
      state: stateOf(row),
      signal: onboardingSignal(event),
      hasIdentity: identity !== undefined,
      now: Date.now(),
      merged: plane.door.mergedConsent,
      provedNumber,
      provedYes: proof !== undefined && provedConsentTagOf(event) === proof.tag,
    });
  let step = decide(proof !== undefined);
  /**
   * The proof this step's ask names: for someone not yet known only, as a proof admits nobody known,
   * and until it turns out another chat or replica took it.
   */
  let asked = identity === undefined ? proof : undefined;
  if (step.action === "pass" || startsAMinor(step, identity)) {
    return { outcome: "pass" };
  }
  if (step.action === "silent" && !step.move) return handled;

  // A message that goes on to a turn is deduped where it is stored. This goes no further.
  if (!(await claimDoorEvent(db, channel, eventId))) return handled;

  // The proved number, taken once: of two chats or two replicas only one gets it. Gone, they are
  // asked for their number as before, the share-number button proving it (SMS4).
  if (step.action === "admit" && step.numberFromProof === true) {
    const proved =
      proof === undefined
        ? undefined
        : await takeProofOf(proof.visit).catch(
            letTheRetryThrough(channel, eventId)
          );
    if (proved === undefined) {
      asked = undefined;
      step = decide(false);
      if (step.action === "pass" || (step.action === "silent" && !step.move)) {
        return handled;
      }
    } else {
      return admitWithEvidence({
        door,
        message: provedMessage(event, proved),
        row,
        subject,
        consentByTap: step.consentByTap,
        numberFromPage: true,
        // A first message that waited is answered here too, once they are in (SXS2-8, SXR3I-8).
        sender,
      }).catch(letTheRetryThrough(channel, eventId));
    }
  }

  if (step.action === "admit") {
    if (event.type === "choice.in") return handled;
    return admitWithEvidence({
      door,
      message: event,
      row,
      subject,
      consentWithNumber: step.consentWithNumber,
      sender,
    }).catch(letTheRetryThrough(channel, eventId));
  }

  const move = step.move;
  const moved =
    move === undefined ||
    (await moveAndRecord(
      {
        channel,
        handleHash: subject,
        from: row,
        to: await writeFor(move),
      },
      step.action === "stop" ? "stop_request" : "onboarding_tap"
    ).catch(letTheRetryThrough(channel, eventId)));
  if (!moved) return handled;
  if (step.action === "stop" && event.type !== "choice.in") {
    noteStopHeld(channel, event.occurredAt);
  }
  // A stranger's first message, the one that opened their way in: its own words wait to be
  // answered once they are in, and go where they stop, are refused or turned away (SXS2-8).
  if (
    row === undefined &&
    event.type !== "choice.in" &&
    (step.action === "ask_agree_and_share" || step.action === "ask_consent") &&
    onboardingSignal(event) === "other"
  ) {
    keepFirstWordsOf({ channel, subject, message: event });
  }
  if (
    move !== undefined &&
    (move.stage === "revoked" ||
      move.stage === "closed" ||
      move.stage === "declined")
  ) {
    forgetFirstWords(channel, subject);
  }

  const steps = stepSender({
    door,
    conversation,
    eventId,
    subject,
    promptedAt: row?.promptedAt?.getTime(),
    // The name they typed on the page, else the one their channel shows (FI3).
    senderName:
      visit?.callName ??
      (event.type === "choice.in" ? undefined : event.senderName),
    fromThePage: visit !== undefined,
    proof:
      asked === undefined
        ? undefined
        : { masked: asked.masked, tag: asked.tag },
    returning: identity && {
      userId: identity.userId,
      market: identity.market,
      zone: identity.timezone,
    },
    words: event.type === "choice.in" ? undefined : event.text,
  });
  const stopWork =
    step.action === "stop" && identity
      ? await stopTheirWork({
          conversation,
          eventId,
          userId: identity.userId,
          sender,
        })
      : undefined;

  /** Nobody heard this step, so it did not happen, and their next message is not a refusal. */
  const sendingOrUndoing = async (send: () => Promise<readonly Outcome[]>) => {
    let heard = false;
    try {
      heard = landed(await send());
    } finally {
      if (!heard && move) {
        await undoOnboardingMove(db, {
          channel,
          handleHash: subject,
          from: row,
        }).catch((cause: unknown) => {
          logFailure("onboarding undo", cause);
        });
      }
    }
  };

  switch (step.action) {
    case "silent":
      return handled;
    case "help":
      return {
        outcome: "handled",
        answer: async () => {
          await steps.say("help");
        },
      };
    case "ask_consent":
      return {
        outcome: "handled",
        answer: () => sendingOrUndoing(() => steps.discloseAndAsk("consent")),
      };
    case "remind_consent":
      return {
        outcome: "handled",
        answer: () =>
          sendingOrUndoing(async () => [
            await steps.askConsent("consentReminder"),
          ]),
      };
    case "ask_agree_and_share":
      return {
        outcome: "handled",
        answer: () =>
          sendingOrUndoing(() => steps.discloseAndAsk("agreeAndShare")),
      };
    case "remind_agree_and_share":
      return {
        outcome: "handled",
        answer: () =>
          sendingOrUndoing(async () => [
            await steps.askAgreeAndShare("agreeAndShareReminder"),
          ]),
      };
    case "ask_contact":
      return {
        outcome: "handled",
        answer: () =>
          sendingOrUndoing(async () => [await steps.askContact("contact")]),
      };
    case "remind_contact":
      return {
        outcome: "handled",
        answer: () =>
          sendingOrUndoing(async () => [
            await steps.askContact("contactReminder"),
          ]),
      };
    case "welcome_back":
      return {
        outcome: "handled",
        answer: async () => {
          await steps.finish("welcomeBack");
        },
      };
    // Asked twice and given nothing. Told once, like anyone declined. All that is missing is the
    // number, so the line says that: they could be anywhere, and a market may well serve them.
    case "refuse":
      return {
        outcome: "handled",
        answer: () =>
          declineOnce(
            door,
            { conversation },
            { kind: "needs_evidence", subject }
          ),
      };
    default:
      return {
        outcome: "handled",
        answer: async () => {
          // Told first: ending a session can take a moment, and they asked for this now.
          await steps.finish("stopped");
          await stopWork?.();
        },
      };
  }
}

async function writeFor(move: OnboardingMove) {
  const { plane } = await productionComposition.source.effective();
  return {
    stage: move.stage,
    prompts: move.prompts,
    prompted: move.prompts > 0,
    consent: move.consent,
    consentWording:
      move.consent === "give"
        ? wordingDigest(
            onboardingText(plane, "consent", { trust: trustPage() })
          )
        : undefined,
  };
}

/**
 * The stop, on a channel with no consent step. Nothing else is decided here: anyone else
 * goes on to the gate as usual, and someone who stopped stays stopped, with nothing they
 * send read or stored, until they say otherwise.
 */
export async function passWithdrawal(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage | ChoiceEvent;
  readonly sender: (conversationId: string) => TurnSender;
}): Promise<DoorGate> {
  const { door, event, sender } = input;
  const { conversation, eventId, senderId } = event;
  const channel = conversation.channel;
  const subject = subjectHash(channel, senderId);
  // A stop or a start is a person's say over their own thread, and nothing proves who sent
  // this one. Someone who stopped stays stopped, and anyone else goes on to the gate.
  if (
    !senderIsProven(await currentPlane(), {
      channel,
      transport: event.transport,
      verifiedPhone:
        event.type === "choice.in" ? undefined : event.verifiedPhone,
    })
  ) {
    const row = await findOnboarding(db, channel, subject);
    return row?.stage === "revoked" ? handled : { outcome: "pass" };
  }
  const row = await findOnboarding(db, channel, subject);
  const withdrawn = row?.stage === "revoked";
  // A tap is someone choosing what a button said, and that is not an instruction.
  const signal =
    event.type === "choice.in" ? "other" : withdrawalSignal(event, withdrawn);
  if (!withdrawn && signal !== "stop") return { outcome: "pass" };

  const identity = await findChannelIdentity(db, channel, senderId);
  const step = decideWithdrawal({
    withdrawn,
    signal,
    hasIdentity: identity !== undefined,
  });
  if (step.action === "silent") return handled;
  if (startsAMinor(step, identity)) return { outcome: "pass" };
  if (!(await claimDoorEvent(db, channel, eventId))) return handled;
  const steps = stepSender({
    door,
    conversation,
    eventId,
    subject,
    senderName: event.type === "choice.in" ? undefined : event.senderName,
    returning: identity && {
      userId: identity.userId,
      market: identity.market,
      zone: identity.timezone,
    },
    words: event.type === "choice.in" ? undefined : event.text,
  });
  // Whatever they do to their own standing, a reply here would reach someone else.
  const owner = await conversationOwner(
    db,
    channel,
    conversation.conversationId
  );
  const someoneElses = owner !== undefined && owner !== identity?.userId;
  if (step.action === "help") {
    if (someoneElses) return handled;
    return {
      outcome: "handled",
      answer: async () => {
        await steps.say("help");
      },
    };
  }
  if (
    step.move &&
    !(await moveAndRecord(
      {
        channel,
        handleHash: subject,
        from: row,
        // A channel with no consent step shows no line before a "start", so what is kept is that
        // none was shown, never the digest of a question they were not asked (PT15).
        to: { ...(await writeFor(step.move)), consentWording: null },
      },
      step.action === "welcome_back" ? "start_command" : "stop_request"
    ))
  ) {
    return handled;
  }
  if (someoneElses) return handled;
  if (step.action === "welcome_back") {
    // Nobody here knows them yet, so being back is only being allowed to ask. The gate decides.
    if (!identity) return { outcome: "pass" };
    return {
      outcome: "handled",
      answer: async () => {
        await steps.finish("welcomeBack");
      },
    };
  }
  const stopWork = identity
    ? await stopTheirWork({
        conversation,
        eventId,
        userId: identity.userId,
        sender,
      })
    : undefined;
  return {
    outcome: "handled",
    answer: async () => {
      // Told first: ending a session can take a moment, and they asked for this now.
      await steps.finish("stopped");
      await stopWork?.();
    },
  };
}

/**
 * The person shut the channel on us. There is nobody to tell, and no more to do for them.
 * Where a channel asks for consent first, someone who never gave it has nothing to take
 * back. Anywhere else, this is the only record that keeps a model from running for them.
 */
export async function acceptOptOut(input: {
  readonly door: Pick<ChannelDoor, "entry">;
  readonly event: OptOutEvent;
  readonly sender: (conversationId: string) => TurnSender;
}) {
  const { door, event, sender } = input;
  if (event.senderId === undefined) return undefined;
  const channel = event.conversation.channel;
  // A provider's keyword on a thread it can tell nothing about speaks for that thread, and
  // the provider holds that block itself. It says nothing about a person, whose session and
  // consent are theirs, and anyone can type their number into an SMS.
  if (
    event.transport === undefined ||
    !senderIsProven(await currentPlane(), {
      channel,
      transport: event.transport,
      verifiedPhone: event.verifiedPhone,
    })
  ) {
    return undefined;
  }
  // A provider delivers more than once, and someone can have come back since the first.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return undefined;
  const subject = subjectHash(channel, event.senderId);
  const row = await findOnboarding(db, channel, subject);
  if (row?.stage === "revoked") return undefined;
  if (!row && door.entry.consentFirst) return undefined;
  await moveAndRecord(
    {
      channel,
      handleHash: subject,
      from: row,
      to: { stage: "revoked", prompts: 0, prompted: false, consent: "revoke" },
    },
    "provider_keyword"
  );
  noteStopHeld(channel, event.occurredAt);
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return undefined;
  return stopTheirWork({
    conversation: event.conversation,
    eventId: event.eventId,
    userId: identity.userId,
    sender,
  });
}

/**
 * They said in their own words that they want no more of this, and a model heard it, in a way
 * the door's short list did not. It holds from here, as a stop at the door does: nothing more
 * they send is read or stored, and whatever is being written for them is kept back.
 */
export async function stopFromTurn(input: {
  readonly channel: ChannelId;
  readonly subject: string;
  readonly providerConversationId: string;
  readonly turnKey: string;
  readonly userId: string;
}) {
  const { channel, subject } = input;
  const row = await findOnboarding(db, channel, subject);
  if (row?.stage === "revoked") return;
  await moveAndRecord(
    {
      channel,
      handleHash: subject,
      from: row,
      to: { stage: "revoked", prompts: 0, prompted: false, consent: "revoke" },
    },
    "said_to_model"
  );
  const conversationId = await markStoppedInTranscript(db, {
    channel,
    providerConversationId: input.providerConversationId,
    providerEventId: `${channel}:stopped:${input.turnKey}`,
    userId: input.userId,
  });
  // What they set up stays stopped too, as after a stop at the door, so starting again does not
  // bring it back (A2B5).
  await pauseSchedulesOf(db, [input.userId]);
  await endWorkOf({ conversationId, reason: "stopped" });
  // This is inside the session that has to end, so its turn ending is what ends it.
  await recordTurnProgress(db, input.turnKey, {
    tags: { stop_requested: "1" },
  });
}
