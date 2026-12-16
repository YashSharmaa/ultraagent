/**
 * The "typing" a person sees. Telegram shows it for 5 seconds at most and has no call to
 * clear it, so this repeats it every 4 until the work is over. It lives in this process,
 * and a turn can end on another replica, where `stopWorking` cannot reach it. So each
 * refresh also asks what the deployment knows, and a limit catches everything else.
 */
import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";

const refreshMs = 4000;
const limitMs = 120_000;
const refreshTimeoutMs = 3500;
/** A turn opens after the burst window and the first bubble. It gets this long to show up. */
const turnOpensWithinMs = 15_000;

interface Signal {
  readonly conversation: ConversationRef;
  action: string;
  startedAt: number;
  expiresAt: number;
  leases: number;
  inFlight: boolean;
  sawTurn: boolean;
  /** Telegram asked this signal to wait. It holds up nothing but the signal. */
  pausedUntil: number;
  readonly timer: ReturnType<typeof setInterval>;
}

export class WorkingSignals {
  readonly #signals = new Map<string, Signal>();
  readonly #now: () => number;
  /** False means this chat cannot take it, such as a person who blocked the bot. */
  readonly #send: (
    chat: string,
    action: string,
    signal: AbortSignal
  ) => Promise<boolean>;
  /** Telegram is holding this chat back, so a refresh would only add to it. */
  readonly #isHeld: (chat: string) => boolean;
  /** What the deployment knows about this conversation. Undefined when nobody can say. */
  readonly #activity: (
    conversation: ConversationRef
  ) => Promise<ConversationActivity | undefined>;

  constructor(input: {
    readonly now: () => number;
    readonly send: (
      chat: string,
      action: string,
      signal: AbortSignal
    ) => Promise<boolean>;
    readonly isHeld: (chat: string) => boolean;
    readonly activity: (
      conversation: ConversationRef
    ) => Promise<ConversationActivity | undefined>;
  }) {
    this.#now = input.now;
    this.#send = input.send;
    this.#isHeld = input.isHeld;
    this.#activity = input.activity;
  }

  async #refresh(chat: string, signal: Signal) {
    const activity = await this.#activity(signal.conversation);
    // Stopped or replaced while that was being asked.
    if (this.#signals.get(chat) !== signal) return;
    const open = activity?.turnOpen;
    if (open === true) signal.sawTurn = true;
    // A quick turn can open and end between two refreshes. Its reply is how to tell.
    const answered = (activity?.lastOutboundAt ?? 0) >= signal.startedAt;
    const over =
      open === false &&
      (signal.sawTurn ||
        answered ||
        this.#now() - signal.startedAt >= turnOpensWithinMs);
    if (over) {
      this.stopAll(chat);
      return;
    }
    const reachable = await this.#send(
      chat,
      signal.action,
      AbortSignal.timeout(refreshTimeoutMs)
    );
    if (!reachable) this.stopAll(chat);
  }

  #tick(chat: string) {
    const signal = this.#signals.get(chat);
    if (!signal) return;
    if (this.#now() >= signal.expiresAt) {
      this.stopAll(chat);
      return;
    }
    // A slow call never stacks up behind itself.
    if (signal.inFlight || this.#isHeld(chat)) return;
    if (this.#now() < signal.pausedUntil) return;
    signal.inFlight = true;
    void this.#refresh(chat, signal)
      .catch(() => undefined)
      .finally(() => {
        signal.inFlight = false;
      });
  }

  /** Keep this chat showing work until the lease is given back. */
  start(conversation: ConversationRef, action: string) {
    const chat = conversation.conversationId;
    const now = this.#now();
    const existing = this.#signals.get(chat);
    const signal: Signal = existing ?? {
      conversation,
      action,
      startedAt: now,
      expiresAt: 0,
      leases: 0,
      inFlight: false,
      sawTurn: false,
      pausedUntil: 0,
      timer: setInterval(() => {
        this.#tick(chat);
      }, refreshMs),
    };
    if (!existing) {
      // Nothing should stay alive just to tell someone we are typing.
      signal.timer.unref();
      this.#signals.set(chat, signal);
    }
    signal.action = action;
    // A new message restarts the wait for the turn that will answer it.
    signal.startedAt = now;
    signal.sawTurn = false;
    signal.expiresAt = now + limitMs;
    signal.leases += 1;

    let held = true;
    return () => {
      if (!held) return;
      held = false;
      // The chat may have been stopped from elsewhere and started again since.
      if (this.#signals.get(chat) !== signal) return;
      signal.leases -= 1;
      if (signal.leases === 0) this.stopAll(chat);
    };
  }

  /** No more of this signal until then. */
  pauseUntil(chat: string, at: number) {
    const signal = this.#signals.get(chat);
    if (signal) signal.pausedUntil = Math.max(signal.pausedUntil, at);
  }

  stopAll(chat: string) {
    const signal = this.#signals.get(chat);
    if (!signal) return;
    clearInterval(signal.timer);
    this.#signals.delete(chat);
  }
}
