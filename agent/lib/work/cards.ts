/**
 * The work desk's cards in the chat (GAP-85, GAP-87): the inbox card and the quiet deals card, each
 * one living message changed in place as its rows tick off (chat-native rule 2). A tap on a row's
 * button is the person's yes to exactly what it shows (rule 3): [Archive] archives that thread in
 * code, [Remind] sets a plain reminder on their own clock, and [Draft] or [Draft a nudge] goes on
 * as their words, because a draft needs a model and their voice. The same words typed do the same
 * through the tools. Where a channel cannot change a message, the card goes once and each tick is
 * a line of its own.
 */
import { tapWords } from "@core/turn/inbound-body";
import { z } from "zod";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { outcomeUnknown } from "@core/ports/acting";
import { rowReminderTask } from "@core/orchestration/routine-words";
import type { ChannelEvent, ConversationRef } from "@core/ports/channel";
import {
  drawDealsCard,
  drawInboxCard,
  readInboxKey,
  remindWords,
  withRow,
} from "@core/living/inbox";
import type { DealsCard, InboxCard, InboxRowState } from "@core/living/inbox";
import { personZone } from "@core/turn/timezone/person";
import { shownIn } from "@core/work/slots";
import { db } from "@db";
import { scheduleConversationChannels } from "@db/schema/schedules";
import {
  findChannelIdentity,
  readConversationTurn,
  zoneFactsOf,
} from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { conversationIdFor } from "@db/services/tasks";
import { changeWorkCard, readWorkCard } from "@db/services/work";
import type { WorkCardRow } from "@db/services/work";
import { onConnectedAccount } from "@agent/lib/google-workspace/client";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { editsInPlace, showLiving } from "@agent/lib/messaging/living";
import { outboundByKey } from "@db/services/living";
import {
  noteOwnCardShown,
  noteOwnMessage,
  oneReplyIn,
  ownCardWaiting,
  ownMessageOf,
} from "@agent/lib/messaging/one-reply";
import type { OwnMessageHow } from "@agent/lib/messaging/one-reply";
import { oneReply } from "@config/settings";
import { logFailure } from "@agent/lib/messaging/trace";
import { armReminder } from "@agent/lib/schedules/exact";
import { promptsFor } from "@agent/lib/registry/call";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

const inboxRowSchema = z.object({
  threadId: z.string(),
  messageIds: z.array(z.string()),
  who: z.string(),
  address: z.string().optional(),
  subject: z.string(),
  why: z.string(),
  at: z.number().optional(),
  flagged: z.boolean(),
  maybe: z.boolean(),
  // An automatic notice with no one to answer (SXS3-8), kept so a tick redraws it without [Draft].
  notice: z.boolean().optional(),
  // A bill or an order (SXS3-17), and the threads a sender's one notice row holds (SXS3-16), kept
  // so a tick redraws the row as it was and a reminder from it says to check, not to reply.
  bill: z.boolean().optional(),
  threads: z.number().int().positive().optional(),
  state: z.enum(["open", "archived", "drafted", "reminded", "done"]),
  tick: z.string().optional(),
});

const countsSchema = z.object({
  more: z.number(),
  newsletter: z.number(),
  notification: z.number(),
  linkedin: z.number(),
  receipt: z.number(),
  deck: z.number(),
  fyi: z.number(),
  unsorted: z.number(),
});

const inboxCardSchema = z.object({
  tag: z.string(),
  provider: z.enum(["google", "microsoft"]),
  since: z.number(),
  zone: z.string().optional(),
  // Only their unread mail was read (SXS3-7), kept so every tick redraws the same heading.
  unreadOnly: z.boolean().optional(),
  read: z.number(),
  notRead: z.number(),
  counts: countsSchema,
  rows: z.array(inboxRowSchema),
  /** The turn's own words, leading the card in its one message (MW1). */
  said: z.string().optional(),
});

const dealsCardSchema = z.object({
  tag: z.string(),
  quietDays: z.number(),
  openDeals: z.number(),
  rows: z.array(
    z.object({
      dealId: z.string(),
      name: z.string(),
      amount: z.string().optional(),
      lastTouch: z.string(),
      days: z.number().optional(),
      state: z.enum(["open", "done"]),
    })
  ),
  said: z.string().optional(),
});

/** The quiet deals card a row holds, read from what was kept, or undefined when it is not one. */
function readDealsCard(row: Pick<WorkCardRow, "card">): DealsCard | undefined {
  return dealsCardSchema.safeParse(row.card).data;
}

/** The inbox card a row holds, read from what was kept, or undefined when it is not one. */
export function readInboxCard(
  row: Pick<WorkCardRow, "card">
): InboxCard | undefined {
  return inboxCardSchema.safeParse(row.card).data;
}

async function placeOf(row: WorkCardRow) {
  const conversation = await readConversationForProactive(
    db,
    row.conversationId
  );
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const ref: ConversationRef = {
    channel: channel.data,
    conversationId: conversation.providerConversationId,
    deliveryHint: conversation.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(row.market)
    .channel.capabilities(ref, {
      market: row.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: row.subjectHash,
    })
    .catch(() => undefined);
  return { ref, capabilities };
}

/** The turn's own words a card was given to lead it (MW1), or none. */
const saidSchema = z.object({ said: z.string().optional() });

function drawnCard(row: WorkCardRow, now: number, buttons: boolean) {
  const expired = row.expiresAt.getTime() <= now;
  if (row.kind === "deals") {
    const card = readDealsCard(row);
    return card ? drawDealsCard(card, { now, buttons, expired }) : undefined;
  }
  const card = readInboxCard(row);
  return card ? drawInboxCard(card, { now, buttons, expired }) : undefined;
}

/** A card as it reads, led by the turn's words where it was given them (MW1). */
function drawn(row: WorkCardRow, now: number, buttons: boolean) {
  const render = drawnCard(row, now, buttons);
  const said = saidSchema.safeParse(row.card).data?.said?.trim() ?? "";
  if (render === undefined || said === "") return render;
  const text = `${said}\n\n${render.text}`;
  return { ...render, text, content: text };
}

/**
 * Brings a card's message up to date: sends it the first time, and changes it in place after.
 * "sent", "edited" or "unchanged" when it shows; "plain" where the channel cannot change a
 * message, so the caller says a tick in a line of its own.
 */
export async function showWorkCard(
  cardId: string,
  conversationId: string,
  tag: string,
  options: {
    readonly threadTo?: string | undefined;
    /**
     * The turn a tool shows this card in, as that turn's answer. Where one reply holds the card is
     * held back (`held`) and goes once the turn's closing words come, led by them, as its one
     * message, or alone as the turn settles (MW1). Elsewhere a card that went as a new message is
     * the turn's message (MG4); one changed in place is no new message, so it notes nothing.
     */
    readonly answers?:
      | { readonly turnKey: string; readonly tool: string }
      | undefined;
  } = {}
): Promise<
  "sent" | "edited" | "unchanged" | "plain" | "waiting" | "refused" | "held"
> {
  if (options.answers) {
    const row = await readWorkCard(conversationId, tag);
    if (row?.id === cardId && oneReplyIn(row.market)) {
      // A card this turn held already goes now, alone: one held card at a time.
      await showHeldCard(options.answers.turnKey);
      await noteOwnMessage(options.answers.turnKey, options.answers.tool, {
        as: "card",
        cardId,
        conversationId,
        tag,
        threadTo: options.threadTo,
      });
      return "held";
    }
  }
  const shown = await showWorkCardOnce(cardId, conversationId, tag, options);
  if (options.answers && (shown === "sent" || shown === "plain")) {
    await noteOwnMessage(options.answers.turnKey, options.answers.tool);
  }
  return shown;
}

async function showWorkCardOnce(
  cardId: string,
  conversationId: string,
  tag: string,
  options: { readonly threadTo?: string | undefined }
): Promise<"sent" | "edited" | "unchanged" | "plain" | "waiting" | "refused"> {
  const row = await readWorkCard(conversationId, tag);
  if (!row || row.id !== cardId) return "refused";
  const place = await placeOf(row);
  if (!place?.capabilities) return "refused";
  const buttons = place.capabilities.buttons.callback !== "none";
  // A card with nothing to tick off ("Nothing needs you") goes once as a plain message: a living
  // message that starts settled is never sent, and this one still has to be said.
  const first = drawn(row, Date.now(), buttons);
  const sentAs = (key: string) =>
    outboundByKey(db, { conversationId: row.conversationId, key });
  const neverShown =
    first?.settled === true &&
    (await sentAs(`work:${row.id}:first`)) === undefined &&
    // The living message's own key (`agent/lib/messaging/living.ts`), once it has gone.
    (await sentAs(`living:work:${row.id}`)) === undefined;
  if (!editsInPlace(place.capabilities) || neverShown) {
    const render = first;
    if (!render) return "refused";
    const sent = await sendOwed({
      conversationId: row.conversationId,
      conversation: place.ref,
      market: row.market,
      subjectHash: row.subjectHash,
      key: `work:${row.id}:first`,
      body: render.text,
      bubbles: [render.text],
      buttons: render.buttons,
      threadTo: options.threadTo,
    });
    return sent === "landed" ? "plain" : "refused";
  }
  const result = await showLiving({
    target: {
      conversationId: row.conversationId,
      conversation: place.ref,
      market: row.market,
      subjectHash: row.subjectHash,
      kind: "work",
      subjectId: row.id,
    },
    capabilities: place.capabilities,
    mayStart: true,
    threadTo: options.threadTo,
    async render() {
      const fresh = (await readWorkCard(conversationId, tag)) ?? row;
      return drawn(fresh, Date.now(), buttons);
    },
  });
  if (result === "sent" || result === "edited" || result === "unchanged") {
    return result;
  }
  // The channel's gap between edits, or another replica holding it: worth one more try.
  return result === "waiting" || result === "busy" ? "waiting" : "refused";
}

type HeldCard = Extract<OwnMessageHow, { readonly as: "card" }>;

/** A held card shown, waiting out the channel's gap between edits a few times (as a tick does). */
async function showCardNow(how: HeldCard) {
  let shown: Awaited<ReturnType<typeof showWorkCardOnce>> = "waiting";
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the gap the last one met. */
  for (
    let attempt = 0;
    attempt < tickTries && shown === "waiting";
    attempt += 1
  ) {
    if (attempt > 0) await pause(tickRetryMs);
    shown = await showWorkCardOnce(how.cardId, how.conversationId, how.tag, {
      threadTo: how.threadTo,
    }).catch((cause: unknown) => {
      logFailure("work card", cause);
      return "refused" as const;
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return shown;
}

/**
 * The card a turn's tool held for its closing words, sent alone (MW1): as the turn settles with no
 * words to lead it, or before another card of the same turn is held. Whether it is out now.
 */
export async function showHeldCard(turnKey: string) {
  const row = await readConversationTurn(db, turnKey).catch(() => undefined);
  const how = ownMessageOf(row?.tags);
  if (how?.as !== "card" || !ownCardWaiting(row?.tags)) return false;
  const shown = await showCardNow(how);
  if (shown === "refused" || shown === "waiting") return false;
  await noteOwnCardShown(turnKey, how.cardId);
  return true;
}

/**
 * A turn's closing words as the lead of the card its tool held (MW1), so card and words are one
 * message: kept on the card, so they stay through every tick, and the card sent or changed in
 * place. False where they cannot join it (too long for one message, a card already out on a
 * channel that cannot change it, or a card that cannot be read), and the caller sends them.
 */
export async function cardWithWords(
  turnKey: string,
  how: HeldCard,
  words: string,
  shownAlready: boolean
) {
  const said = words.trim();
  const held = await readWorkCard(how.conversationId, how.tag).catch(
    () => undefined
  );
  if (!held || held.id !== how.cardId) return false;
  const before = saidSchema.safeParse(held.card).data?.said?.trim() ?? "";
  const next = [before, said].filter((part) => part !== "").join("\n\n");
  const card = z.record(z.string(), z.unknown()).safeParse(held.card).data;
  if (!card) return false;
  const ahead = drawn(
    { ...held, card: { ...card, said: next } },
    Date.now(),
    true
  );
  if (!ahead || ahead.text.length > oneReply.messageChars) return false;
  if (said !== "") {
    const saved = await changeWorkCard(held.id, (row) => {
      const current = z
        .record(z.string(), z.unknown())
        .safeParse(row.card).data;
      return current ? { ...current, said: next } : undefined;
    }).catch((cause: unknown) => {
      logFailure("work card words", cause);
      return undefined;
    });
    if (!saved) return false;
  }
  const shown = await showCardNow(how);
  // A card already out changes in place, or it cannot carry them; a held one goes now with them.
  const joined = shownAlready
    ? shown === "edited" || shown === "unchanged"
    : shown !== "refused" && shown !== "waiting";
  if (!shownAlready && joined) await noteOwnCardShown(turnKey, how.cardId);
  return joined;
}

/** How long a tick waits for the channel's gap between edits before trying again. */
const tickRetryMs = 1200;
const tickTries = 4;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A row of a card ticked off by code, and the card redrawn. False when it was not open. */
export async function tickCardRow(
  row: WorkCardRow,
  number: number,
  state: InboxRowState,
  tick?: string
) {
  const saved = await changeWorkCard(row.id, (held) => {
    if (row.kind === "deals") {
      const card = readDealsCard(held);
      if (card?.rows[number - 1]?.state !== "open") return undefined;
      return {
        ...card,
        rows: card.rows.map((each, index) =>
          index === number - 1
            ? Object.assign({}, each, { state: "done" })
            : each
        ),
      } satisfies DealsCard;
    }
    const card = readInboxCard(held);
    return card ? withRow(card, number, state, tick) : undefined;
  });
  if (!saved) return false;
  // A tap can land inside the channel's gap between edits (Telegram's 3 s), and nothing else
  // would show this tick later, so it waits out the gap a few times before leaving it.
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the gap the last one met. */
  for (let attempt = 0; attempt < tickTries; attempt += 1) {
    const shown = await showWorkCard(row.id, row.conversationId, row.tag).catch(
      (cause: unknown) => {
        logFailure("work card", cause);
        return "refused" as const;
      }
    );
    if (shown === "plain") return "plain";
    if (shown !== "waiting") return true;
    await pause(tickRetryMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return true;
}

/** When a plain reminder from the card goes: 9 am on their next working morning, on their clock. */
export function remindAt(now: number, zone: string | undefined) {
  const day = 86_400_000;
  const hour = 3_600_000;
  const at = (offset: number) => {
    const target = new Date(now + offset * day);
    const local = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    }).formatToParts(target);
    const part = (type: string) =>
      local.find((piece) => piece.type === type)?.value ?? "";
    const wall = Date.UTC(
      Number(part("year")),
      Number(part("month")) - 1,
      Number(part("day")),
      9
    );
    // The zone's own offset at that wall time, so 9 am is 9 am where they are.
    const offsetAt = (instant: number) => {
      const seen = new Intl.DateTimeFormat("en-CA", {
        timeZone: zone ?? "UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(instant);
      const get = (type: string) =>
        Number(seen.find((piece) => piece.type === type)?.value ?? "0");
      return (
        Date.UTC(
          get("year"),
          get("month") - 1,
          get("day"),
          get("hour"),
          get("minute")
        ) - instant
      );
    };
    const instant = wall - offsetAt(wall);
    return { instant, weekday: part("weekday") };
  };
  for (let offset = 0; offset < 8; offset += 1) {
    const next = at(offset);
    if (next.instant - now < hour) continue;
    if (next.weekday === "Sat" || next.weekday === "Sun") continue;
    return next.instant;
  }
  return now + day;
}

async function zoneOf(conversationId: string) {
  const facts = await zoneFactsOf(db, conversationId).catch(() => undefined);
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

async function say(
  row: WorkCardRow,
  ref: ConversationRef,
  key: string,
  text: string
) {
  await sendOwed({
    conversationId: row.conversationId,
    conversation: ref,
    market: row.market,
    subjectHash: row.subjectHash,
    key,
    body: text,
    bubbles: [text],
  });
}

/** Archive one row's thread on their own account, from a tap. */
async function archiveRow(row: WorkCardRow, card: InboxCard, number: number) {
  const target = card.rows[number - 1];
  if (!target) return "gone" as const;
  try {
    await onConnectedAccount({
      userId: row.userId,
      provider: card.provider,
      stack: productionComposition.stackFor(row.market),
      ability: "mail.organize",
      ctl: () => ({
        market: row.market,
        signal: AbortSignal.timeout(15_000),
        correlationHash: row.subjectHash,
      }),
      // Their own tap waits on it, never background work (OLK18).
      asked: () => Promise.resolve(true),
      execute: (stack, access, ctl) =>
        stack.mail.organize(
          { access, messageIds: target.messageIds, action: "archive" },
          ctl
        ),
    });
    return "archived" as const;
  } catch (cause) {
    // Without the ability to archive, their words go on, and the model asks for it.
    if (cause instanceof Error && cause.name === "ConnectionNeededError") {
      return "needs_ability" as const;
    }
    logFailure("inbox archive", cause);
    // Its answer lost, it may have archived (ONP10): never said as nothing changed.
    return outcomeUnknown(cause) ? ("unclear" as const) : ("failed" as const);
  }
}

/**
 * A plain reminder from a tap, at 9 am on their next working morning: to reply where a person wrote
 * the row, and to check it where nobody can be answered (`remindWords`, SXS3-15).
 */
async function remindRow(row: WorkCardRow, card: InboxCard, number: number) {
  const target = card.rows[number - 1];
  if (!target) return undefined;
  const words = remindWords(target);
  const zone = card.zone ?? (await zoneOf(row.conversationId));
  const at = remindAt(Date.now(), zone);
  const conversation = await readConversationForProactive(
    db,
    row.conversationId
  );
  const channel = z
    .enum(scheduleConversationChannels)
    .exclude(["eve"])
    .safeParse(conversation?.channel);
  if (!channel.success) return undefined;
  const job = await createScheduledAgentJob(
    { userId: row.scopeUserId, workspaceId: row.workspaceId },
    {
      conversationChannel: channel.data,
      conversationId: row.conversationId,
      market: row.market,
      missedRunPolicy: "run_latest",
      // Whom and what about, as the card's row keeps them: the record's words (PRG239); to reply where
      // a person wrote the row, and to check it where nobody can be answered (SXS3-15, PRG297).
      prompt: rowReminderTask({
        who: framedFromRecord(target.who),
        subject: framedFromRecord(target.subject),
        reply: words.reply,
        count: words.count,
      }),
      prompts: await promptsFor({ market: row.market }),
      say: words.say,
      timeNamed: false,
      timing: { kind: "once", at: new Date(at).toISOString() },
    }
  );
  armReminder(job);
  return zone === undefined
    ? new Date(at).toISOString().slice(0, 16)
    : shownIn(at, zone);
}

/**
 * A tap on a work card's button. "handled" when code did it, `words` when it goes on as what the
 * button says in full, and undefined when the tap is not one of ours. Only the card's own person
 * can act on it, and only on a row still open.
 */
export async function passDeskTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | { readonly words: string } | undefined> {
  const { event } = input;
  const key = readInboxKey(event.optionId);
  if (!key) return undefined;
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return "handled";
  const row = await readWorkCard(conversationId, key.tag);
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!row || !identity || identity.userId !== row.userId) return "handled";
  const ref = event.conversation;
  if (row.expiresAt.getTime() <= Date.now()) {
    await say(
      row,
      ref,
      `work-tap:${event.eventId}`,
      'That card has run out. Say "what needs me?" for a fresh one.'
    );
    return "handled";
  }
  if (row.kind === "deals") {
    const deal = readDealsCard(row)?.rows[key.row - 1];
    if (deal?.state !== "open") return "handled";
    return {
      words: tapWords(
        `Draft a nudge for deal ${deal.dealId}, row ${String(key.row)} on the quiet deals card.`,
        "quiet deals card",
        [`"${deal.name}"`]
      ),
    };
  }
  const card = readInboxCard(row);
  const target = card?.rows[key.row - 1];
  if (!card || !target) return "handled";
  if (target.state !== "open") return "handled";
  if (key.action === "draft") {
    // Who wrote and what they wrote it about are theirs, on a note line of their own (A2B8).
    return {
      words: tapWords(
        `Draft a reply to row ${String(key.row)} on my inbox card.`,
        "inbox card",
        [target.who, `"${target.subject}"`]
      ),
    };
  }
  if (key.action === "archive") {
    const done = await archiveRow(row, card, key.row);
    if (done === "needs_ability") {
      return {
        words: tapWords(
          `Archive row ${String(key.row)} on my inbox card.`,
          "inbox card",
          [target.who, `"${target.subject}"`]
        ),
      };
    }
    // The row stays open either way, so only their own next tap archives it; nothing of ours does.
    if (done === "unclear") {
      await say(
        row,
        ref,
        `work-tap:${event.eventId}`,
        "I couldn't tell whether that archived, so it may have. Check your archive first: I won't archive it again unless you tap Archive."
      );
      return "handled";
    }
    if (done !== "archived") {
      await say(
        row,
        ref,
        `work-tap:${event.eventId}`,
        "That didn't archive, and nothing changed. Try again in a moment."
      );
      return "handled";
    }
    const ticked = await tickCardRow(row, key.row, "archived");
    if (ticked === "plain") {
      await say(
        row,
        ref,
        `work-tap:${event.eventId}`,
        `Archived ${String(key.row)}.`
      );
    }
    return "handled";
  }
  const when = await remindRow(row, card, key.row).catch((cause: unknown) => {
    logFailure("inbox remind", cause);
    return undefined;
  });
  if (when === undefined) {
    await say(
      row,
      ref,
      `work-tap:${event.eventId}`,
      "That reminder didn't set, and nothing changed. Say when you'd like it."
    );
    return "handled";
  }
  const ticked = await tickCardRow(row, key.row, "reminded", when);
  if (ticked === "plain") {
    await say(
      row,
      ref,
      `work-tap:${event.eventId}`,
      `I'll remind you ${when}.`
    );
  }
  return "handled";
}
