/**
 * The urgent ladder (bet 19, G6; decision ID7). A message marked as one that will not wait is
 * watched once it lands; if nothing from them says they saw it within ten minutes (a message, a tap
 * or a reaction anywhere, or a read receipt where the channel sends one), it climbs once to their
 * other linked chat, the one they used last, saying where it came from. The climb goes through
 * `reachPerson` like anything we start, so a stop, a crisis pause, quiet hours and their cap still
 * hold it, and it never climbs again.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { channelName, fillChannelsCopy } from "@core/identity/copy";
import { decideClimb, ladderLimits, minutesSince } from "@core/identity/ladder";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  climbedMessage,
  directChatsOf,
  heardFromSince,
  settleClimb,
  waitingClimbs,
} from "@db/services/channel-links";
import { reachPerson } from "./proactive";
import { climbSuffix } from "./urgent-watch";
import { logFailure } from "./trace";

const climbKinds = {
  reminder: "reminder",
  report: "report",
  help: "help",
} as const;

/** Every urgent message whose ten minutes are up: settled where it was seen, or climbed once. */
export async function climbDue(now = Date.now()) {
  const due = await waitingClimbs(db, {
    dueBefore: now - ladderLimits.climbAfterMs,
    limit: 20,
  });
  let climbed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each can be a message to a person. */
  for (const row of due) {
    try {
      if (await climbOne(row, now)) climbed += 1;
    } catch (cause) {
      logFailure("urgent climb", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return climbed;
}

type ClimbRow = Awaited<ReturnType<typeof waitingClimbs>>[number];

async function climbOne(row: ClimbRow, now: number) {
  const message = await climbedMessage(db, {
    conversationId: row.conversationId,
    messageKey: row.messageKey,
  });
  if (message?.status !== "sent") {
    await settleClimb(db, { id: row.id, state: "settled", reason: "not_sent" });
    return false;
  }
  const [answered, chats] = await Promise.all([
    heardFromSince(db, { userId: row.userId, since: row.sentAt }),
    directChatsOf(db, row.userId, { lastInbound: true }),
  ]);
  const step = decideClimb({
    sentAt: row.sentAt.getTime(),
    now,
    answeredSince: answered,
    seen: false,
    fromChannel: row.channel,
    routes: chats
      .filter((chat) => chat.id !== row.conversationId)
      .map((chat) => ({
        conversationId: chat.id,
        channel: chat.channel,
        lastInboundAt: chat.lastInboundAt?.getTime(),
      })),
  });
  if (step.action === "wait") return false;
  if (step.action === "settle") {
    await settleClimb(db, {
      id: row.id,
      state: "settled",
      reason: step.reason,
    });
    return false;
  }
  // Taken from waiting first, so two replicas never both climb it.
  if (
    !(await settleClimb(db, {
      id: row.id,
      state: "climbed",
      reason: "climbed",
      climbedTo: step.to.conversationId,
    }))
  ) {
    return false;
  }
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.channels;
  const from = channelIdSchema.safeParse(row.channel);
  const text = fillName(
    plane,
    fillChannelsCopy(copy.climbed, {
      channel: channelName(copy, from.success ? from.data : row.channel),
      minutes: String(minutesSince(row.sentAt.getTime(), now)),
      text: message.body,
    })
  );
  const kind =
    Object.entries(climbKinds).find(([name]) => name === row.kind)?.[1] ??
    "report";
  const outcome = await reachPerson({
    kind,
    conversationId: step.to.conversationId,
    key: `${row.messageKey}${climbSuffix}`,
    text,
    askedForThisTime: false,
    urgent: true,
    whole: true,
  });
  return "outcome" in outcome && outcome.outcome === "sent";
}
