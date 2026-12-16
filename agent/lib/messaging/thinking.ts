/**
 * "Thinking…" with a stop (decision BD6, bet A4, NT-03): a turn that has said nothing after a few
 * seconds shows Telegram's own placeholder with a stop under it, in place of typing alone, and
 * pressing the stop ends that turn and any job it started, at once, with one line that says so. The
 * placeholder carries no words of a model's: the guards read whole text, and a draft would show
 * before them. Where a channel draws no such thing, or the market has it off, typing says it as
 * before. The stop is a tap: it is read for the person whose chat it is, while a turn is open there.
 */
import type { ScheduleToFn } from "eve/schedules";
import { thinkingPlaceholder } from "@config/settings";
import { productionComposition } from "@compose/production";
import type { ChannelDoor } from "@compose/door";
import { ownEntry } from "@core/control-plane/decide";
import type { ChannelEvent, WorkingHandle } from "@core/ports/channel";
import { senderIsProven } from "@core/turn/entry";
import { db } from "@db";
import { openTurnOf } from "@db/services/board";
import {
  askedStage,
  findChannelIdentity,
  readConversationTurn,
  turnDeliveryState,
} from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import { conversationIdFor, openTasksOfConversation } from "@db/services/tasks";
import { senderMayAnswer } from "../channel-signals";
import { cancelTasks } from "../orchestration/start";
import type { TurnAttributes } from "./attributes";
import { boardSoon } from "./board";
import { sendOwed } from "./delivery";
import type { TurnSender } from "./inbound";
import { subjectHash } from "./subject";
import { logFailure, traceMetric } from "./trace";

type StopEvent = Extract<ChannelEvent, { readonly type: "generation.stopped" }>;

/** A turn quiet this long shows "Thinking…": a quick reply never needs it. */
const thinkingAfterMs = 2500;

/** What this process shows as thinking, by turn, until the turn says something or ends. */
const showing = new Map<string, WorkingHandle>();

/** Whether this turn has nothing in front of them yet: no words, no question, not over. */
async function stillQuiet(turn: TurnAttributes) {
  const [state, row] = await Promise.all([
    turnDeliveryState(db, turn.turnKey),
    readConversationTurn(db, turn.turnKey),
  ]);
  return !(
    row === undefined ||
    row.outcome !== null ||
    state.delivered ||
    state.narrationSent ||
    row.stages.eve_first_text !== undefined ||
    row.stages[askedStage] !== undefined
  );
}

/**
 * The turn has started: in a few seconds, if it has still said nothing, the placeholder with its
 * stop goes up. Off the critical path, and a process that goes away only loses the placeholder.
 */
export function thinkingLater(turn: TurnAttributes) {
  // An empty draft is a blank bubble above the answer on Telegram Web (SXS1-5): typing says it.
  if (turn.inGroup === true || !thinkingPlaceholder.draft) return;
  const timer = setTimeout(() => {
    void (async () => {
      const { plane } = await productionComposition.source.effective();
      if (
        ownEntry(plane.markets, turn.market)?.features.thinkingStop !== true
      ) {
        return;
      }
      const ctl = {
        market: turn.market,
        signal: AbortSignal.timeout(10_000),
        correlationHash: turn.subjectHash,
      };
      const channel = productionComposition.stackFor(turn.market).channel;
      const capabilities = await channel.capabilities(turn.conversation, ctl);
      if (capabilities.draftStream !== "native") return;
      if (!(await stillQuiet(turn))) return;
      const handle = await channel.showWorking(
        turn.conversation,
        "thinking",
        ctl
      );
      showing.set(turn.turnKey, handle);
    })().catch((cause: unknown) => {
      logFailure("thinking", cause);
    });
  }, thinkingAfterMs);
  timer.unref();
}

/** The turn has ended: whatever this process showed for it comes down. */
export function thinkingOver(turn: TurnAttributes) {
  const handle = showing.get(turn.turnKey);
  if (!handle) return;
  showing.delete(turn.turnKey);
  void handle.stop().catch(() => undefined);
}

/**
 * They pressed the stop (BD6): the turn running in their chat ends now, with any job it started,
 * and one line says so. With nothing running, or from anyone else, it is nothing.
 */
export async function stopTheTurn(input: {
  readonly door: ChannelDoor;
  readonly event: StopEvent;
  readonly sender: (conversationId: string) => TurnSender;
  readonly to: ScheduleToFn;
}) {
  const { door, event, sender, to } = input;
  const channel = event.conversation.channel;
  if (event.senderId === undefined || event.transport === undefined) return;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return;
  const [identity, row] = await Promise.all([
    findChannelIdentity(db, channel, event.senderId),
    readConversationForProactive(db, conversationId),
  ]);
  if (!identity || !row || row.userId !== identity.userId) return;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: identity.phoneE164 ?? undefined,
    })
  ) {
    return;
  }
  const subject = subjectHash(channel, event.senderId);
  if (!(await senderMayAnswer(door, row.market, channel, subject))) return;
  const open = await openTurnOf(db, conversationId);
  if (!open) return;
  if (!(await claimDoorEvent(db, channel, event.eventId))) return;
  const started = (await openTasksOfConversation(db, conversationId)).filter(
    (task) => task.originTurnKey === open.turnKey
  );
  await Promise.all([
    sender(conversationId)
      .cancel?.()
      .catch((cause: unknown) => {
        logFailure("thinking stop", cause);
      }),
    started.length > 0
      ? cancelTasks(
          to,
          started.map(({ id }) => id),
          "asked"
        ).then(() => {
          boardSoon(conversationId);
          return undefined;
        })
      : Promise.resolve(),
  ]);
  traceMetric("thinking.stopped", 1, {
    channel,
    outcome: started.length > 0 ? "with_job" : "turn",
  });
  const words = plane.copy.touches.thinkingStopped;
  await sendOwed({
    conversationId,
    conversation: event.conversation,
    market: row.market,
    subjectHash: subject,
    key: `stopped:${event.eventId}`,
    body: words,
    bubbles: [words],
  });
}
