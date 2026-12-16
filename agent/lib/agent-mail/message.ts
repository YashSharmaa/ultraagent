/**
 * Writing to your agent by email (decisions EMC1 to EMC8, EMC13 to EMC15): a mail the person wrote
 * themselves, from one of their own listed addresses that they said yes to writing from (EMC14),
 * proved from its raw message to be theirs, written to their agent just now (EMC13, `inbound.ts`),
 * becomes their message in their own direct chat, a turn like any message there. It goes in through
 * the same way in as a chat message (`acceptInboundMessage`): their standing, a pause, their age,
 * the card and code guards, the burst and every gate of the turn hold as they do for words typed in
 * chat. What it does not take is any way an answer is given in chat: a stop, a tap, a typed yes to
 * an approval, a worker's question (`acceptChannelEvent`'s steps), nor any fixed-word step of the
 * door (a pairing question's yes or code, the age question, the intro's question, a reply to a
 * relayed line, a circle's code, a command: `byMail`), nor a code a link's page showed (its line
 * goes by `mailMessageId`, which the burst reads, EMC15), so an approval is still answered only in
 * their own chat or by a one-time link sent there (EMC3, EMC9).
 *
 * What a forward passes on is never theirs: it is filed as before (AM6, AM11), and the turn hears
 * only the filed line, screened, as something forwarded, which taints the turn as any forward does
 * (EMC2). The answer goes in their chat as one reply, and by email from their own agent address back
 * to that one proven address, threaded under their mail, never to anyone else on it (EMC4, EMC5;
 * `answer.ts`).
 */
import { productionComposition } from "@compose/production";
import { openDoor } from "@compose/door";
import { agentMailMessages } from "@config/settings";
import { mailMessageId } from "@core/agent-mail/own-message";
import { normalizeAddress } from "@core/agent-mail/address";
import type { ChannelId } from "@core/control-plane/types";
import { channelIdSchema } from "@core/control-plane/types";
import type { InboundMail } from "@core/ports/agent-mail";
import type { ChannelTransport, InboundMessage } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { keepMailMessage } from "@db/services/agent-mail";
import type { directChatOf } from "@db/services/agent-mail";
import { findOnboarding } from "@db/services/onboarding";
import type { TurnSender } from "../messaging/inbound";
import { acceptInboundMessage } from "../messaging/inbound";
import { textFirstConsentStands } from "../messaging/text-first";
import { reachPerson } from "../messaging/proactive";
import { readThroughScreen } from "../messaging/screen";
import { subjectHash } from "../messaging/subject";
import { auditLater, logFailure } from "../messaging/trace";
import { personStack } from "../person-stack";

const hourMs = 60 * 60 * 1000;
const screenLimitMs = 20_000;

/** How the mail route starts a turn on a chat channel, and keeps the work going past its answer. */
export interface MailTurns {
  readonly senderFor: (
    channel: ChannelId
  ) => ((conversationId: string) => TurnSender) | undefined;
  readonly waitUntil: (work: Promise<unknown>) => void;
}

/** Their own direct chat, as `directChatOf` reads it. */
type DirectChat = NonNullable<Awaited<ReturnType<typeof directChatOf>>>;

/**
 * The way a channel itself proves its sender, for the message's own record: the mail's proof is
 * our receiving server's, and the chat is the one their channel proved when they joined.
 */
const transports: Readonly<Partial<Record<ChannelId, ChannelTransport>>> = {
  telegram: "telegram",
  imessage: "imessage",
  whatsapp: "whatsapp",
  simulator: "simulator",
};

/** Only someone through the way in, and not stopped, has a mail taken as a message. */
async function throughTheDoor(
  channel: ChannelId,
  externalId: string,
  consentFirst: boolean
) {
  const subject = subjectHash(channel, externalId);
  const row = await findOnboarding(db, channel, subject);
  if (row?.stage === "revoked") return false;
  if (consentFirst) return row?.stage === "admitted";
  // A chat that asks for a typed yes, and has not had it: a mail is never that yes (EMC9).
  return textFirstConsentStands({ channel, subject, consentFirst });
}

/**
 * The filed line, screened as someone else's words: nothing of it reaches a turn otherwise. Inside
 * its own time, a read the guard did not answer is read once more (TKC13). `held` where the screen
 * held it, and `unread` where it still could not be read: its words reach no turn either way.
 */
async function screenedFiled(
  filed: string,
  person: { readonly market: string; readonly subject: string }
): Promise<{ readonly words: string } | "held" | "unread"> {
  const asThem = personStack(person);
  const { read } = await readThroughScreen(
    asThem.stack.contentScreen,
    { text: filed, source: "email" },
    asThem.ctl(AbortSignal.timeout(screenLimitMs)),
    Date.now,
    undefined,
    true,
    false,
    undefined,
    true,
    true
  );
  if (read.status === "injected") return "held";
  return read.status === "unscreened" ? "unread" : { words: filed };
}

type Taken = "message" | "duplicate" | "not_ready";

/**
 * Their mail, as a message in their own chat (EMC1). Kept first, once a mail, so a redelivery is one
 * message and the rate limit counts it; then their words, and the filed line of anything it passed
 * on as a forward of its own, go in the way a chat message does, behind the webhook's answer.
 */
export async function takeAsMessage(input: {
  readonly userId: string;
  readonly subject: string;
  readonly chat: DirectChat;
  readonly mail: InboundMail;
  readonly mailId: string;
  readonly words: string;
  /** What the proved mail is known by, keyed, so the same mail sent again is no new one (EMC17). */
  readonly known?: string | undefined;
  /** What the mail passed on, filed, as its line: someone else's words. */
  readonly filed?: string | undefined;
  readonly turns: MailTurns;
}): Promise<Taken> {
  const { chat, mail, turns } = input;
  const parsed = channelIdSchema.safeParse(chat.channel);
  const channel = parsed.success ? parsed.data : undefined;
  const transport = channel === undefined ? undefined : transports[channel];
  const sender = channel === undefined ? undefined : turns.senderFor(channel);
  const door =
    channel === undefined
      ? undefined
      : await openDoor(productionComposition, channel);
  const note = (reasonCode: "taken" | "not_ready") => {
    auditLater({
      type: reasonCode === "taken" ? "agent_mail.message" : "agent_mail.held",
      actor: { kind: "system" },
      subject: input.subject,
      market: chat.market,
      reasonCode,
    });
  };
  if (
    channel === undefined ||
    transport === undefined ||
    !sender ||
    !door ||
    !(await throughTheDoor(channel, chat.externalId, door.entry.consentFirst))
  ) {
    note("not_ready");
    return "not_ready";
  }
  const id = mailMessageId(input.mailId);
  const kept = await keepMailMessage(db, {
    userId: input.userId,
    sourceId: input.mailId,
    conversationId: chat.conversationId,
    providerEventId: `${channel}:${id}`,
    replyTo: normalizeAddress(mail.from),
    messageId: mail.messageId,
    references: mail.references,
    messageKey: input.known,
    subject: mail.subject.slice(0, 300),
    // A day at least, since the day's count reads these rows (EMC7); an answer goes only while the
    // mail is under `answerWithinHours` old, whatever that is set to (`claimMailAnswer`).
    expiresAt: new Date(
      Date.now() + Math.max(agentMailMessages.answerWithinHours, 24) * hourMs
    ),
  });
  if (!kept) return "duplicate";
  note("taken");
  const conversation = {
    channel,
    conversationId: chat.providerConversationId,
    deliveryHint: chat.deliveryHint ?? undefined,
  };
  const occurredAt = Number.isNaN(Date.parse(mail.receivedAt))
    ? new Date().toISOString()
    : mail.receivedAt;
  const asMessage = (
    eventId: string,
    text: string,
    forwarded: boolean,
    shared?: InboundMessage["shared"]
  ): InboundMessage => {
    const message = {
      type: "message.in",
      eventId,
      occurredAt,
      conversation,
      message: { conversation, messageId: eventId },
      senderId: chat.externalId,
      transport,
      text,
      attachments: [],
      // Someone else's words, passed on: data, never a request from them (EMC2).
      forwarded,
    } satisfies InboundMessage;
    return shared === undefined ? message : { ...message, shared };
  };
  const filed =
    input.filed === undefined
      ? undefined
      : await screenedFiled(input.filed, {
          market: chat.market,
          subject: input.subject,
        }).catch((cause: unknown) => {
          logFailure("agent mail message screen", cause);
          return "unread" as const;
        });
  // What they forwarded that could not be read is never dropped in silence (TKC13): the turn hears,
  // as something forwarded, that it came and cannot be read here, and none of its words. One the
  // screen held is said the same way, as held back, with none of its words either (SBD6).
  const filedMessage =
    filed === undefined
      ? []
      : filed === "held"
        ? [asMessage(`${id}:filed`, "", true, { kind: "held" })]
        : filed === "unread"
          ? [asMessage(`${id}:filed`, "", true, { kind: "unreadable" })]
          : [asMessage(`${id}:filed`, filed.words, true)];
  const messages = [asMessage(id, input.words, false), ...filedMessage];
  /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they were written, theirs first. */
  for (const message of messages) {
    const work = await acceptInboundMessage({
      door,
      message,
      sender,
      receivedAt: Date.now(),
      // Words for a turn only: it answers nothing open in their chat and runs no command (EMC9).
      byMail: true,
    });
    if (work) {
      turns.waitUntil(
        work().catch((cause: unknown) => {
          logFailure("agent mail message", cause);
        })
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "message";
}

/**
 * A mail of theirs held (EMC7): its own words past the cap, or past the rate limit. Nothing of it
 * is read or kept; they hear once a day, in their own chat, as a report, what they can do.
 */
export async function tellHeld(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly subject: string;
  readonly reason: "too_long" | "rate_limited";
}) {
  auditLater({
    type: "agent_mail.held",
    actor: { kind: "system" },
    subject: input.subject,
    market: input.market,
    reasonCode: input.reason,
  });
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.agentMail;
  const day = new Date().toISOString().slice(0, 10);
  await reachPerson({
    kind: "report",
    conversationId: input.conversationId,
    key: `agent-mail:held:${input.reason}:${day}`,
    text: fillName(
      plane,
      input.reason === "too_long" ? copy.messageTooLong : copy.messageLimited
    ),
    askedForThisTime: false,
  });
}
