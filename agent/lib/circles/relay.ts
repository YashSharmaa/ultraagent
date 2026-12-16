/**
 * The one way a person's words and things reach another person (people messaging, PX3 to PX7, PX10
 * to PX12; plan 3.1 to 3.4; review A3, A5, A11, A13, A18, A20). `people-say`, `people-send` and a
 * reply routed back all come through `relayToPerson`, and it checks everything again as it goes:
 * both markets' switches (and the cross-market one for a pair whose markets differ), the live
 * `messages` scope one way (or, for a list, both people `in` it), no block either way and no
 * Not-now cool-off, the guards (a card, a one-time code in every market, a key), and the hard caps
 * counted in one step with the row that records it. Then the receiver's own gate decides when, by
 * the `person` kind, through `reachMember`. A held line is checked again before it goes
 * (`relayStillAllowed`, R10).
 *
 * The sender hears an outcome code and nothing of the receiver's: no market, channel, quiet hours,
 * hold reason, mute or block (plan 3.4). Every drop and failure is `could_not_reach`, every hold
 * `held`. Never "sent" or "later" for a line that is lost (A11), and never "couldn't" for one that
 * may have reached them (`may_have_reached`, LAH1).
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { people as settings } from "@config/settings";
import {
  cautionPromptGroup,
  cautionKeyOf,
  cautionQuestions,
  looksLikeAnother,
  readCaution,
} from "@core/circles/caution";
import type { CautionReading } from "@core/circles/caution";
import { messagesScope } from "@core/circles/model";
import { safeName, shownAtName } from "@core/circles/names";
import { peopleCopyIn } from "@core/circles/people-copy";
import type { PeopleCopy } from "@core/circles/people-copy";
import {
  lostKeyOf,
  relayGuardOf,
  relayKindOf,
  relayLine,
  relayWords,
  thingKeyOf,
} from "@core/circles/relay";
import type { RelayGuard, RelayOutcome, RelayThing } from "@core/circles/relay";
import { parseOriginalName } from "@core/media/originals";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { asUntrustedData } from "@core/safety/untrusted";
import { greetingName } from "@core/turn/greeting";
import { db } from "@db";
import { linksOf, liveScope } from "@db/services/circles";
import { conversationUserId, madeFileOfUser } from "@db/services/files";
import {
  finishOutboundMessage,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { listById, listMembersIn, muteOf } from "@db/services/people";
import { callNameOf } from "@db/services/portal";
import {
  addRelayCopies,
  dropRelay,
  markReceivedCopy,
  markRelaySent,
  relayByKey,
  relayLineOut,
  relayTriedUnclear,
  reserveRelay,
  setRelayCaution,
  setRelayScreen,
} from "@db/services/relays";
import type { RelayRow } from "@db/services/relays";
import {
  fileLabel,
  keepMadeFile,
  landed,
  sendMadeFile,
} from "../documents/files";
import { findOriginal, readOriginal } from "../media/originals";
import { readThroughScreen } from "../messaging/screen";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { ensureAtName, peopleCopy, peopleOn, reachable } from "./people";
import { chatOf, homeChatOf, languageOf, reachMember, sayIn } from "./reach";
import type { Chat, HeldLine, PersonRecheck } from "./reach";

// Keys ----------------------------------------------------------------------------------------

function hashOf(...parts: readonly string[]) {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

/**
 * One send's own part of its keys, from the turn and the tool call that made it, so a retried call
 * sends once and two calls in one turn are two sends.
 */
export function relaySendKey(turnKey: string, callId: string) {
  return hashOf("px", turnKey, callId).slice(0, 20);
}

/**
 * A relay's key for one receiver: `px:<hash>` to a person, `px:<send>:<member>` to each member of a
 * list. Neither says who the receiver is.
 */
export function relayKeyOf(
  send: string,
  receiverUserId: string,
  list: boolean
) {
  return list
    ? `px:${send}:${hashOf(send, receiverUserId).slice(0, 10)}`
    : `px:${hashOf(send, receiverUserId).slice(0, 24)}`;
}

// Who is who ------------------------------------------------------------------------------------

/** What `readerUserId` calls `otherUserId`: their link's label, else the other's own first name. */
export async function labelOf(readerUserId: string, otherUserId: string) {
  const link = (await linksOf(db, readerUserId)).find(
    (each) => each.otherUserId === otherUserId
  );
  if (link) return link.called;
  const chat = await homeChatOf(otherUserId).catch(() => undefined);
  if (!chat) return "Someone";
  const called = await callNameOf(
    db,
    chat.conversation.channel,
    chat.row.externalId
  ).catch(() => undefined);
  // Read by the handle's rules, and never the product's name (PXY1).
  const { reserved } = await peopleCopy();
  return safeName(greetingName(called), reserved) ?? "Someone";
}

/**
 * What the receiver reads as the sender's name on a line (A17, PXS5): their own label for the
 * sender, and where that label looks like the label they use for another connection, the sender's
 * handle beside it, so a look-alike call name can never pass as someone they already know. A sender
 * with no handle yet gets the best guess `ensureAtName` makes the first time one is needed.
 */
async function shownLabelOf(input: {
  readonly receiverUserId: string;
  readonly senderUserId: string;
  readonly channel: string;
}) {
  const label = await labelOf(input.receiverUserId, input.senderUserId);
  const others = (await linksOf(db, input.receiverUserId))
    .filter((link) => link.otherUserId !== input.senderUserId)
    .map((link) => link.called);
  if (!looksLikeAnother(label, others)) return label;
  const handle = await ensureAtName(input.senderUserId).catch(
    (cause: unknown) => {
      logFailure("people relay", cause);
      return undefined;
    }
  );
  // Fail closed: a look-alike with no handle to show is named as someone, never as the other.
  if (!handle) return `${label} (?)`;
  return `${label} (${shownAtName(handle.name, input.channel)})`;
}

/** A channel that can send a line without a sound (`disable_notification`): Telegram's alone today. */
function canBeSilent(channel: string) {
  return channel === "telegram";
}

function ctlFor(chat: Pick<Chat, "market" | "subjectHash">): Ctl {
  return {
    market: chat.market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: chat.subjectHash,
  };
}

// Consent, checked every time -------------------------------------------------------------------

/**
 * Whether a line of `senderUserId`'s may reach `receiverUserId` now, and on what: both markets'
 * switches, the live `messages` scope (or both `in` a list), no block and no cool-off. Any read
 * that fails is a no.
 */
async function consentOf(input: {
  readonly senderUserId: string;
  readonly senderMarket: string;
  readonly receiverUserId: string;
  readonly receiverChat: Chat;
  readonly listId?: string | undefined;
  readonly now: number;
}): Promise<
  | { readonly ok: true; readonly requestedAt: number | undefined }
  | {
      readonly ok: false;
      readonly why: "market" | "scope" | "blocked";
    }
> {
  try {
    if (!peopleOn(input.senderMarket, input.receiverChat.market)) {
      return { ok: false, why: "market" };
    }
    let requestedAt: number | undefined;
    if (input.listId === undefined) {
      const scope = await liveScope(db, {
        scope: messagesScope,
        subjectUserId: input.senderUserId,
        viewerUserId: input.receiverUserId,
      });
      if (!scope) return { ok: false, why: "scope" };
      requestedAt = scope.viewerYesAt?.getTime();
    } else {
      const list = await listById(db, input.listId);
      if (!list) return { ok: false, why: "scope" };
      const members = await listMembersIn(db, input.listId);
      const isIn = (userId: string) =>
        list.ownerUserId === userId ||
        members.some((member) => member.memberUserId === userId);
      if (!isIn(input.senderUserId) || !isIn(input.receiverUserId)) {
        return { ok: false, why: "scope" };
      }
    }
    if (
      !(await reachable({
        fromUserId: input.senderUserId,
        toUserId: input.receiverUserId,
        now: input.now,
      }))
    ) {
      return { ok: false, why: "blocked" };
    }
    return { ok: true, requestedAt };
  } catch (cause) {
    logFailure("people relay", cause);
    return { ok: false, why: "scope" };
  }
}

// Things ----------------------------------------------------------------------------------------

/** What happened to a relay's things, for the sender's one line. */
interface ThingsSent {
  sent: number;
  gifFailed: boolean;
}

/** A made file's kind for the receiver's copy. */
function copyKindOf(thing: RelayThing) {
  return thing.kind === "gif" || thing.kind === "picture"
    ? ("image" as const)
    : ("document" as const);
}

/**
 * The bytes of one of the sender's own things, read again as it goes: a made file of theirs that
 * is still kept, not forgotten, and not itself a copy someone sent them (A3). Undefined drops it.
 */
async function bytesOf(
  thing: RelayThing,
  sender: { readonly userId: string; readonly subjectHash: string },
  now: number
) {
  const senderUserId = sender.userId;
  if (thing.source === "kept") return keptBytesOf(thing, sender, now);
  const row = await madeFileOfUser(db, {
    id: thing.id,
    userId: senderUserId,
    now: new Date(now),
  });
  if (row?.receivedFromUserId !== null) return undefined;
  const stack = productionComposition.stackFor(row.market);
  // Read as the sender's, so the market's status sees whose it is: after the undo no turn is in
  // hand, and with no subject an `internal` market serves nobody (PXI20).
  const bytes = await stack.blob.get(row.blobKey, {
    market: row.market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: sender.subjectHash,
  });
  return bytes === undefined ? undefined : { row, bytes };
}

/**
 * A file they sent us, kept as they sent it, read again as it goes (PXS1): only from a chat of the
 * sender's own, still kept, and its bytes still the ones that were kept (`readOriginal` checks the
 * hash). Under `maxMb` only, read again here, since a held line can go days later.
 */
async function keptBytesOf(
  thing: RelayThing,
  sender: { readonly userId: string; readonly subjectHash: string },
  now: number
) {
  const senderUserId = sender.userId;
  if (thing.conversationId === undefined) return undefined;
  const owner = await conversationUserId(db, thing.conversationId);
  if (owner !== senderUserId) return undefined;
  const chat = await chatOf(thing.conversationId);
  if (!chat) return undefined;
  const store = productionComposition.stackFor(chat.market).blob;
  const ctl: Ctl = {
    market: chat.market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: sender.subjectHash,
  };
  const found = await findOriginal(
    thing.conversationId,
    thing.id,
    store,
    ctl,
    now
  );
  if (!found || found.bytes > settings.files.maxMb * 1024 * 1024) {
    return undefined;
  }
  const bytes = new Uint8Array(await readOriginal(found, store, ctl));
  return {
    row: {
      name: found.name,
      mediaType: found.mediaType,
      format: found.extension,
      title: found.name.replace(/\.[a-z0-9]+$/u, ""),
    },
    bytes,
  };
}

/**
 * Each thing to the receiver, in order, once their gate said send (plan 3.7): its bytes copied into
 * the receiver's own conversation and market store with no link of anyone's (`noLink`), marked as
 * received from the sender, sent with "From Yash" under it, and kept on a transcript row of its own
 * (`proactive:<key>:t<n>`) so a forget can unsend it and a reply to it finds it. The sender's
 * private link is never sent: the copy carries none.
 */
async function sendThings(input: {
  readonly key: string;
  readonly things: readonly RelayThing[];
  readonly senderUserId: string;
  /** The sender's subject, so their own things are read as theirs (PXI20). */
  readonly senderSubject: string;
  readonly receiverChat: Chat;
  readonly copy: PeopleCopy;
  readonly from: string;
  readonly madeLabel: string;
  /**
   * The screen read what came with it as instructions to an assistant (PX21): each thing still
   * goes, and its caption says the receiver's assistant has not read it (`thingsUnread`).
   */
  readonly unread: boolean;
  readonly now: number;
  readonly result: ThingsSent;
}) {
  const { receiverChat } = input;
  const stack = productionComposition.stackFor(receiverChat.market);
  const ctl = ctlFor(receiverChat);
  const capabilities = await stack.channel
    .capabilities(receiverChat.conversation, ctl)
    .catch(() => undefined);
  const animates =
    capabilities?.media.animation !== undefined &&
    capabilities.media.animation.out !== "none";
  const copies: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Things go in order, a handful at most. */
  for (const [index, thing] of input.things.entries()) {
    if (thing.kind === "gif" && !animates) {
      input.result.gifFailed = true;
      continue;
    }
    const found = await bytesOf(
      thing,
      { userId: input.senderUserId, subjectHash: input.senderSubject },
      input.now
    ).catch((cause: unknown) => {
      logFailure("people relay", cause);
      return undefined;
    });
    if (!found) {
      if (thing.kind === "gif") input.result.gifFailed = true;
      continue;
    }
    const from = (
      thing.made
        ? input.copy.thingsFromMade.replaceAll("{{label}}", input.madeLabel)
        : input.copy.thingsFrom
    ).replaceAll("{{from}}", input.from);
    const caption = input.unread ? `${from}\n${input.copy.thingsUnread}` : from;
    // Its place first: a thing that went (or is going) under this key is neither sent nor kept a
    // second time, whichever try or server comes back to it (PX22).
    const rowKey = `proactive:${input.key}:t${String(index)}`;
    const reserved = await reserveOutboundMessage(db, {
      conversationId: receiverChat.conversationId,
      channel: receiverChat.conversation.channel,
      idempotencyKey: rowKey,
      body: caption,
    });
    if (reserved === undefined) continue;
    const kept = await keepMadeFile({
      stack,
      ctl,
      conversationId: receiverChat.conversationId,
      userId: receiverChat.userId,
      market: receiverChat.market,
      kind: copyKindOf(thing),
      file: {
        name: found.row.name,
        mediaType: found.row.mediaType,
        bytes: found.bytes,
        format: found.row.format,
      },
      title: found.row.title,
      noLink: true,
    });
    if (kept) {
      await markReceivedCopy(db, kept.row.id, input.senderUserId);
      copies.push(kept.row.id);
    }
    const outcome = await sendMadeFile({
      stack,
      ctl,
      conversation: receiverChat.conversation,
      file: {
        name: found.row.name,
        mediaType: found.row.mediaType,
        bytes: found.bytes,
      },
      kept: undefined,
      caption,
      idempotencyKey: rowKey,
      toStore: false,
      delivery: thing.kind === "gif" ? { as: "animation" } : undefined,
    }).catch((cause: unknown) => {
      logFailure("people relay", cause);
      return { mode: "skipped" as const, reason: "failed" };
    });
    const went = landed(outcome);
    const id = "id" in outcome ? outcome.id : undefined;
    await finishOutboundMessage(
      db,
      reserved,
      went ? "sent" : "failed",
      id === undefined ? [] : [id]
    );
    if (went) input.result.sent += 1;
    else if (thing.kind === "gif") input.result.gifFailed = true;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await addRelayCopies(db, input.key, copies);
}

// The relay -------------------------------------------------------------------------------------

export interface RelayResult {
  readonly outcome: RelayOutcome;
  /** A GIF that could not go: the words went alone, and the sender hears `gifNoChannel`. */
  readonly gifFailed?: boolean | undefined;
  readonly messageKey?: string | undefined;
}

/** The sender's side of a relay: who, from which chat, in which market. */
export interface RelayFrom {
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
}

/** The ledger's row for a line that went: the sender's hash, the kind and the count, no receiver (A18). */
function recordSent(input: {
  readonly from: RelayFrom;
  readonly row: Pick<RelayRow, "kind" | "listId" | "thingKeys">;
}) {
  auditLater({
    type: "circle.message_sent",
    actor: { kind: "user" },
    subject: input.from.subjectHash,
    market: input.from.market,
    reasonCode: `${input.row.kind}.${input.row.listId === null ? "person" : "list"}`,
    itemCount: input.row.thingKeys.length,
  });
}

function countMessage(input: {
  readonly kind: string;
  readonly to: "person" | "list";
  readonly outcome:
    | "sent"
    | "held"
    | "undone"
    | "refused"
    | "dropped"
    | "unclear";
  readonly reason?: string | undefined;
}) {
  traceMetric("people.message", 1, {
    kind: input.kind,
    to: input.to,
    outcome: input.outcome,
    reason: input.reason ?? "none",
  });
}

/** Refused for a guard: counted, said by the caller, nothing kept. */
function guardOutcome(words: string): RelayGuard | undefined {
  const guard = relayGuardOf(words);
  if (guard) {
    traceMetric("people.guard", 1, { guard, outcome: "refused" });
  }
  return guard;
}

/**
 * One relay to one person (or one member of a list), checked as it goes and handed to the
 * receiver's own gate. `words` are the person's own, as they wrote them; `things` are their own
 * made files, by id. `send` is this send's own key part (`relaySendKey`).
 */
export async function relayToPerson(input: {
  readonly from: RelayFrom;
  readonly receiverUserId: string;
  readonly words: string;
  readonly things: readonly RelayThing[];
  readonly send: string;
  readonly list?: { readonly id: string; readonly name: string } | undefined;
  /** A reply routed back: a list's reply says which list it answers. */
  readonly reply?: boolean | undefined;
  /**
   * The words of what goes with it, as the guards read them before the question (A20), for the
   * screen and the caution's reading (PXS3). Never stored.
   */
  readonly readText?: string | undefined;
  readonly now: number;
}): Promise<RelayResult> {
  const to = input.list ? "list" : "person";
  const words = relayWords(input.words, settings.lines.maxChars);
  const kind = relayKindOf(input.things);
  const guard = guardOutcome(words);
  if (guard) {
    countMessage({ kind, to, outcome: "refused", reason: guard });
    return { outcome: guard };
  }
  const receiverChat = await homeChatOf(input.receiverUserId).catch(
    () => undefined
  );
  if (!receiverChat) {
    countMessage({ kind, to, outcome: "dropped", reason: "channel" });
    return { outcome: "could_not_reach" };
  }
  const consent = await consentOf({
    senderUserId: input.from.userId,
    senderMarket: input.from.market,
    receiverUserId: input.receiverUserId,
    receiverChat,
    listId: input.list?.id,
    now: input.now,
  });
  if (!consent.ok) {
    countMessage({
      kind,
      to,
      outcome: "refused",
      reason: consent.why === "market" ? "market" : consent.why,
    });
    return { outcome: "not_connected" };
  }
  const key = relayKeyOf(
    input.send,
    input.receiverUserId,
    input.list !== undefined
  );
  const reserved = await reserveRelay(db, {
    senderUserId: input.from.userId,
    receiverUserId: input.receiverUserId,
    receiverConversationId: receiverChat.conversationId,
    listId: input.list?.id,
    messageKey: key,
    kind,
    thingKeys: input.things.map(thingKeyOf),
    caps: {
      perPairHour: settings.lines.perPairHour,
      perSenderDay: settings.lines.perSenderDay,
      listSendsPerHour:
        input.list === undefined ? undefined : settings.lists.sendsPerHour,
    },
    now: input.now,
  }).catch((cause: unknown) => {
    logFailure("people relay", cause);
    return undefined;
  });
  if (!reserved) return { outcome: "could_not_reach" };
  if (reserved.outcome === "capped") {
    countMessage({ kind, to, outcome: "refused", reason: "cap" });
    return { outcome: "too_many" };
  }
  if (reserved.outcome === "already") {
    // A retried call: whatever it came to the first time, nothing goes twice.
    return { outcome: await triedBefore(reserved.row), messageKey: key };
  }
  return deliver({
    ...input,
    words,
    key,
    receiverChat,
    requestedAt: consent.requestedAt,
    row: reserved.row,
  });
}

/**
 * What a line's first try came to, for a retried call that finds its row (LAH7): sent, one that may
 * have reached them, or held. A read that fails says held, as it did before.
 */
export async function triedBefore(row: {
  readonly messageKey: string;
  readonly sentAt: Date | null;
  readonly receiverConversationId: string;
}): Promise<"sent" | "may_have_reached" | "held"> {
  if (row.sentAt !== null) return "sent";
  const unclear = await Promise.resolve()
    .then(() =>
      relayTriedUnclear(db, row.receiverConversationId, row.messageKey)
    )
    .catch((cause: unknown) => {
      logFailure("people relay", cause);
      return false;
    });
  return unclear ? "may_have_reached" : "held";
}

/** The line itself, through the receiver's gate, and what it came to. */
async function deliver(input: {
  readonly from: RelayFrom;
  readonly receiverUserId: string;
  readonly words: string;
  readonly things: readonly RelayThing[];
  readonly list?: { readonly id: string; readonly name: string } | undefined;
  readonly reply?: boolean | undefined;
  readonly readText?: string | undefined;
  readonly now: number;
  readonly key: string;
  readonly receiverChat: Chat;
  readonly requestedAt: number | undefined;
  readonly row: RelayRow;
}): Promise<RelayResult> {
  const { receiverChat, key } = input;
  const to = input.list ? "list" : "person";
  const prepared = await lineFor({
    senderUserId: input.from.userId,
    receiverChat,
    words: input.words,
    things: input.things,
    list: input.list?.name,
    reply: input.reply,
  });
  // What it says and what goes with it: the screen's verdict for the receiver's turn (G1), and
  // Jev's reading for the caution (PXS3), read side by side before it goes.
  const read = [input.words, input.readText ?? ""]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
  const [screen, caution] = await Promise.all([
    read === "" ? undefined : screenWords(receiverChat, key, read),
    read === "" ? ("clear" as const) : cautionOf({ receiverChat, text: read }),
  ]);
  // Its outcome, a code and no content: flagged, clear, or a reading that did not come back.
  if (read !== "") {
    traceMetric("people.guard", 1, {
      guard: "scam",
      outcome: caution === "caution" ? "flagged" : caution,
    });
  }
  if (caution === "caution") {
    await setRelayCaution(db, key).catch((cause: unknown) => {
      logFailure("people relay", cause);
    });
  }
  const muted = await muteOf(
    db,
    input.receiverUserId,
    input.from.userId,
    input.list?.id
  ).catch(() => false);
  const result: ThingsSent = { sent: 0, gifFailed: false };
  const reached = await reachMember({
    userId: input.receiverUserId,
    key,
    text: prepared.text,
    about: input.from.userId,
    now: input.now,
    kind: "person",
    quiet: muted,
    requestedAt: input.requestedAt,
    things: input.things,
    beforeText:
      input.things.length === 0
        ? undefined
        : () =>
            sendThings({
              key,
              things: input.things,
              senderUserId: input.from.userId,
              senderSubject: input.from.subjectHash,
              receiverChat,
              copy: prepared.copy,
              from: prepared.from,
              madeLabel: prepared.madeLabel,
              unread: screen === "injected",
              now: input.now,
              result,
            }),
    // A muted sender, on an app that can't be silent: it waits for their next message (R9).
    holdUntil:
      muted && !canBeSilent(receiverChat.conversation.channel)
        ? input.now + settings.mutedHoldMs
        : undefined,
    // A GIF alone: it went if the GIF went (DPT3).
    wordless: prepared.wordless ? () => result.sent > 0 : undefined,
  });
  if (reached === "sent") {
    // Marked once, whoever saw it go: what follows a line follows it once (PX22).
    if (await markRelaySent(db, key, Date.now())) {
      if (caution === "caution") await sayCaution(receiverChat, key, muted);
      recordSent({ from: input.from, row: input.row });
    }
    countMessage({ kind: input.row.kind, to, outcome: "sent" });
    return { outcome: "sent", gifFailed: result.gifFailed, messageKey: key };
  }
  if (reached === "held") {
    countMessage({ kind: input.row.kind, to, outcome: "held" });
    return { outcome: "held", messageKey: key };
  }
  // Its words left and nothing says whether they arrived, or what it carries went before words
  // that did not (LAH1): it may have reached them, so its row stays (what stops a second send of
  // this call, and what a forget finds), and the sender is never told it did not go.
  if (reached === "unclear" || result.sent > 0) {
    countMessage({ kind: input.row.kind, to, outcome: "unclear" });
    return { outcome: "may_have_reached", messageKey: key };
  }
  // A drop of any kind, a failure, or no chat: nothing went, and its row goes (A11).
  await dropRelay(db, key).catch((cause: unknown) => {
    logFailure("people relay", cause);
  });
  countMessage({
    kind: input.row.kind,
    to,
    outcome: "dropped",
    reason: reached === "dropped" ? "stopped" : "channel",
  });
  return { outcome: "could_not_reach" };
}

/** The words as the receiver reads them, in their language, under what they call the sender. */
async function lineFor(input: {
  readonly senderUserId: string;
  readonly receiverChat: Chat;
  readonly words: string;
  readonly things: readonly RelayThing[];
  readonly list?: string | undefined;
  readonly reply?: boolean | undefined;
}) {
  const { copy: english } = await peopleCopy();
  const { plane } = await productionComposition.source.effective();
  const language = await languageOf(
    input.receiverChat.userId,
    input.receiverChat.conversationId
  ).catch(() => "en" as const);
  const copy = peopleCopyIn(english, language);
  const from = await shownLabelOf({
    receiverUserId: input.receiverChat.userId,
    senderUserId: input.senderUserId,
    channel: input.receiverChat.conversation.channel,
  });
  // Things alone: the line names what needs naming, so it still reads as theirs (DPT3). A file
  // they sent us is named by its kind in the reader's language ("a spreadsheet"), never by the
  // name we kept it under; a GIF names nothing, as it shows itself under "From Yash".
  const words =
    input.words !== "" ? input.words : thingsNamedAlone(input.things, copy);
  // Nothing to say beside what it carries: no text line goes, only the things. Its row still
  // stands for the line, and says "a GIF" to whoever reads the transcript; nobody is sent it.
  const wordless = words === "" && input.things.length > 0;
  return {
    copy,
    from,
    madeLabel: fileLabel(plane, input.receiverChat.market),
    text: relayLine(copy, {
      from,
      words: wordless ? copy.thingsAGif : words,
      list: input.list,
      reply: input.reply,
    }),
    wordless,
  };
}

/** What a line with no words of theirs says of its things (DPT3): one line each, a GIF none. */
function thingsNamedAlone(things: readonly RelayThing[], copy: PeopleCopy) {
  return things
    .flatMap((thing) => {
      if (thing.kind === "gif") return [];
      if (thing.source === "kept") {
        const kind = parseOriginalName(thing.name)?.kind ?? "other";
        return [copy.kinds[kind]];
      }
      return [thing.name];
    })
    .join("\n");
}

/**
 * The screen's verdict on the words, kept for the receiver's turn (G1) and given back so what it
 * carries can say it was not read (PX21). A failure is `unscreened`.
 */
async function screenWords(receiverChat: Chat, key: string, words: string) {
  try {
    // Inside its own 30 s, read once more where the guard did not answer (TKC13): still unread, the
    // line goes said to be unread (PX21).
    const { read } = await readThroughScreen(
      productionComposition.stackFor(receiverChat.market).contentScreen,
      { text: asUntrustedData(words), source: "person_message" },
      ctlFor(receiverChat),
      Date.now,
      undefined,
      false,
      false,
      undefined,
      true,
      true
    );
    const screen = read.status ?? "unscreened";
    await setRelayScreen(db, key, screen);
    return screen;
  } catch (cause) {
    logFailure("people relay", cause);
    return "unscreened" as const;
  }
}

// The caution (plan 3.2, PXS3) ---------------------------------------------------------------

/** How long the caution's reading may take before the line goes on without it. */
const cautionMs = 8000;

/**
 * Jev's reading of a relayed line and what goes with it, for the three signs (PXS3): a caution
 * only on a positive reading. A reading that fails is `read_failed`: it adds nothing and stops
 * nothing (plan 3.2). In the receiver's market, as the screen reads it.
 */
async function cautionOf(input: {
  readonly receiverChat: Chat;
  readonly text: string;
}): Promise<CautionReading> {
  const { receiverChat } = input;
  try {
    // The words are the registry's view for the receiver's market: one this process cannot read
    // fails as the call does, which adds nothing and stops nothing (decision PRG80).
    const questions = cautionQuestions(
      await turnPrompts({ market: receiverChat.market }),
      input.text
    );
    const result = await productionComposition
      .stackFor(receiverChat.market)
      .llm.decide(
        {
          route: "triage",
          family: "message",
          channel: receiverChat.conversation.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({
                      about:
                        "A message one person sent another through their assistant. Each question holds it.",
                    })
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: cautionPromptGroup,
        },
        {
          market: receiverChat.market,
          signal: AbortSignal.timeout(cautionMs),
          correlationHash: receiverChat.subjectHash,
        }
      );
    return readCaution(
      new Map(result.answers.map((answer) => [answer.id, answer]))
    );
  } catch (cause) {
    if (!(cause instanceof PortError && cause.code === "spend.ceiling")) {
      logFailure("people relay", cause);
    }
    return "read_failed";
  }
}

/**
 * The one fixed caution line, after the line it is about, in the receiver's chat, quietly where the
 * line went quietly. Under `pc:`, never `px:`: it is ours, not the sender's words.
 */
async function sayCaution(receiverChat: Chat, key: string, quiet: boolean) {
  try {
    const { copy } = await peopleCopy();
    // In the reader's language, as the line above it is (DPT5).
    const language = await languageOf(
      receiverChat.userId,
      receiverChat.conversationId
    ).catch(() => "en" as const);
    const line = peopleCopyIn(copy, language).relayCaution;
    await sayIn(receiverChat, cautionKeyOf(key), line, { quiet });
  } catch (cause) {
    logFailure("people relay", cause);
  }
}

// A held line, checked again --------------------------------------------------------------------

/**
 * A person's held line, as it is about to go (R10): its relay row, both markets' switches, the
 * live scope or both in the list, no block and no cool-off, all read again. Anything that no longer
 * holds drops it, and its sender hears it did not go (PX22; a block or a removal took its held lines
 * already, silently). What it carries goes with it, read again from the sender's
 * own store, with the screen's verdict kept on its row (PX21); on its way the ledger gets its row.
 * One that cannot go after all tells the sender so (PX22).
 */
export const relayStillAllowed: PersonRecheck = async (line: HeldLine) => {
  const now = Date.now();
  const row = await relayByKey(db, line.key);
  if (!row || line.aboutUserId === null) return undefined;
  const [senderChat, receiverChat] = await Promise.all([
    homeChatOf(row.senderUserId).catch(() => undefined),
    homeChatOf(row.receiverUserId).catch(() => undefined),
  ]);
  if (!senderChat || !receiverChat) return undefined;
  const consent = await consentOf({
    senderUserId: row.senderUserId,
    senderMarket: senderChat.market,
    receiverUserId: row.receiverUserId,
    receiverChat,
    listId: row.listId ?? undefined,
    now,
  });
  if (!consent.ok) {
    // A block or a removal takes its held lines with it, silently (plan 3.6), so they never come
    // here. A yes gone any other way, or a market switched off: the sender was told it would reach
    // them, so they hear it did not, in the words any loss gets (PX22, replacing R10's silence).
    // One that rode an earlier try went, or is going, and is never told as lost: it counts as sent,
    // and its row (the screen's verdict) stays (the cold check of PX22).
    if (await lineOut(receiverChat, line.key)) {
      if (await markRelaySent(db, line.key, Date.now())) {
        recordSent({
          from: {
            userId: row.senderUserId,
            market: senderChat.market,
            subjectHash: senderChat.subjectHash,
          },
          row,
        });
      }
      return undefined;
    }
    await tellLost(row, now);
    return undefined;
  }
  const muted = await muteOf(
    db,
    row.receiverUserId,
    row.senderUserId,
    row.listId ?? undefined
  ).catch(() => false);
  const from: RelayFrom = {
    userId: row.senderUserId,
    market: senderChat.market,
    subjectHash: senderChat.subjectHash,
  };
  const things = line.things;
  const result: ThingsSent = { sent: 0, gifFailed: false };
  const prepared =
    things.length === 0
      ? undefined
      : await lineFor({
          senderUserId: row.senderUserId,
          receiverChat,
          words: "",
          things,
        });
  return {
    requestedAt: consent.requestedAt,
    quiet: line.quiet || muted,
    beforeText:
      prepared === undefined
        ? undefined
        : () =>
            sendThings({
              key: line.key,
              things,
              senderUserId: row.senderUserId,
              senderSubject: senderChat.subjectHash,
              receiverChat,
              copy: prepared.copy,
              from: prepared.from,
              madeLabel: prepared.madeLabel,
              unread: row.screen === "injected",
              now,
              result,
            }),
    // Held as a GIF alone, it is still one: the same header and nothing else (DPT3).
    wordless:
      prepared?.wordless === true && prepared.text === line.text
        ? () => result.sent > 0
        : undefined,
    onSent: async () => {
      // A line that rode an earlier try is marked here once (PX22), and its caution said once.
      if (!(await markRelaySent(db, line.key, Date.now()))) return;
      if (row.caution) {
        await sayCaution(receiverChat, line.key, line.quiet || muted);
      }
      recordSent({ from, row });
    },
    // Something of it went (a file before words that failed): it is not said to be lost.
    // So too one that rode an earlier try (its words handed to the delivery, its things gone) and
    // whose gate turned at this look: it counts as sent, as `reserveProactivePlace`'s taken place
    // does, so its row (the screen's verdict, what a forget finds) stays (the cold check of PX22).
    onLost: async () => {
      if (result.sent > 0) return;
      if (await lineOut(receiverChat, line.key)) {
        if (!(await markRelaySent(db, line.key, Date.now()))) return;
        if (row.caution) {
          await sayCaution(receiverChat, line.key, line.quiet || muted);
        }
        recordSent({ from, row });
        return;
      }
      await tellLost(row, now);
    },
    // Its words left and nothing says whether they arrived (LAH1): its row stays, and the sender,
    // who was told it would reach them later, is told it may have, never that it did not.
    onUnclear: async () => {
      const { fill, copy } = await peopleCopy();
      const who = await labelOf(row.senderUserId, row.receiverUserId);
      await reachMember({
        userId: row.senderUserId,
        key: lostKeyOf(row.messageKey),
        text: fill(copy.heldUnclear, { who }),
        now,
      });
    },
  };
};

/**
 * Whether anything of a held line is in the receiver's chat or on its way there (`relayLineOut`):
 * a read that fails says so, so its row and the screen's verdict are never dropped on a guess.
 */
async function lineOut(receiverChat: Chat, key: string) {
  return relayLineOut(db, receiverChat.conversationId, key).catch(
    (cause: unknown) => {
      logFailure("people relay", cause);
      return true;
    }
  );
}

/**
 * A held line that could not go after all (PX22): its row goes (A11), and its sender, who was told
 * it would reach them later, is told it did not, in their own chat and through their own gate, by
 * the `person` kind as people messaging's other notices go (`pk:`). The same words whatever stopped
 * it, so nothing of the receiver's is told (plan 3.4). Their own news, about nobody else: a
 * block made since never holds it back (`about` unset), and a block itself never comes here.
 */
async function tellLost(row: RelayRow, now: number) {
  await dropRelay(db, row.messageKey).catch((cause: unknown) => {
    logFailure("people relay", cause);
  });
  const { fill, copy } = await peopleCopy();
  const who = await labelOf(row.senderUserId, row.receiverUserId);
  await reachMember({
    userId: row.senderUserId,
    key: lostKeyOf(row.messageKey),
    text: fill(copy.heldLost, { who }),
    now,
  });
}

// Lists -----------------------------------------------------------------------------------------

/**
 * A line to a list (PX8): each member reached in their own chat, one key each, through that
 * member's own gate and consent; a member who blocked the sender, or is in a cool-off with them,
 * is skipped without a word. What it came to, by count.
 */
export async function relayToList(input: {
  readonly from: RelayFrom;
  readonly listId: string;
  readonly words: string;
  readonly things: readonly RelayThing[];
  readonly send: string;
  readonly readText?: string | undefined;
  readonly now: number;
}) {
  const list = await listById(db, input.listId);
  if (!list) return { outcome: "not_connected" as const, reached: 0, held: 0 };
  const members = await listMembersIn(db, input.listId);
  const everyone = [
    list.ownerUserId,
    ...members.map((member) => member.memberUserId),
  ].filter(
    (userId, index, all) =>
      userId !== input.from.userId && all.indexOf(userId) === index
  );
  const senderIn =
    list.ownerUserId === input.from.userId ||
    members.some((member) => member.memberUserId === input.from.userId);
  if (!senderIn) {
    return { outcome: "not_connected" as const, reached: 0, held: 0 };
  }
  let reached = 0;
  let held = 0;
  let unclear = 0;
  let tooMany = false;
  let guard: RelayGuard | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each member through their own gate, in turn. */
  for (const member of everyone) {
    const one = await relayToPerson({
      from: input.from,
      receiverUserId: member,
      words: input.words,
      things: input.things,
      send: input.send,
      list: { id: list.id, name: list.name },
      readText: input.readText,
      now: input.now,
    });
    if (one.outcome === "sent") reached += 1;
    if (one.outcome === "held") held += 1;
    if (one.outcome === "may_have_reached") unclear += 1;
    if (one.outcome === "too_many") tooMany = true;
    if (
      one.outcome === "card" ||
      one.outcome === "code" ||
      one.outcome === "key"
    ) {
      guard = one.outcome;
      break;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const outcome: RelayOutcome =
    guard ??
    (reached > 0
      ? "sent"
      : held > 0
        ? "held"
        : unclear > 0
          ? "may_have_reached"
          : tooMany
            ? "too_many"
            : "could_not_reach");
  return { outcome, reached, held, name: list.name };
}
