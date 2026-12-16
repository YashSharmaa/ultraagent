/**
 * The typing signal and the read receipt. A person should see these when we would look
 * up from a phone, not at machine speed, and they should stop when the work does.
 *
 * Linq's typing indicator lasts 85 to 90 seconds, is worth refreshing every 60, may not
 * show at all if we sent nothing in the last five minutes, and is cleared by a send. It
 * works in direct messages on iMessage and is accepted and dropped anywhere else.
 */
import type {
  ConversationActivity,
  ConversationRef,
  Outcome,
  WorkingHandle,
} from "@core/ports/channel";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { hintOf, typingRefreshMs } from "./capabilities";
import { asPortError, blockedOutcome, pause, requestOptions } from "./wire";
import type { createLinqClient } from "./wire";

/** Linq's own figure for how recent a message has to be for typing to reach anyone. */
const typingNeedsMessageWithinMs = 5 * 60 * 1000;
/** Past this a turn has gone quiet, and the sweep is about to say so. */
const keepaliveLimitMs = 5 * 60 * 1000;
const tickTimeoutMs = 10_000;
const maxTrackedChats = 5000;

const noWork = {
  stop: () => Promise.resolve(),
} as const satisfies WorkingHandle;

/**
 * How long after arrival a person would have looked. It depends only on the message, so
 * a retry on another replica lands at the same moment.
 */
function readDelayMs(messageId: string) {
  let sum = 0;
  for (const unit of messageId) sum += unit.codePointAt(0) ?? 0;
  return 500 + (sum % 700);
}

interface Keepalive {
  readonly conversation: ConversationRef;
  readonly timer: ReturnType<typeof setInterval>;
  startedAt: number;
}

export function createPresence(
  deps: Pick<AdapterDeps, "now" | "conversationActivity">,
  client: () => ReturnType<typeof createLinqClient>
) {
  const running = new Map<string, Keepalive>();
  /** Chats where a start is waiting on its check. A stop that lands first cancels it. */
  const starting = new Map<string, { cancelled: boolean }>();
  /** When this process last sent into a chat, so the common case needs no read. */
  const lastSent = new Map<string, number>();

  const activityOf = async (
    conversation: ConversationRef
  ): Promise<ConversationActivity | undefined> =>
    deps.conversationActivity?.(conversation).catch(() => undefined);

  function endKeepalive(chatId: string) {
    const keepalive = running.get(chatId);
    if (!keepalive) return;
    clearInterval(keepalive.timer);
    running.delete(chatId);
  }

  async function clear(chatId: string, signal: AbortSignal) {
    await client().chats.typing.stop(chatId, requestOptions(signal));
  }

  async function tick(chatId: string) {
    const keepalive = running.get(chatId);
    if (!keepalive) return;
    const signal = AbortSignal.timeout(tickTimeoutMs);
    const finish = async () => {
      endKeepalive(chatId);
      await clear(chatId, signal).catch(() => undefined);
    };
    if (deps.now() - keepalive.startedAt >= keepaliveLimitMs) {
      await finish();
      return;
    }
    // The turn can have ended on another replica, and this one would never hear. Only
    // what the deployment knows can say, and with no answer the signal is a courtesy.
    if (deps.conversationActivity) {
      const activity = await activityOf(keepalive.conversation);
      if (activity?.turnOpen !== true) {
        await finish();
        return;
      }
    }
    // It went away while that was being asked.
    if (!running.has(chatId)) return;
    await client()
      .chats.typing.start(chatId, requestOptions(signal))
      .catch(() => {
        // A refresh that fails is the indicator running out early, and nothing more.
        endKeepalive(chatId);
      });
  }

  async function hasRecentOutbound(conversation: ConversationRef) {
    const now = deps.now();
    const known = lastSent.get(conversation.conversationId);
    if (known !== undefined && now - known < typingNeedsMessageWithinMs) {
      return true;
    }
    const last = (await activityOf(conversation))?.lastOutboundAt;
    return last !== undefined && now - last < typingNeedsMessageWithinMs;
  }

  /** Clears the signal from anywhere, and ends this process's refreshing if it was doing it. */
  async function stop(conversation: ConversationRef, signal: AbortSignal) {
    const chatId = conversation.conversationId;
    const pending = starting.get(chatId);
    if (pending) pending.cancelled = true;
    endKeepalive(chatId);
    const hint = hintOf(conversation);
    if (hint.transport !== "imessage" || hint.group) return;
    try {
      await clear(chatId, signal);
    } catch (cause) {
      if (!blockedOutcome(cause, deps.now())) throw asPortError(cause);
    }
  }

  return {
    stop,

    async show(
      conversation: ConversationRef,
      ctl: Ctl
    ): Promise<WorkingHandle> {
      const hint = hintOf(conversation);
      if (hint.transport !== "imessage" || hint.group) return noWork;
      const chatId = conversation.conversationId;
      const attempt = { cancelled: false };
      starting.set(chatId, attempt);
      const recent = await hasRecentOutbound(conversation);
      if (starting.get(chatId) === attempt) starting.delete(chatId);
      // Linq accepts it either way. It would just not reach them, so it is not sent.
      if (!recent || attempt.cancelled) return noWork;

      try {
        await client().chats.typing.start(chatId, requestOptions(ctl.signal));
      } catch (cause) {
        if (blockedOutcome(cause, deps.now())) return noWork;
        throw asPortError(cause);
      }
      // The start just sent is the refresh, so the next one is due a full interval after it. A
      // keepalive left from a turn another replica ended keeps its own phase otherwise, and the
      // new turn's indicator is raised again early, as e2e-linq's slow turn found at 52.8 s (KY2).
      const existing = running.get(chatId);
      if (existing) clearInterval(existing.timer);
      const timer = setInterval(() => {
        void tick(chatId);
      }, typingRefreshMs);
      // A deploy should not wait on a courtesy.
      timer.unref();
      running.set(chatId, { conversation, timer, startedAt: deps.now() });
      return {
        // The signal the call came with is long gone by the time this is called.
        stop: () => stop(conversation, AbortSignal.timeout(tickTimeoutMs)),
      };
    },

    /** A send clears the indicator on Linq's side and makes typing possible for a while. */
    noteOutbound(chatId: string) {
      lastSent.delete(chatId);
      lastSent.set(chatId, deps.now());
      if (lastSent.size > maxTrackedChats) {
        const oldest = lastSent.keys().next().value;
        if (oldest !== undefined) lastSent.delete(oldest);
      }
    },

    hasSentHere(chatId: string) {
      return lastSent.has(chatId);
    },

    /** Between bubbles the person should see more is coming. It never holds a send up. */
    typeBetween(conversation: ConversationRef) {
      const hint = hintOf(conversation);
      if (hint.transport !== "imessage" || hint.group) return;
      void client()
        .chats.typing.start(
          conversation.conversationId,
          requestOptions(AbortSignal.timeout(tickTimeoutMs))
        )
        .catch(() => undefined);
    },

    async markSeen(
      conversation: ConversationRef,
      messageId: string,
      ctl: Ctl
    ): Promise<Outcome> {
      const hint = hintOf(conversation);
      if (hint.group) {
        return { mode: "skipped", reason: "groups have no read receipts" };
      }
      if (hint.transport === "sms") {
        return { mode: "skipped", reason: "SMS has no read receipts" };
      }
      await pause(readDelayMs(messageId), ctl.signal);
      if (ctl.signal.aborted) {
        return { mode: "skipped", reason: "cancelled before it was due" };
      }
      try {
        await client().chats.markAsRead(
          conversation.conversationId,
          requestOptions(ctl.signal)
        );
        return { mode: "native" };
      } catch (cause) {
        const blocked = blockedOutcome(cause, deps.now());
        if (blocked) return blocked;
        throw asPortError(cause);
      }
    },
  };
}
