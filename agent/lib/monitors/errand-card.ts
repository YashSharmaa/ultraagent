/**
 * An errand's case card in the chat (er-r4, EC1; plan round 4, critic high 2): one living message
 * per errand watch, drawn every time from the watch's row (`drawErrandCard`), never a record of its
 * own. It lives only where a channel changes a message in place with no window and no count
 * (Telegram): there it first goes, quietly, right after the errand's first message that notifies,
 * and every change after, the quiet ones too, changes it in place; it goes again at the bottom only
 * beside a message that notifies, never by itself. Where a message can be changed only for a while
 * or a few times (Linq: 15 minutes, 5 edits), or not at all (WhatsApp, the RCS and SMS fallbacks),
 * there is no card: each change that notifies is its own short line, and the quiet ones ride the
 * next line as one rider (`errandRider`). The quiet readings a card shows are marked shown on the
 * watch's log, so no rider says them again. Never throws: a card that could not be drawn now is drawn
 * by the next change.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type {
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import { drawErrandCard } from "@core/monitors/case-card";
import type { ErrandWatchTarget } from "@core/monitors/errand";
import type { MonitorCopy } from "@core/monitors/model";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { readLiving } from "@db/services/living";
import { mergeErrandWatchLook, monitorById } from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import { showLiving } from "../messaging/living";
import type { LivingResult } from "../messaging/living";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";

/** Where an errand's card goes, and whether one lives there at all. */
export interface ErrandCardPlace {
  readonly conversation: ConversationRef;
  readonly capabilities: ConversationCapabilities;
  readonly subject: string;
  readonly zone: string;
}

/**
 * Whether a channel keeps a case card: it changes a message in place with no window and no count
 * of edits (EC1). Linq's 15 minutes and 5 edits cannot hold a card for a days-long errand.
 */
function keepsErrandCard(capabilities: ConversationCapabilities) {
  const { edit } = capabilities;
  return (
    edit.support === "native" &&
    edit.windowMs === undefined &&
    edit.maxEdits === undefined
  );
}

function errandTargetOf(monitor: Monitor): ErrandWatchTarget | undefined {
  return monitor.target.kind === "reply" && monitor.target.errand !== undefined
    ? { ...monitor.target, errand: monitor.target.errand }
    : undefined;
}

/**
 * Where the watch's card would go, and only where a card lives (`keepsErrandCard`); undefined for a
 * room, a chat it cannot reach, a channel that cannot keep one, or a card that is gone.
 */
export async function errandCardPlace(
  monitor: Monitor,
  now: number
): Promise<ErrandCardPlace | undefined> {
  const row = await readConversationForProactive(db, monitor.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  // A room is never told about one person's mail.
  if (!row || !channel.success || row.group) return undefined;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const subject = subjectHash(channel.data, row.externalId);
  const capabilities = await productionComposition
    .stackFor(monitor.market)
    .channel.capabilities(conversation, {
      market: monitor.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: subject,
    })
    .catch(() => undefined);
  if (capabilities === undefined || !keepsErrandCard(capabilities)) {
    return undefined;
  }
  // A card taken back, or one the channel would no longer change, is gone: lines carry it all.
  const living = await readLiving(db, {
    conversationId: monitor.conversationId,
    kind: "correspondence",
    subjectId: monitor.id,
  });
  if (living?.status === "gone") return undefined;
  return {
    conversation,
    capabilities,
    subject,
    zone: personZone(row, now).zone ?? "UTC",
  };
}

/**
 * Brings the watch's card up to date from its row (EC1): sent the first time only beside a message
 * that notifies (`withNews`), changed in place after, and gone again at the bottom only with news.
 * `ended` settles it. The quiet readings it now shows are marked shown on the log (EC2). What it
 * came to.
 */
export async function refreshErrandCard(input: {
  readonly monitorId: string;
  readonly place: ErrandCardPlace;
  readonly copy: MonitorCopy;
  readonly withNews: boolean;
  readonly ended?: boolean | undefined;
  readonly now?: number | undefined;
}): Promise<LivingResult> {
  const now = input.now ?? Date.now();
  try {
    const first = await monitorById(db, input.monitorId);
    if (first === undefined || errandTargetOf(first) === undefined) {
      return "refused";
    }
    let shows: readonly string[] = [];
    let onScreen = false;
    const result = await showLiving({
      target: {
        conversationId: first.conversationId,
        conversation: input.place.conversation,
        market: first.market,
        subjectHash: input.place.subject,
        kind: "correspondence",
        subjectId: first.id,
        // The message beside it notified; the card itself never does.
        quiet: true,
      },
      capabilities: input.place.capabilities,
      mayStart: input.withNews,
      resend: input.withNews,
      now,
      async render(living) {
        // Drawn from the row as it stands now, every mark of this look's included.
        const monitor = (await monitorById(db, input.monitorId)) ?? first;
        const target = errandTargetOf(monitor);
        if (target === undefined) return undefined;
        onScreen = living.providerMessageId !== null;
        const ended =
          input.ended === true ||
          (monitor.status !== "active" && monitor.status !== "paused");
        const card = drawErrandCard({
          target,
          state: monitor.state,
          copy: input.copy,
          zone: input.place.zone,
          now: Date.now(),
          ended,
        });
        shows = card.shows;
        return {
          text: card.text,
          content: card.content,
          settled: card.settled,
        };
      },
    });
    const shown =
      result === "sent" ||
      result === "edited" ||
      (result === "unchanged" && onScreen);
    traceMetric("errand.card", 1, { market: first.market, outcome: result });
    if (shown && shows.length > 0) {
      await mergeErrandWatchLook(db, {
        id: input.monitorId,
        look: {
          shown: Object.fromEntries(shows.map((key) => [key, now])),
          now,
        },
        now,
      });
    }
    return result;
  } catch (cause) {
    logFailure("errand card", cause);
    return "waiting";
  }
}

/** A change the channel's gap between edits held back is tried again after it, a few times. */
const againAfterMs = 4000;
const mostTries = 4;

/** The card's change, behind the look: nothing waits on it, and each try draws from the row. */
export function refreshErrandCardSoon(
  input: Parameters<typeof refreshErrandCard>[0]
) {
  void (async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each try waits out the gap the one before met. */
    for (let attempt = 1; attempt <= mostTries; attempt += 1) {
      const result = await refreshErrandCard({ ...input, now: Date.now() });
      if (result !== "waiting" && result !== "busy") return;
      await new Promise((resolve) => {
        setTimeout(resolve, againAfterMs).unref();
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  })().catch((cause: unknown) => {
    logFailure("errand card", cause);
  });
}
