/**
 * The pinned Now board (decisions BD1 and BD2, bet B2): one living message at the top of a direct
 * chat that lists every errand we carry for them, drawn from 7A's errands (`errandsOf`, the one read
 * the door and the note share), changed in place within 30 s of a change, rebuilt each morning at 8
 * where they are with today's calendar and what long errands did since yesterday, and taken down when
 * they say so. It goes up by itself once two or more errands are open at once, or whenever they ask
 * for it. Its buttons are 7A's errand keys, read at 7A's door with no model, and its own [Hide board].
 *
 * Only where a channel pins a message (Telegram's private chats): there the pinned bar shows its
 * first line. iMessage, which pins nothing, gets it when asked, as a card edited for its 15 minutes.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import { countsTowardBoard, openErrands } from "@core/errands/model";
import { shortJob } from "@config/settings";
import {
  boardItemsOf,
  boardMessage,
  boardWordsIn,
  isBoardHideKey,
  isTodayIn,
  localDay,
  localHour,
} from "@core/living/board";
import type { BoardView } from "@core/living/board";
import type { CalendarEvent } from "@core/ports/calendar";
import type {
  ChannelEvent,
  ConversationCapabilities,
  ConversationRef,
  InboundMessage,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { scanForCards } from "@core/safety/card-guard";
import { senderIsProven } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  boardConversations,
  boardStateOf,
  boardSubject,
  claimMorningBoard,
  deleteOldSendHolds,
  resetBoard,
  setBoardHidden,
  setBoardPinned,
} from "@db/services/board";
import { readLiving } from "@db/services/living";
import {
  findChannelIdentity,
  readConversationActivity,
} from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  proactiveKeyPrefix,
  readConversationForProactive,
} from "@db/services/proactive";
import { conversationIdFor } from "@db/services/tasks";
import type { ChannelDoor } from "@compose/door";
import { onGoogleAccount } from "../google-workspace/client";
import { errandsOf } from "../errands/views";
import { sinceYesterdayLines } from "../errands/digest";
import { senderMayAnswer } from "../channel-signals";
import { sendOwed } from "./delivery";
import { adoptLiving, showLiving } from "./living";
import { oneReplyIn } from "./one-reply";
import { reachPerson } from "./proactive";
import type { LivingResult } from "./living";
import { subjectHash } from "./subject";
import { logFailure, traceMetric } from "./trace";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** Two or more long jobs running at once is when a board earns its place unasked (BD1, QM1). */
const startsWithOpen = 2;
/** A board stays this long after it went up, so one they asked for is there to read (QM1). */
const boardLingersMs = 5 * 60_000;
/** It goes up unasked only once the chat has been quiet this long, so it never cuts in. */
const quietBeforeStartMs = 20_000;
/** The morning board is drawn at this hour where they are (BD2, A-13). */
const morningHour = 8;
/** How long today's calendar may take to read before the morning board goes without it. */
const calendarReadMs = 8000;
/** Boards one sweep looks at, at most. */
const sweepLimit = 500;
/** In-process: a board asked to be brought up to date waits this long for more news. */
const soonMs = 3000;

type Why = "auto" | "asked" | "morning";

interface Where {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly userId: string;
  readonly subject: string;
  readonly channel: string;
  readonly zone: string | undefined;
  readonly capabilities: ConversationCapabilities;
}

function controlFor(where: Pick<Where, "market" | "subject">): Ctl {
  return {
    market: where.market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: where.subject,
  };
}

/** Pinned on a channel that pins; a card asked for where one does not; nowhere else. */
function boardFits(capabilities: ConversationCapabilities) {
  if (capabilities.pin === "native") return "pinned" as const;
  return capabilities.edit.support === "native" &&
    capabilities.typing.out === "native"
    ? ("asked" as const)
    : undefined;
}

/** How long a chat's capabilities are kept between sweeps: a chat's kind does not change. */
const capabilitiesKeptMs = 10 * 60_000;
/** Kept for the most chats a sweep reads, and no more. */
const capabilitiesKeptFor = sweepLimit;

/**
 * Each chat's capabilities as last read, so the sweep (three passes a minute) asks the channel once
 * in ten minutes and not every 20 seconds: each ask went through the gate as a named exception, and
 * with no trace wrote a ledger row each time, about 8,800 a day for two chats (2026-11-30). Only
 * what a chat can do is kept, nothing anyone said; and every send the board makes still goes
 * through the gate, so a kill reaches it on the next call whatever is kept here.
 */
const knownCapabilities = new Map<
  string,
  { readonly at: number; readonly capabilities: ConversationCapabilities }
>();

async function capabilitiesOf(
  market: string,
  conversation: ConversationRef,
  subject: string,
  now: number
) {
  const key = [
    market,
    conversation.channel,
    conversation.conversationId,
    conversation.deliveryHint ?? "",
  ].join(":");
  const kept = knownCapabilities.get(key);
  if (kept && now - kept.at >= 0 && now - kept.at < capabilitiesKeptMs) {
    return kept.capabilities;
  }
  const capabilities = await productionComposition
    .stackFor(market)
    .channel.capabilities(conversation, {
      market,
      signal: AbortSignal.timeout(5000),
      correlationHash: subject,
    })
    .catch(() => undefined);
  if (capabilities === undefined) {
    knownCapabilities.delete(key);
    return undefined;
  }
  if (knownCapabilities.size >= capabilitiesKeptFor) knownCapabilities.clear();
  knownCapabilities.set(key, { at: now, capabilities });
  return capabilities;
}

async function whereOf(conversationId: string, now: number) {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, row.market)?.features.nowBoard !== true) {
    return undefined;
  }
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const subject = subjectHash(channel.data, row.externalId);
  const capabilities = await capabilitiesOf(
    row.market,
    conversation,
    subject,
    now
  );
  if (!capabilities) return undefined;
  return {
    conversationId,
    conversation,
    market: row.market,
    userId: row.userId,
    subject,
    channel: row.channel,
    zone: personZone(row, now).zone,
    capabilities,
  } satisfies Where;
}

/** Today's meetings, for the morning's board only, read through their own grant. */
async function todaysCalendar(where: Where, now: number) {
  const stack = productionComposition.stackFor(where.market);
  const ctl = () => ({
    market: where.market,
    signal: AbortSignal.timeout(calendarReadMs),
    correlationHash: where.subject,
  });
  try {
    if (!(await stack.available("calendar", ctl()))) return [];
    const events: readonly CalendarEvent[] = await onGoogleAccount({
      userId: where.userId,
      stack,
      ability: "calendar.read",
      ctl,
      execute: (gated, access, callCtl) =>
        gated.calendar.listEvents(
          {
            access,
            calendarId: "primary",
            timeMin: new Date(now).toISOString(),
            timeMax: new Date(now + 16 * 60 * 60_000).toISOString(),
            maxResults: 25,
          },
          callCtl
        ),
    });
    return events.flatMap((event) => {
      const at = Date.parse(event.start);
      // An all-day event has a date and no time, and a cancelled one is not on their day.
      if (
        Number.isNaN(at) ||
        !event.start.includes("T") ||
        event.status === "cancelled" ||
        !isTodayIn(at, now, where.zone)
      ) {
        return [];
      }
      // Whoever made the event wrote its title: it is shown, never read as an instruction.
      const title = scanForCards(event.summary).scrubbed.slice(0, 80);
      return title.trim() === "" ? [] : [{ at, title }];
    });
  } catch (cause) {
    logFailure("board calendar", cause);
    return [];
  }
}

/**
 * Brings their board up to date from their rows: draws it the first time it is due, changes it in
 * place after, and pins what it sends where the channel pins. `auto` sends it only once two or more
 * errands are open; `asked` sends it now, at the bottom; `morning` rebuilds it with today's calendar.
 */
export async function refreshBoard(
  conversationId: string,
  options: { readonly why?: Why; readonly now?: number } = {}
): Promise<LivingResult | "off"> {
  const now = options.now ?? Date.now();
  const why = options.why ?? "auto";
  const where = await whereOf(conversationId, now);
  if (!where) return "off";
  const fits = boardFits(where.capabilities);
  if (fits === undefined) return "off";
  const state = await boardStateOf(db, conversationId);
  if (state?.hidden === true && why !== "asked") return "off";
  const errands = await errandsOf(
    {
      conversationId,
      userId: where.userId,
      channel: where.channel,
      market: where.market,
      subjectHash: where.subject,
    },
    { now }
  );
  const open = openErrands(errands);
  const before = await readLiving(db, {
    conversationId,
    kind: "board",
    subjectId: boardSubject,
  });
  // On their screen now: a row on a message. One taken down keeps its row with no message.
  const showing =
    before?.status === "live" && before.providerMessageId !== null;
  // Only long work running now counts (QM1): reminders, watches and routines waiting for their time
  // never put a board up, and once nothing long is running it goes, after a board they asked for
  // has had its moment on screen (S09: a pinned board after a plain reminder).
  const running = countsTowardBoard(open, now, shortJob.boardCountsJobAfterMs);
  if (
    showing &&
    why !== "asked" &&
    running === 0 &&
    now - (before.sentAt?.getTime() ?? 0) >= boardLingersMs
  ) {
    await takeDown(where, false);
    return "off";
  }
  // A card where nothing pins goes up only when asked, and an unasked board only past the bar,
  // once the chat has been quiet a moment so it never lands between their words and our answer.
  if (!showing && why !== "asked") {
    // A job counts toward it only once it has run past a short job's time (FRS2): a quick job
    // plus a reminder put "Now: ..." in the middle of the cofounder's answer. Where one reply
    // holds, a board goes up only when they ask what is running (ONR10).
    if (
      fits === "asked" ||
      running < startsWithOpen ||
      oneReplyIn(where.market)
    ) {
      return "off";
    }
    const activity = await readConversationActivity(db, {
      channel: where.channel,
      providerConversationId: where.conversation.conversationId,
      now,
    }).catch(() => undefined);
    if (
      activity?.turnOpen === true ||
      now - (activity?.lastOutboundAt ?? 0) < quietBeforeStartMs
    ) {
      return "waiting";
    }
  }
  const { plane } = await productionComposition.source.effective();
  const view: BoardView = {
    items: boardItemsOf(errands, now, where.zone),
    zone: where.zone,
    today: why === "morning" ? await todaysCalendar(where, now) : undefined,
    // What errands that last days did since yesterday, from chains and watches (CH10).
    digest:
      why === "morning"
        ? await sinceYesterdayLines({
            conversationId,
            channel: where.channel,
            errands,
            copy: plane.copy.errands,
            now,
          }).catch((cause: unknown) => {
            logFailure("board digest", cause);
            return undefined;
          })
        : undefined,
  };
  const drawn = boardMessage(view, now, plane.copy.board, {
    buttons: where.capabilities.buttons.callback !== "none",
    heading: fits === "pinned" ? "pinned" : "today",
  });
  const result = await showLiving({
    target: {
      conversationId,
      conversation: where.conversation,
      market: where.market,
      subjectHash: where.subject,
      kind: "board",
      subjectId: boardSubject,
      stays: true,
      quiet: why !== "asked",
    },
    capabilities: where.capabilities,
    mayStart: true,
    now,
    render: () =>
      Promise.resolve({
        text: drawn.text,
        content: drawn.content,
        buttons: drawn.buttons,
        settled: false,
        movedText: plane.copy.board.moved,
      }),
  });
  if (result === "sent" && fits === "pinned") {
    await pinTheBoard(where, before?.providerMessageId ?? undefined);
  }
  traceMetric("board.drawn", 1, {
    channel: where.channel,
    trigger: why,
    outcome: result,
  });
  return result;
}

/** The board's new message goes to the top; the one it replaced comes down. */
async function pinTheBoard(where: Where, earlierId: string | undefined) {
  const row = await readLiving(db, {
    conversationId: where.conversationId,
    kind: "board",
    subjectId: boardSubject,
  });
  const messageId = row?.providerMessageId;
  if (!row || messageId === null || messageId === undefined) return;
  const channel = productionComposition.stackFor(where.market).channel;
  const ctl = controlFor(where);
  if (earlierId !== undefined && earlierId !== messageId) {
    await channel
      .unpin?.({ conversation: where.conversation, messageId: earlierId }, ctl)
      .catch((cause: unknown) => {
        logFailure("board unpin", cause);
      });
  }
  const pinned = await channel
    .pin?.({ conversation: where.conversation, messageId }, ctl)
    .catch((cause: unknown) => {
      logFailure("board pin", cause);
      return undefined;
    });
  if (pinned?.mode === "native") {
    await setBoardPinned(db, { id: row.id, pinned: true });
  }
}

/**
 * The board comes down (BD1): unpinned, its message taken back where the channel lets us (Telegram,
 * within 48 hours), and nothing draws it again until they ask. `hidden` says whether they asked it
 * gone, or it only came down because nothing was left to show.
 */
async function takeDown(where: Where, hidden: boolean) {
  const row = await readLiving(db, {
    conversationId: where.conversationId,
    kind: "board",
    subjectId: boardSubject,
  });
  const channel = productionComposition.stackFor(where.market).channel;
  const ctl = controlFor(where);
  const messageId = row?.providerMessageId;
  if (messageId !== null && messageId !== undefined) {
    const message = { conversation: where.conversation, messageId };
    await channel.unpin?.(message, ctl).catch(() => undefined);
    const gone = await channel
      .unsendMany?.(where.conversation, [messageId], ctl)
      .catch(() => undefined);
    if ((gone?.unsent ?? 0) === 0) {
      // Past the window it cannot be taken back, so it stops looking alive.
      const { plane } = await productionComposition.source.effective();
      await channel
        .edit(message, plane.copy.board.moved, ctl)
        .catch(() => undefined);
    }
  }
  await resetBoard(db, {
    conversationId: where.conversationId,
    now: Date.now(),
  });
  if (hidden) {
    await setBoardHidden(db, {
      conversationId: where.conversationId,
      hidden: true,
      now: Date.now(),
    });
  }
}

/**
 * The board as an answer, sent now at the bottom where they are looking (I-07, I-08), the old one
 * taken down first: for "show the board", and for 7A's door when they ask "status", with no model.
 * Off, or where no board fits, false, and whoever asked answers in lines as before.
 */
async function boardAsAnswer(conversationId: string) {
  const now = Date.now();
  const where = await whereOf(conversationId, now);
  if (!where || boardFits(where.capabilities) === undefined) return false;
  await setBoardHidden(db, { conversationId, hidden: false, now });
  await takeDown(where, false);
  const result = await refreshBoard(conversationId, { why: "asked", now });
  return result === "sent";
}

/**
 * "show the board" or "board" brings it up now, at the bottom and pinned, and "hide the board" takes
 * it down, read with no model from the person the chat is for (rule 3: words, a button, and the
 * pinned bar's own tap). Anything else is left for the next reader.
 */
export async function passBoardWords(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage;
}): Promise<(() => Promise<void>) | undefined> {
  const { door, event } = input;
  if (
    event.forwarded === true ||
    event.attachments.length > 0 ||
    event.shared
  ) {
    return undefined;
  }
  const asked = boardWordsIn(event.text);
  if (!asked) return undefined;
  const proven = await provenOwnerOf(door, event);
  if (!proven) return undefined;
  const now = Date.now();
  const where = await whereOf(proven.conversationId, now);
  if (!where || boardFits(where.capabilities) === undefined) return undefined;
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return () => Promise.resolve();
  }
  return async () => {
    if (asked === "hide") {
      await takeDown(where, true);
      const { plane } = await productionComposition.source.effective();
      await sendOwed({
        conversationId: where.conversationId,
        conversation: where.conversation,
        market: where.market,
        subjectHash: where.subject,
        key: `board-words:${event.eventId}`,
        body: plane.copy.board.hidden,
        bubbles: [plane.copy.board.hidden],
      });
      return;
    }
    // Asked for, it goes at the bottom where they are looking: the old one comes down first.
    await boardAsAnswer(where.conversationId);
  };
}

/** [Hide board], tapped: the same as saying it. Every other board button is 7A's errand key. */
export async function passBoardTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  if (!isBoardHideKey(event.optionId)) return "not_ours";
  const proven = await provenOwnerOf(door, event);
  if (!proven) return "not_ours";
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return "handled";
  }
  const where = await whereOf(proven.conversationId, Date.now());
  if (!where) return "handled";
  await takeDown(where, true);
  const { plane } = await productionComposition.source.effective();
  await sendOwed({
    conversationId: where.conversationId,
    conversation: where.conversation,
    market: where.market,
    subjectHash: where.subject,
    key: `board-tap:${event.eventId}`,
    body: plane.copy.board.hidden,
    bubbles: [plane.copy.board.hidden],
  });
  return "handled";
}

/**
 * The person this chat is for, on a way of reaching them that proves it, still served here: who may
 * work the board, the undo and a reaction's shortcut with no model. Anyone else is left to the next
 * reader.
 */
export async function provenOwnerOf(
  door: ChannelDoor,
  event:
    | InboundMessage
    | ChoiceEvent
    | Extract<ChannelEvent, { readonly type: "reaction.in" }>
) {
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return undefined;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return undefined;
  const { plane } = await productionComposition.source.effective();
  if (
    event.transport === undefined ||
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone:
        ("verifiedPhone" in event ? event.verifiedPhone : undefined) ??
        identity.phoneE164 ??
        undefined,
    })
  ) {
    return undefined;
  }
  const row = await readConversationForProactive(db, conversationId);
  if (!row || row.userId !== identity.userId) return undefined;
  const subject = subjectHash(channel, event.senderId);
  if (!(await senderMayAnswer(door, row.market, channel, subject))) {
    return undefined;
  }
  return {
    conversationId,
    market: row.market,
    userId: row.userId,
    subjectHash: subject,
  };
}

// Bringing boards up to date ------------------------------------------------------------------------

/** Boards this process was told have news, each brought up to date once their news settles. */
const soon = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Something about their errands changed here: their board catches up within a few seconds, and the
 * sweep stands behind it for whatever happened on another replica. Nothing waits on it.
 */
export function boardSoon(conversationId: string) {
  if (soon.has(conversationId)) return;
  const timer = setTimeout(() => {
    soon.delete(conversationId);
    void refreshBoard(conversationId).catch((cause: unknown) => {
      logFailure("board", cause);
    });
  }, soonMs);
  timer.unref();
  soon.set(conversationId, timer);
}

/**
 * Every board brought up to date, and each one's morning edition once a day at 8 where they are
 * (BD2): drawn again with today's calendar, or taken down quietly when nothing is left to show.
 */
export async function sweepBoards(now = Date.now()) {
  // A send held for its undo has gone or been taken back within the day: its row goes (BD3).
  await deleteOldSendHolds(db, now).catch((cause: unknown) => {
    logFailure("send holds", cause);
  });
  const rows = await boardConversations(db, { now, limit: sweepLimit });
  let drawn = 0;
  let mornings = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One board at a time, each on the chat's own pace. */
  for (const { conversationId } of rows) {
    try {
      const where = await whereOf(conversationId, now);
      const fits = where ? boardFits(where.capabilities) : undefined;
      if (!where || fits === undefined) continue;
      const day = localDay(now, where.zone);
      // Where nothing pins (iMessage), the morning's "Today" card is the board (BD2).
      if (fits === "asked") {
        if (
          where.zone !== undefined &&
          localHour(now, where.zone) >= morningHour &&
          (await boardStateOf(db, conversationId))?.hidden !== true &&
          (await claimMorningBoard(db, { conversationId, day, now }))
        ) {
          if (await todayCard(where, day, now)) mornings += 1;
        } else {
          // Changed in place while it can be, within the channel's own limits.
          const shown = await readLiving(db, {
            conversationId,
            kind: "board",
            subjectId: boardSubject,
          });
          if (shown?.status === "live" && shown.providerMessageId !== null) {
            await refreshBoard(conversationId, { why: "auto", now });
          }
        }
        continue;
      }
      const board = await readLiving(db, {
        conversationId,
        kind: "board",
        subjectId: boardSubject,
      });
      const morning =
        where.zone !== undefined &&
        localHour(now, where.zone) >= morningHour &&
        (await boardStateOf(db, conversationId))?.morningOn !== day &&
        board?.status === "live" &&
        board.providerMessageId !== null;
      if (
        morning &&
        (await claimMorningBoard(db, { conversationId, day, now }))
      ) {
        mornings += 1;
        const errands = await errandsOf(
          {
            conversationId,
            userId: where.userId,
            channel: where.channel,
            market: where.market,
            subjectHash: where.subject,
          },
          { now }
        );
        const today = await todaysCalendar(where, now);
        if (openErrands(errands).length === 0 && today.length === 0) {
          await takeDown(where, false);
          continue;
        }
        await refreshBoard(conversationId, { why: "morning", now });
        continue;
      }
      const result = await refreshBoard(conversationId, { why: "auto", now });
      if (result === "sent" || result === "edited") drawn += 1;
    } catch (cause) {
      logFailure("board sweep", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { boards: rows.length, drawn, mornings };
}

/**
 * iMessage's morning "Today" card (BD2, the master plan's 7B): what is open and today's calendar, as
 * one message through the proactive gate (quiet hours, their say on being messaged first, the day's
 * cap), and then the board's living message, edited for Linq's 15 minutes. Nothing open and nothing
 * on the calendar is no card.
 */
async function todayCard(where: Where, day: string, now: number) {
  const errands = await errandsOf(
    {
      conversationId: where.conversationId,
      userId: where.userId,
      channel: where.channel,
      market: where.market,
      subjectHash: where.subject,
    },
    { now }
  );
  const today = await todaysCalendar(where, now);
  if (openErrands(errands).length === 0 && today.length === 0) return false;
  const { plane } = await productionComposition.source.effective();
  const drawn = boardMessage(
    { items: boardItemsOf(errands, now, where.zone), zone: where.zone, today },
    now,
    plane.copy.board,
    { buttons: false, heading: "today" }
  );
  const key = `board:today:${day}`;
  const reached = await reachPerson({
    kind: "report",
    conversationId: where.conversationId,
    key,
    text: drawn.text,
    askedForThisTime: false,
    whole: true,
  });
  if (!("outcome" in reached) || reached.outcome !== "sent") return false;
  await resetBoard(db, { conversationId: where.conversationId, now });
  return adoptLiving({
    target: {
      conversationId: where.conversationId,
      conversation: where.conversation,
      kind: "board",
      subjectId: boardSubject,
    },
    key: `${proactiveKeyPrefix}${key}`,
    content: drawn.content,
    text: drawn.text,
    now,
  });
}
