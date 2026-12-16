/**
 * One message a thing we carry, changed in place instead of a new bubble each time (decisions LM5
 * to LM7, chat-native rule 2). What it shows comes from rows, so whichever replica or timer gets
 * the lease draws the same thing. Its edits keep within the channel's limits: a gap between edits of
 * one message (Telegram's flood limit), and a cap on edits of one message (Linq: 5 in 15 minutes),
 * past which it goes again as a new message. A refused edit sends it as a new message, and the row
 * moves to that one. Telegram notifies nobody of an edit (GAP-74), so a card that has fallen five
 * or more messages up the chat goes again at the bottom when it has news, at most every two
 * minutes, and the old one says where it went. Results, questions and failures are never edits:
 * they go as new messages, which notify, from whoever sends them.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import type {
  ButtonRows,
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { cadenceFor } from "@core/errands/cadence";
import { withNoticeFolded } from "@core/turn/disclosure";
import { db } from "@db";
import { lastMoveInConversation } from "@db/services/board";
import {
  claimLiving,
  ensureLiving,
  markLivingGone,
  messagesSince,
  outboundByKey,
  recordSentInstead,
  releaseLiving,
  saveLivingShown,
  setOutboundBody,
} from "@db/services/living";
import type { LivingKind, LivingRow } from "@db/services/living";
import { noticeDue, sendOwed } from "./delivery";
import { oneReplyIn } from "./one-reply";
import { logFailure, traceMetric } from "./trace";

/** Long enough for one send or edit, pacing included. Past it, another may try. */
const leaseMs = 20_000;
/** A change of the clock alone shows at most this often, and only where edits are not counted. */
const clockTickMs = 45_000;
/**
 * This many messages below it, a card with news goes again at the bottom (GAP-74, L-18), as often
 * as the cadence lets one errand and one person have a new message (decision BD2): one an errand
 * every 5 minutes, one a person every 2.
 */
const movesAfterMessages = 5;

/** What a living message shows now. */
interface LivingRender {
  readonly text: string;
  /** The same without the clock: only a change here is news. */
  readonly content: string;
  readonly buttons?: ButtonRows | undefined;
  /** This is its last state, and it takes no more changes. */
  readonly settled: boolean;
  /** What an older copy says once this has gone again at the bottom. */
  readonly movedText?: string | undefined;
}

interface LivingTarget {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly kind: LivingKind;
  readonly subjectId: string;
  /**
   * It stays where it is (the pinned board, BD1): never sent again at the bottom when it is far up,
   * and where a channel's edits run out (Linq: 5 in 15 minutes) it settles instead of going again.
   */
  readonly stays?: boolean | undefined;
  /** It goes quietly when it goes as a new message, for something read when they look (BD2). */
  readonly quiet?: boolean | undefined;
}

export type LivingResult =
  /** It went as a new message. */
  | "sent"
  /** It changed in place. */
  | "edited"
  /** Nothing new to show, or not yet time to show it. */
  | "unchanged"
  /** The channel asked to wait, or a gap is still running: the next tick tries. */
  | "waiting"
  /** Someone else holds it now, or it has settled. */
  | "busy"
  /** It cannot be shown here, and is left. */
  | "refused";

function hashOf(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 24);
}

function controlFor(target: LivingTarget): Ctl {
  return {
    market: target.market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: target.subjectHash,
  };
}

/** The key a living message's sends go under: its own, so it never closes a thing it is beside. */
function keyOf(target: LivingTarget, moves: number) {
  const base =
    target.kind === "job"
      ? `task:${target.subjectId}:status:card`
      : `living:${target.kind}:${target.subjectId}`;
  return moves === 0 ? base : `${base}:${String(moves)}`;
}

/**
 * Whether going again at the bottom is a new message the cadence allows now (decision BD2): this
 * errand's last new message 5 minutes ago or more, and this person's last move 2 minutes ago or more.
 * An errand that has lasted a day says its news in the morning's board instead.
 */
async function movesNow(target: LivingTarget, row: LivingRow, now: number) {
  const lastForPerson = await lastMoveInConversation(
    db,
    target.conversationId
  ).catch(() => undefined);
  const decision = cadenceFor({
    kind: "progress",
    now,
    errandStartedAt: row.createdAt.getTime(),
    lastForErrandAt: (row.lastMovedAt ?? row.sentAt)?.getTime(),
    lastForPersonAt: lastForPerson?.getTime(),
  });
  return decision.go;
}

/** Whether this channel changes a message in place, so a living one belongs here at all. */
export function editsInPlace(capabilities: ConversationCapabilities) {
  return capabilities.edit.support === "native";
}

/** The words as they show, with the notice its first send carried kept at their end (DN2). */
function shownText(row: LivingRow, text: string) {
  return row.notice === null
    ? text
    : (withNoticeFolded([text], row.notice)[0] ?? text);
}

/**
 * Sends it as a new message, threaded to what it answers the first time, and records where it
 * landed. `moved` when it goes again at the bottom.
 */
async function sendFresh(input: {
  readonly target: LivingTarget;
  readonly row: LivingRow;
  readonly render: LivingRender;
  readonly moved: boolean;
  readonly threadTo?: string | undefined;
  readonly now: number;
}): Promise<LivingResult> {
  const { target, row, render } = input;
  const moves = row.moves + (input.moved ? 1 : 0);
  const key = keyOf(target, row.providerMessageId === null ? row.moves : moves);
  const earlier = await outboundByKey(db, {
    conversationId: target.conversationId,
    key,
  });
  // A send under this key is held for its time, or on its way: it is the one to wait for.
  if (earlier?.status === "deferred" || earlier?.status === "sending") {
    await releaseLiving(db, row.id, input.now);
    return "waiting";
  }
  let notice: string | null | undefined;
  if (earlier?.status !== "sent") {
    const due = await noticeDue(target.conversationId).catch(() => undefined);
    const result = await sendOwed({
      conversationId: target.conversationId,
      conversation: target.conversation,
      market: target.market,
      subjectHash: target.subjectHash,
      key,
      body: render.text,
      bubbles: [render.text],
      buttons: render.buttons,
      threadTo: input.moved ? undefined : input.threadTo,
      retryFailed: true,
      quiet: target.quiet,
    });
    if (result !== "landed") {
      await releaseLiving(db, row.id, input.now);
      return result === "deferred" ? "waiting" : "refused";
    }
    const landed = await outboundByKey(db, {
      conversationId: target.conversationId,
      key,
    });
    notice = landed?.carriedNotice === true ? (due?.line ?? null) : null;
  }
  const sent = await outboundByKey(db, {
    conversationId: target.conversationId,
    key,
  });
  const providerMessageId = sent?.providerMessageId ?? null;
  if (sent === undefined || providerMessageId === null) {
    await releaseLiving(db, row.id, input.now);
    return "waiting";
  }
  const oldId = row.providerMessageId;
  await saveLivingShown(db, row.id, {
    now: input.now,
    contentHash: hashOf(render.content),
    renderHash: hashOf(render.text),
    newMessage: {
      providerMessageId,
      outboundId: sent.id,
      moved: input.moved,
      notice,
    },
    changed: true,
    settled: render.settled,
  });
  traceMetric("living.sent", 1, {
    kind: target.kind,
    channel: target.conversation.channel,
    outcome: input.moved ? "moved" : "sent",
  });
  // The copy it left behind says where it went, and holds no buttons that act on old news.
  if (input.moved && oldId !== null && render.movedText !== undefined) {
    await productionComposition
      .stackFor(target.market)
      .channel.edit(
        { conversation: target.conversation, messageId: oldId },
        shownText(row, render.movedText),
        controlFor(target)
      )
      .catch((cause: unknown) => {
        logFailure("living move", cause);
      });
  }
  return "sent";
}

/**
 * Show this on the thing's one living message: send it the first time (when `mayStart`), change it
 * in place after, within the channel's limits. Whatever cannot be shown now is shown by a later
 * call, which draws from the same rows.
 */
export async function showLiving(input: {
  readonly target: LivingTarget;
  /** Draws what it shows from the row, which holds the newest stage. */
  readonly render: (row: LivingRow) => Promise<LivingRender | undefined>;
  readonly capabilities: ConversationCapabilities;
  /** It may go out now if it has not yet. */
  readonly mayStart: boolean;
  /** What its first send answers, where a channel threads replies. */
  readonly threadTo?: string | undefined;
  /**
   * Whether it may go again as a new message, once its edits run out or it is far up the chat
   * (default yes). An errand's case card goes again only beside a message that notifies (er-r4,
   * EC1, critic high 2): with no, it changes in place or waits, and never sends itself.
   */
  readonly resend?: boolean | undefined;
  readonly now?: number | undefined;
}): Promise<LivingResult> {
  const { target, capabilities } = input;
  const now = input.now ?? Date.now();
  // Where one reply holds, a job is marked by reactions and its hand-back is its one message: no
  // card of its progress goes up (ONR6). One already on screen is still kept true in place.
  const mayStart =
    input.mayStart && !(target.kind === "job" && oneReplyIn(target.market));
  await ensureLiving(db, {
    conversationId: target.conversationId,
    channel: target.conversation.channel,
    kind: target.kind,
    subjectId: target.subjectId,
  });
  const row = await claimLiving(db, {
    conversationId: target.conversationId,
    kind: target.kind,
    subjectId: target.subjectId,
    now,
    leaseMs,
  });
  if (!row) return "busy";
  try {
    const render = await input.render(row);
    if (render === undefined) {
      await releaseLiving(db, row.id, now);
      return "unchanged";
    }
    if (row.providerMessageId === null) {
      // It ended before its card was due: what ends it says so, and no card is needed now.
      if (render.settled || !mayStart) {
        if (render.settled) {
          await saveLivingShown(db, row.id, {
            now,
            contentHash: hashOf(render.content),
            renderHash: hashOf(render.text),
            changed: false,
            settled: true,
            quiet: true,
          });
          return "unchanged";
        }
        await releaseLiving(db, row.id, now);
        return "waiting";
      }
      return await sendFresh({
        target,
        row,
        render,
        moved: false,
        threadTo: input.threadTo,
        now,
      });
    }
    const contentHash = hashOf(render.content);
    const renderHash = hashOf(render.text);
    const changed = contentHash !== row.contentHash;
    if (!changed && renderHash === row.renderHash) {
      await releaseLiving(db, row.id, now);
      return "unchanged";
    }
    const { edit } = capabilities;
    const lastShown = (row.lastEditAt ?? row.sentAt)?.getTime() ?? 0;
    // The clock alone moves at most every so often, and never where each edit is counted.
    if (
      !changed &&
      !render.settled &&
      (edit.maxEdits !== undefined || now - lastShown < clockTickMs)
    ) {
      await releaseLiving(db, row.id, now);
      return "unchanged";
    }
    if (now - lastShown < (edit.minGapMs ?? 0)) {
      await releaseLiving(db, row.id, now);
      return "waiting";
    }
    const sentAt = row.sentAt?.getTime() ?? now;
    // Past what the channel lets one message take, it goes again as a new one.
    const spent =
      (edit.maxEdits !== undefined && row.editsOnMessage >= edit.maxEdits) ||
      (edit.windowMs !== undefined && now - sentAt >= edit.windowMs);
    // What stays where it is settles there once its edits run out, and goes again only when asked.
    // Not to go again by itself (EC1): what cannot change in place now waits for news that notifies.
    if (spent && input.resend === false) {
      await releaseLiving(db, row.id, now);
      return "waiting";
    }
    if (spent && target.stays === true) {
      await saveLivingShown(db, row.id, {
        now,
        contentHash: row.contentHash ?? contentHash,
        renderHash: row.renderHash ?? renderHash,
        changed: false,
        settled: true,
        quiet: true,
      });
      return "unchanged";
    }
    // Far up the chat, news goes where they will see it, as often as the cadence allows (BD2).
    const buried =
      changed &&
      !render.settled &&
      target.stays !== true &&
      input.resend !== false &&
      row.outboundId !== null &&
      (await movesNow(target, row, now)) &&
      (await messagesSince(db, {
        conversationId: target.conversationId,
        afterId: row.outboundId,
      })) >= movesAfterMessages;
    if (spent || buried) {
      return await sendFresh({ target, row, render, moved: true, now });
    }
    const outcome = await productionComposition
      .stackFor(target.market)
      .channel.edit(
        { conversation: target.conversation, messageId: row.providerMessageId },
        shownText(row, render.text),
        controlFor(target),
        { buttons: render.buttons }
      );
    if (outcome.mode === "blocked") {
      if (outcome.reason === "rate") {
        await releaseLiving(db, row.id, now);
        return "waiting";
      }
      await markLivingGone(db, row.id, now);
      return "refused";
    }
    if (outcome.mode === "skipped") {
      await markLivingGone(db, row.id, now);
      return "refused";
    }
    if (
      outcome.mode === "degraded" &&
      outcome.id !== undefined &&
      outcome.id !== row.providerMessageId
    ) {
      // The channel sent it as a new message instead: that one is the living one from here.
      const outboundId = await recordSentInstead(db, {
        conversationId: target.conversationId,
        channel: target.conversation.channel,
        key: keyOf(target, row.moves + 1),
        body: render.text,
        providerMessageId: outcome.id,
      });
      await saveLivingShown(db, row.id, {
        now,
        contentHash,
        renderHash,
        newMessage: {
          providerMessageId: outcome.id,
          outboundId,
          moved: true,
        },
        changed,
        settled: render.settled,
      });
      return "sent";
    }
    await saveLivingShown(db, row.id, {
      now,
      contentHash,
      renderHash,
      changed,
      settled: render.settled,
    });
    if (row.outboundId !== null) {
      await setOutboundBody(db, row.outboundId, render.text);
    }
    traceMetric("living.edited", 1, {
      kind: target.kind,
      channel: target.conversation.channel,
      outcome: changed ? "changed" : "clock",
    });
    return "edited";
  } catch (cause) {
    logFailure("living message", cause);
    await releaseLiving(db, row.id, now).catch(() => undefined);
    return "waiting";
  }
}

/**
 * A message another path sent becomes this thing's living message from here (iMessage's morning
 * card, sent as a report through the proactive gate, BD2): changed in place after, within the
 * channel's limits, as if this had sent it.
 */
export async function adoptLiving(input: {
  readonly target: Pick<
    LivingTarget,
    "conversationId" | "conversation" | "kind" | "subjectId"
  >;
  readonly key: string;
  readonly content: string;
  readonly text: string;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  const sent = await outboundByKey(db, {
    conversationId: input.target.conversationId,
    key: input.key,
  });
  if (sent?.providerMessageId === null || sent === undefined) return false;
  await ensureLiving(db, {
    conversationId: input.target.conversationId,
    channel: input.target.conversation.channel,
    kind: input.target.kind,
    subjectId: input.target.subjectId,
  });
  const row = await claimLiving(db, {
    conversationId: input.target.conversationId,
    kind: input.target.kind,
    subjectId: input.target.subjectId,
    now,
    leaseMs,
  });
  if (!row) return false;
  await saveLivingShown(db, row.id, {
    now,
    contentHash: hashOf(input.content),
    renderHash: hashOf(input.text),
    newMessage: {
      providerMessageId: sent.providerMessageId,
      outboundId: sent.id,
      moved: false,
    },
    changed: true,
    settled: false,
  });
  return true;
}
