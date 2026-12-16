/**
 * The server's ping on a phone's live-view socket (F55, CH-4, decision KF6). The phone already
 * reads the server's three-second beat and drops a socket silent for ten seconds; the server had
 * nothing the other way, so a phone that vanished without a close (a lift, a tunnel, a killed app,
 * a half-open connection) kept its relay pumping frames to nobody until the operating system gave
 * up on the connection, minutes later. Now the server pings, the phone answers, and a socket the
 * phone has said nothing on for `silentMs` is cut and counted as a drop, so the handoff's drop
 * clock runs as for any other lost socket and the phone's own reconnect takes it back.
 *
 * Any message from the phone counts as hearing it. The ping and its answer carry nothing: no
 * time, no count, no input, and nothing here is kept or logged.
 */

/** How often the server pings, and how long a phone may say nothing before its socket is cut. */
export const liveHeartbeat = { everyMs: 10_000, silentMs: 30_000 } as const;

/** The ping, as the phone reads it, and its answer, as the server reads it. */
export const pingMessage = JSON.stringify({ t: "ping" });
export const pongMessage = JSON.stringify({ t: "pong" });

/** One socket's heartbeat. State is on the instance, one per socket. */
export class SocketHeartbeat {
  readonly #ping: () => void;
  readonly #silent: () => void;
  readonly #now: () => number;
  readonly #everyMs: number;
  readonly #silentMs: number;
  #heardAt: number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(hooks: {
    /** Sends the ping. A throw is a closed socket, which the silence then cuts. */
    readonly ping: () => void;
    /** The phone said nothing for `silentMs`: cut the socket, as a drop. Called once. */
    readonly silent: () => void;
    readonly now?: () => number;
    readonly everyMs?: number;
    readonly silentMs?: number;
  }) {
    this.#ping = hooks.ping;
    this.#silent = hooks.silent;
    this.#now = hooks.now ?? Date.now;
    this.#everyMs = hooks.everyMs ?? liveHeartbeat.everyMs;
    this.#silentMs = hooks.silentMs ?? liveHeartbeat.silentMs;
    this.#heardAt = this.#now();
  }

  /** Starts pinging; the phone counts as heard from now. */
  start() {
    if (this.#timer !== undefined) return;
    this.#heardAt = this.#now();
    this.#timer = setInterval(() => {
      this.#beat();
    }, this.#everyMs);
  }

  /** The phone said something: a pong, an ack of a frame, or any input. */
  heard() {
    this.#heardAt = this.#now();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #beat() {
    if (this.#now() - this.#heardAt >= this.#silentMs) {
      this.stop();
      this.#silent();
      return;
    }
    try {
      this.#ping();
    } catch {
      // A socket already gone: the silence cuts it at the next beat.
    }
  }
}
