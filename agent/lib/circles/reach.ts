/**
 * How circles reach people (wave 9, 9A; decisions CR1 and CR12): the copy, each person's own chat,
 * the language they read, and the two ways a line goes. An answer to something they just did goes
 * at once in the chat they did it in (`sayIn`); a line to someone else in a circle goes through
 * their own `reachPerson`, so their quiet hours, their stop and a crisis pause all hold it, and a
 * line about one person in another's chat is noted so forgetting the first reaches that copy too.
 */
import { productionComposition } from "@compose/production";
import { people as peopleSettings } from "@config/settings";
import { channelIdSchema } from "@core/control-plane/types";
import type {
  ChoiceOption,
  ButtonRows,
  ConversationRef,
} from "@core/ports/channel";
import { fillCircle, parentCopyIn } from "@core/circles/copy";
import { peopleNoticeOf } from "@core/circles/keys";
import { isRelayKey } from "@core/circles/relay";
import type { RelayThing } from "@core/circles/relay";
import type { CareLanguage, CircleCopy } from "@core/circles/copy";
import { languageKeyOf } from "@core/turn/language";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { directChatsOf } from "@db/services/channel-links";
import {
  careSettingsOf,
  claimDueCircleLines,
  dropCircleLine,
  heldRelayDueBefore,
  holdCircleLine,
  noteCircleLine,
  recentInbound,
} from "@db/services/circles";
import { turnAnswerKey } from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { sendOwed } from "../messaging/delivery";
import { noteOwnWords } from "../messaging/one-reply";
import { reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";

type Plane = Awaited<
  ReturnType<typeof productionComposition.source.effective>
>["plane"];

/** The copy as the config has it, and a fill that also names the product. */
export async function circleWords(): Promise<{
  readonly copy: CircleCopy;
  readonly plane: Plane;
  readonly fill: (
    text: string,
    values?: Readonly<Record<string, string>>
  ) => string;
}> {
  const { plane } = await productionComposition.source.effective();
  return {
    copy: plane.copy.circles,
    plane,
    fill: (text, values = {}) => fillName(plane, fillCircle(text, values)),
  };
}

/** One of their chats, as a send needs it. */
export async function chatOf(conversationId: string) {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  return {
    conversationId,
    conversation,
    market: row.market,
    subjectHash: subjectHash(channel.data, row.externalId),
    userId: row.userId,
    timezone: row.timezone ?? undefined,
    row,
  };
}

export type Chat = NonNullable<Awaited<ReturnType<typeof chatOf>>>;

/** Their own direct chat, the one they wrote in last, wherever they linked several. */
export async function homeChatOf(userId: string) {
  const chats = await directChatsOf(db, userId, { lastInbound: true });
  const newest = chats.toSorted(
    (left, right) =>
      (right.lastInboundAt?.getTime() ?? 0) -
      (left.lastInboundAt?.getTime() ?? 0)
  )[0];
  return newest ? chatOf(newest.id) : undefined;
}

/**
 * The language their lines go out in: what they chose for simple mode, else the language of what
 * they last wrote, else what their app says, else English.
 */
export async function languageOf(
  userId: string,
  conversationId?: string,
  appLanguage?: string
): Promise<CareLanguage> {
  const settings = await careSettingsOf(db, userId).catch(() => undefined);
  if (settings?.simpleMode === true) return settings.language;
  if (conversationId !== undefined) {
    const recent = await recentInbound(db, conversationId, 3).catch(() => []);
    const said = recent
      .map((row) => ownWordsOfBody(row.body))
      .filter((words) => words.trim() !== "")
      .join("\n");
    const key = said === "" ? undefined : languageKeyOf(said);
    if (key === "Devanagari") return "hi";
    if (key === "hinglish") return "hinglish";
    if (said !== "") return "en";
  }
  return appLanguage?.toLowerCase().startsWith("hi") === true ? "hi" : "en";
}

/** The copy a person reads, in their language where it is written. */
export function inTheirLanguage(copy: CircleCopy, language: CareLanguage) {
  return parentCopyIn(copy, language);
}

/** At once, in the chat that just did something: an answer, not a message of ours. */
export async function sayIn(
  chat: Pick<
    Chat,
    "conversationId" | "conversation" | "market" | "subjectHash"
  >,
  key: string,
  text: string,
  extra: {
    readonly buttons?: ButtonRows | undefined;
    readonly options?: readonly ChoiceOption[] | undefined;
    /**
     * The turn this line answers, so the turn counts as answered (XJ8): its key names the turn
     * (`turnAnswerKey`), as the settlement reads it, and the line is noted as the turn's own
     * message (MG4), so a model's words beside it are read against it (PX15).
     */
    readonly turnKey?: string | undefined;
    /** Without a sound, as the line it follows went (a relay's caution, PXS3). */
    readonly quiet?: boolean | undefined;
  } = {}
) {
  const { turnKey } = extra;
  const sent = await sendOwed({
    quiet: extra.quiet,
    conversationId: chat.conversationId,
    conversation: chat.conversation,
    market: chat.market,
    subjectHash: chat.subjectHash,
    key: turnKey === undefined ? key : turnAnswerKey(turnKey, key),
    turnKey,
    body: text,
    bubbles: [text],
    buttons: extra.buttons,
    options: extra.options,
  });
  if (turnKey !== undefined && sent !== "refused") {
    await noteOwnWords(turnKey, key.split(":")[0] ?? key, text);
  }
  return sent;
}

/**
 * What reaching someone came to. `failed` and `dropped` are a person's line only (A11): one that
 * threw or that their gate dropped, so the sender is never told "Sent" or "later" for it.
 */
export type MemberReached =
  | "sent"
  | "held"
  | "none"
  | "failed"
  | "dropped"
  /** A person's line whose send may have reached them, though nothing says it did (LAH1). */
  | "unclear";

/**
 * A line to someone in a circle, in their own chat, through their own gate: their stop, a crisis
 * pause and their channel's rules always hold it. What can wait (an ask, a line taken back, a time
 * answered) also waits out their quiet hours, the day's cap and their talking just now, kept on a
 * row and tried again then by the sweep (`retryHeldLines`); what cannot (an "about" line, a spend
 * asked or answered, a scam alert) is `urgent` and goes at once. `about` is whose line it is, when
 * it is about someone other than them, so that person's forgetting finds this copy.
 *
 * A person's own line (`kind: "person"`, people messaging PX5) goes by its own rules in the gate,
 * quietly where they muted the sender (`quiet`); a request or a card waits out quiet hours
 * (`holdQuiet`). What it carries goes once it is cleared (`beforeText`), and a held one keeps its
 * things (ids only) for the retry. One that throws, or that has no answer, is `failed`, never held
 * on no row, and one the gate dropped is `dropped` (A11); one whose send left and may have reached
 * them is `unclear` (LAH1). `holdUntil` keeps it on a row until then
 * whatever the gate says: a muted sender's line on an app that can't be silent (plan 3.3).
 */
export async function reachMember(input: {
  readonly userId: string;
  readonly key: string;
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
  readonly urgent?: boolean | undefined;
  readonly about?: string | undefined;
  readonly now: number;
  readonly kind?: "report" | "person" | undefined;
  readonly quiet?: boolean | undefined;
  readonly holdQuiet?: boolean | undefined;
  /** For a person's line: when the receiver said yes, so only a later stop outranks it (D11). */
  readonly requestedAt?: number | undefined;
  readonly things?: readonly RelayThing[] | undefined;
  readonly beforeText?: (() => Promise<void>) | undefined;
  /** For a person's line tried again: its first try, so an open turn holds it at most so long. */
  readonly firstTriedAt?: number | undefined;
  readonly holdUntil?: number | undefined;
  /** A person's line with no text to send, only what it carries (DPT3, `ReachRequest.wordless`). */
  readonly wordless?: (() => boolean) | undefined;
}): Promise<MemberReached> {
  // People messaging's own cards and notices go by the person kind too (PXI18, plan 3.3), keeping
  // their buttons: only a person's relayed line never carries any (A13).
  const notice = peopleNoticeOf(input.key);
  const person = input.kind === "person" || notice !== undefined;
  const relayed = isRelayKey(input.key);
  const holdQuiet = input.holdQuiet ?? notice?.holdQuiet;
  const chat = await homeChatOf(input.userId).catch(() => undefined);
  if (!chat) return "none";
  const hold = async (dueAt: number) => {
    await holdCircleLine(db, {
      key: input.key,
      userId: input.userId,
      aboutUserId: input.about,
      text: input.text,
      // A person's line never carries buttons (A13).
      buttons: relayed
        ? []
        : (input.buttons ?? []).map((row) =>
            row.map((button) => ({ label: button.label, value: button.value }))
          ),
      dueAt,
      things: input.things ?? [],
      quiet: input.quiet === true,
    });
    return "held" as const;
  };
  try {
    if (
      person &&
      input.holdUntil !== undefined &&
      input.holdUntil > input.now
    ) {
      return await hold(input.holdUntil);
    }
    // A person's lines arrive in the order they sent them (PXY5): one sent while an earlier one of
    // theirs to the same person is held waits behind it, tried again at most a busy hold later.
    if (relayed && input.about !== undefined) {
      const ahead = await heldRelayDueBefore(db, {
        userId: input.userId,
        aboutUserId: input.about,
        before: new Date(input.firstTriedAt ?? input.now),
        exceptKey: input.key,
      });
      if (ahead !== undefined) {
        return await hold(
          Math.min(
            Math.max(ahead, input.now),
            input.now + peopleSettings.busyHoldMs
          )
        );
      }
    }
    const reached = await reachPerson({
      kind: person ? "person" : "report",
      conversationId: chat.conversationId,
      key: input.key,
      text: input.text,
      askedForThisTime: !person && input.urgent === true,
      urgent: person ? undefined : input.urgent,
      buttons: relayed ? undefined : input.buttons,
      whole: true,
      requestedAt: person ? input.requestedAt : undefined,
      quiet: person ? input.quiet : undefined,
      holdQuiet: person ? holdQuiet : undefined,
      firstTriedAt: person ? (input.firstTriedAt ?? input.now) : undefined,
      beforeText: person ? input.beforeText : undefined,
      wordless: relayed ? input.wordless : undefined,
    });
    if (!("outcome" in reached)) {
      if (reached.action !== "hold") return person ? "dropped" : "none";
      return await hold(reached.until);
    }
    if (
      (!person || reached.outcome !== "refused") &&
      input.about !== undefined &&
      input.about !== input.userId
    ) {
      await noteCircleLine(db, {
        subjectUserId: input.about,
        conversationId: chat.conversationId,
        messageKey: `proactive:${input.key}`,
        now: input.now,
      }).catch((cause: unknown) => {
        logFailure("circle line", cause);
      });
    }
    if (reached.outcome === "sent") return "sent";
    if (reached.outcome === "unclear") return "unclear";
    // A send the delivery sweep will make later is later in truth; a refused one never goes.
    if (person && reached.outcome === "refused") return "failed";
    // A person's line handed to the delivery (riding an open turn, a channel's wait) is on its way
    // but not known to have gone: it is held on its row, looked at again a minute on, when its
    // place reads as taken and it counts as sent (PX22). Never on the sweep's claim alone, whose hour
    // would then be its time, and every later line of theirs to this person would wait behind it
    // (PXY5): on 2026-12-04 a line that rode a turn held five behind it for an hour.
    if (person) return await hold(input.now + peopleSettings.busyHoldMs);
    return "held";
  } catch (cause) {
    logFailure("circle reach", cause);
    return person ? "failed" : "held";
  }
}

/** A held line read back, as the sweep claimed it. */
export type HeldLine = Awaited<ReturnType<typeof claimDueCircleLines>>[number];

/**
 * What a person's held line goes with once it is checked again (R10): undefined drops it, the
 * check having told the sender itself where it should (PX22). The relay's own check reads the link,
 * the live scope, any block and both markets' switches afresh (`agent/lib/circles/relay.ts`).
 */
export type PersonRecheck = (line: HeldLine) => Promise<
  | {
      readonly requestedAt?: number | undefined;
      readonly quiet: boolean;
      readonly beforeText?: (() => Promise<void>) | undefined;
      readonly onSent?: (() => Promise<void>) | undefined;
      readonly holdUntil?: number | undefined;
      readonly wordless?: (() => boolean) | undefined;
      /**
       * It could not go after all (its gate dropped it, the send failed, no chat): the sender was
       * told it would reach them, so they are told it did not (PX22). A yes gone by the recheck
       * is told by `person` itself, which then answers undefined.
       */
      readonly onLost?: (() => Promise<void>) | undefined;
      /**
       * Its send may have reached them, though nothing says it did (LAH1): the sender is told
       * so, and nothing sends it again.
       */
      readonly onUnclear?: (() => Promise<void>) | undefined;
    }
  | undefined
>;

/**
 * Lines a person's gate held, tried again at the time it gave, each under its own key. A person's
 * own line (`px:`) is checked again first by `person`, and with no check to run it is dropped: a
 * held line never goes on a consent nobody read again.
 */
export async function retryHeldLines(
  now: number,
  person?: PersonRecheck,
  /** A people card or notice, read again as it goes (PXY7): false drops it. */
  notice?: (line: HeldLine) => Promise<boolean>
) {
  // Oldest first, so one person's held lines go in the order they were sent (PXY5): the claim
  // hands its rows back in no order of its own.
  const due = (await claimDueCircleLines(db, now)).toSorted(
    (left, right) => left.createdAt.getTime() - right.createdAt.getTime()
  );
  let sent = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A few a minute at most, each its own send. */
  for (const line of due) {
    if (isRelayKey(line.key)) {
      const still = await person?.(line).catch((cause: unknown) => {
        logFailure("people relay", cause);
        return undefined;
      });
      if (!still) {
        await dropCircleLine(db, line.key);
        continue;
      }
      const outcome = await reachMember({
        userId: line.userId,
        key: line.key,
        text: line.text,
        about: line.aboutUserId ?? undefined,
        now,
        kind: "person",
        quiet: still.quiet,
        requestedAt: still.requestedAt,
        things: line.things,
        beforeText: still.beforeText,
        firstTriedAt: line.createdAt.getTime(),
        holdUntil: still.holdUntil,
        wordless: still.wordless,
      });
      if (outcome === "sent") {
        sent += 1;
        await still.onSent?.().catch((cause: unknown) => {
          logFailure("people relay", cause);
        });
      } else if (outcome === "unclear") {
        await still.onUnclear?.().catch((cause: unknown) => {
          logFailure("people relay", cause);
        });
      } else if (outcome !== "held") {
        await still.onLost?.().catch((cause: unknown) => {
          logFailure("people relay", cause);
        });
      }
      if (outcome !== "held") await dropCircleLine(db, line.key);
      continue;
    }
    if (peopleNoticeOf(line.key) !== undefined) {
      const owed = await (notice?.(line) ?? Promise.resolve(false)).catch(
        (cause: unknown) => {
          logFailure("people request", cause);
          return false;
        }
      );
      if (!owed) {
        await dropCircleLine(db, line.key);
        continue;
      }
    }
    const outcome = await reachMember({
      userId: line.userId,
      key: line.key,
      text: line.text,
      buttons: line.buttons.map((row) =>
        row.map((button) => ({
          kind: "callback" as const,
          label: button.label,
          value: button.value,
        }))
      ),
      about: line.aboutUserId ?? undefined,
      now,
      firstTriedAt: line.createdAt.getTime(),
    });
    if (outcome === "sent") sent += 1;
    if (outcome !== "held") await dropCircleLine(db, line.key);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return sent;
}
