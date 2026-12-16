/**
 * The live view: the same browser the agent was using, drawn on the person's phone so they can do
 * what only they should do (a CAPTCHA, a code, a login, details they would rather type), and hand
 * it back. Neutral types only. Their keystrokes go from the phone to the page in memory and nowhere
 * else: no adapter keeps, logs or hands a model what they typed, how much, or when (decision BW11).
 *
 * The wire format and the input limits live here, so the server that streams and the page that
 * draws agree on one definition.
 */
import { commits } from "../browser/commit";
import type { PageFile } from "./browser";
import { hostOfAddress, siteOf } from "../browser/domains";
import { maskColour, maskedSelector } from "./browser-page";
import { PortError } from "./common";

/** Why a person is handed the browser. A closed list. */
export const handoffReasons = [
  "captcha",
  "two_factor",
  "three_ds",
  "login",
  "details",
  "person_asked",
] as const;
export type HandoffReason = (typeof handoffReasons)[number];

/** Who drives the browser. While it is the person, the adapter refuses the agent itself. */
export type BrowserHolder = "agent" | "person";

/** The phone's own screen, in CSS pixels, so the page lays out 1:1 on it. */
export interface LiveViewRequest {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly mobile: boolean;
  /**
   * Checked against the market's `browser.liveView.purposes` by the gate. For a watch, the reason a
   * take-over from it would be, `person_asked`, which the watch itself does not need.
   */
  readonly reason: HandoffReason;
  /**
   * Watching the agent work (decision SW3): frames only, while the agent still holds the browser.
   * The page keeps the agent's own layout, every input is refused, what anyone typed into a field
   * of a personal kind is painted over, and frames stop for good at a card field or a payment
   * frame. The gate checks the market's `watchMode` instead of a reason.
   */
  readonly watch?: boolean | undefined;
}

/** One picture of the page. JPEG, at most the phone's size times min(dpr, 2). */
export interface LiveFrame {
  readonly seq: number;
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
}

/** What kind of field has focus, read from its markup. Never what it holds. */
export const focusKinds = [
  "text",
  "email",
  "tel",
  "number",
  "password",
  "code",
  "card",
  "other",
] as const;
export type FocusKind = (typeof focusKinds)[number];

export interface FocusRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The focused field, so the phone can open the right keyboard over it. Never a value. */
export interface FocusState {
  readonly kind: FocusKind;
  readonly inputMode: string;
  readonly autocomplete: string;
  readonly enterKeyHint: string;
  /** In the phone's CSS pixels, on the main frame's viewport. */
  readonly rect: FocusRect;
  /** Grows by one each time focus moves, so a late `blur` cannot close a newer field. */
  readonly seq: number;
}

/** What still stands in the way, as the page's own structure says. Booleans only. */
export interface LiveSignals {
  readonly captcha: boolean;
  readonly login: boolean;
  readonly code: boolean;
}

/** The only keys a phone may send. Everything else is text, through `insertText`. */
export const liveKeys = ["Backspace", "Enter", "Tab"] as const;
export type LiveKey = (typeof liveKeys)[number];

export type TouchPhase = "start" | "move" | "end" | "cancel";

export interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

/** Fixed lines the phone shows, by code. The words are in config copy, never here. */
export const liveNotices = [
  "other_site",
  "file_refused",
  // The page opened its file chooser while they hold it: the phone offers its own (FN4).
  "file_wanted",
  "card_field",
  "popup_opened",
  "popup_closed",
] as const;
export type LiveNotice = (typeof liveNotices)[number];

/** A button the person pressed that would commit, read off its label. Never what they typed. */
export interface PressedCommit {
  readonly label: string;
  readonly origin: string;
}

/**
 * One open stream. Every input is clamped by the adapter (`liveInputLimits`) whatever the caller
 * checked, and refused with `LiveInputRefusedError` past them. Nothing here reads a field's value.
 */
export interface LiveStream {
  /** The newest frame wins. One that the viewer has not acked yet is replaced, never queued. */
  frames(): AsyncIterable<LiveFrame>;
  /** Null when nothing takes text. */
  focus(): AsyncIterable<FocusState | null>;
  signals(): AsyncIterable<LiveSignals>;
  notices(): AsyncIterable<LiveNotice>;
  tap(x: number, y: number): Promise<void>;
  touch(phase: TouchPhase, points: readonly TouchPoint[]): Promise<void>;
  insertText(text: string): Promise<void>;
  key(key: LiveKey): Promise<void>;
  scroll(dy: number): Promise<void>;
  /** The phone's keyboard closed on the field with this `seq`. */
  blur(seq: number): Promise<void>;
  /** The viewer drew frame `seq`, and its round trip took `rttMs`. Paces and sizes frames. */
  ack(seq: number, rttMs: number): void;
  back(): Promise<void>;
  /**
   * A file they picked on their phone, for the chooser the page opened while they hold it
   * (decision FN4). Refused with no chooser open, on a watch, or past `liveFileLimits.maxBytes`.
   * Their file goes only into that page's field: nothing keeps it.
   */
  chooseFile?(file: PageFile): Promise<void>;
  /** The last thing they pressed that would commit, if anything did. */
  pressedCommit(): PressedCommit | null;
  /** How many fields they typed into. A count of fields, never of keys. */
  personFilled(): number;
  /** Marks what they typed into as theirs and arms the echo scrubber, then stops. Idempotent. */
  close(): Promise<void>;
}

export type LiveView =
  | { readonly kind: "stream"; readonly stream: LiveStream }
  | {
      readonly kind: "vendor-url";
      readonly url: string;
      readonly expiresAt: string;
      /** A vendor's own viewer sees the keys. Its declaration has to say so too. */
      readonly keystrokesSeenByVendor: true;
    };

/**
 * Whether a press the person made would have committed them, by the same floor lists the agent's
 * own presses answer to, so the run knows not to press it again (plan 3.10). Read off the label.
 */
export function pressCommits(target: {
  readonly role?: string | undefined;
  readonly name: string;
}) {
  return commits(target);
}

/**
 * Where the person may go while they hold it besides the run's own site: sign-in providers, so
 * "Sign in with Google" works. Only these, and only as documents (plan 3.11).
 */
export const signInProviderHosts = [
  "accounts.google.com",
  "appleid.apple.com",
  "login.microsoftonline.com",
  "login.live.com",
  "facebook.com",
  "m.facebook.com",
] as const;

/**
 * Frames that take card numbers. Every field in one is a card field, so focus there stops input
 * and frames (decision BW13). A short list: a host it misses still meets the cc-* and word checks.
 */
export const paymentFrameHosts = [
  "js.stripe.com",
  "checkout.stripe.com",
  "checkoutshopper-live.adyen.com",
  "checkoutshopper-test.adyen.com",
  "assets.braintreegateway.com",
  "api.razorpay.com",
  "checkout.razorpay.com",
  "secure.payu.in",
  "pay.google.com",
  "payments.paypal.com",
  "www.paypal.com",
  "checkout.square.site",
  "web.squarecdn.com",
] as const;

/** Whether a document the person is going to stays on the run's site or a sign-in provider. */
export function personMayGo(runUrl: string, target: string) {
  const host = hostOfAddress(target);
  const runHost = hostOfAddress(runUrl);
  if (!host || !runHost) return false;
  if (!/^https?:$/u.test(new URL(target).protocol)) return false;
  if (siteOf(host) === siteOf(runHost)) return true;
  const full = new URL(target).hostname.toLowerCase();
  return signInProviderHosts.some(
    (provider) => full === provider || full.endsWith(`.${provider}`)
  );
}

/**
 * Hands each value to whoever is waiting, and keeps only the newest when nobody is, so a slow
 * viewer gets the latest frame and never a backlog (from Steel's latest-frame-wins, plan P10).
 */
export class LatestValue<T> {
  #held: { readonly value: T } | undefined;
  #waiting: ((value: IteratorResult<T>) => void) | undefined;
  #closed = false;

  push(value: T) {
    if (this.#closed) return;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = undefined;
      waiting({ value, done: false });
      return;
    }
    this.#held = { value };
  }

  close() {
    this.#closed = true;
    this.#waiting?.({ value: undefined, done: true });
    this.#waiting = undefined;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const held = this.#held;
        if (held) {
          this.#held = undefined;
          return Promise.resolve({ value: held.value, done: false });
        }
        if (this.#closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.#waiting = resolve;
        });
      },
    };
  }
}

/** Every value in order, for notices, which must not be dropped. Bounded. */
export class QueuedValues<T> {
  readonly #queue: T[] = [];
  #waiting: ((value: IteratorResult<T>) => void) | undefined;
  #closed = false;

  push(value: T) {
    if (this.#closed) return;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = undefined;
      waiting({ value, done: false });
      return;
    }
    if (this.#queue.length < 64) this.#queue.push(value);
  }

  close() {
    this.#closed = true;
    this.#waiting?.({ value: undefined, done: true });
    this.#waiting = undefined;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.#queue.length > 0) {
          const [value] = this.#queue.splice(0, 1);
          if (value !== undefined) {
            return Promise.resolve({ value, done: false });
          }
        }
        if (this.#closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.#waiting = resolve;
        });
      },
    };
  }
}

// Watching (decision SW3) --------------------------------------------------------------

/** The style a watch paints over what a picture masks, and every frame, with (decision SW3). */
export const watchStyleId = "oi-watch-mask";
export const watchStyle = `${maskedSelector} { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; caret-color: transparent !important; background: ${maskColour} !important; background-image: none !important; } iframe { filter: contrast(0) brightness(1.6) !important; }`;

/**
 * Keeps a watch's style on the page, and says whether a card can be typed into it now: a field
 * whose markup or words take a card number, its code or its expiry, or a frame from a payment
 * host. Runs in the page, after the marks a picture uses (`markTypedFields`, `markShownPersonal`).
 */
export function watchPass(argument: {
  readonly styleId: string;
  readonly css: string;
  readonly paymentHosts: readonly string[];
}) {
  if (document.getElementById(argument.styleId) === null) {
    const style = document.createElement("style");
    style.id = argument.styleId;
    style.textContent = argument.css;
    document.documentElement.append(style);
  }
  const cardWords =
    /card.?(?:number|no\b)|cc.?(?:num|number)|cvv|cvc|security.?code|expiry|exp.?(?:month|year|date)|name.?on.?card/iu;
  const cardField = Array.from(document.querySelectorAll("input")).some(
    (field) =>
      field.type !== "hidden" &&
      field.getClientRects().length > 0 &&
      (field.autocomplete.toLowerCase().startsWith("cc-") ||
        cardWords.test(
          [
            field.name,
            field.id,
            field.placeholder,
            field.getAttribute("aria-label") ?? "",
          ].join(" ")
        ))
  );
  const paymentFrame = Array.from(document.querySelectorAll("iframe")).some(
    (frame) => {
      try {
        const host = new URL(frame.src, location.href).hostname.toLowerCase();
        return argument.paymentHosts.some(
          (payment) => host === payment || host.endsWith(`.${payment}`)
        );
      } catch {
        return false;
      }
    }
  );
  return { card: cardField || paymentFrame };
}

/** Takes a watch's style off the page when the watch ends. Runs in the page. */
export function watchUnpass(styleId: string) {
  document.getElementById(styleId)?.remove();
}

/**
 * A file from the phone for the page's chooser (decision FN4): sent in parts so each socket
 * message stays small, at most this big in all.
 */
export const liveFileLimits = {
  maxBytes: 10 * 1024 * 1024,
  partChars: 48 * 1024,
} as const;

/** Input limits, held on the server (an idea from Skyvern's input clamps; no code taken). */
export const liveInputLimits = {
  maxTextChars: 512,
  maxPerSecond: 30,
  maxInFlight: 32,
  maxScroll: 4000,
  maxTouchPoints: 2,
} as const;

/** What the phone sent was out of bounds or too fast. Nothing reached the page. */
export class LiveInputRefusedError extends PortError {
  constructor(detail: string) {
    super("browser.live_input_refused", `That input was refused: ${detail}.`);
    this.name = "LiveInputRefusedError";
  }
}

/** A point inside the viewport, or null. Never clamped onto an edge: an edge is a real button. */
export function pointInside(
  x: number,
  y: number,
  viewport: { readonly width: number; readonly height: number }
): TouchPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) {
    return null;
  }
  return { x, y };
}

/**
 * Holds one stream to `maxPerSecond` inputs a second and `maxInFlight` at once. State on an
 * instance the stream owns, never in the module.
 */
export class LiveInputPacer {
  readonly #now: () => number;
  readonly #times: number[] = [];
  #inFlight = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Throws when this input would go past either limit. Pair with `done()`. */
  begin() {
    const now = this.#now();
    while (this.#times.length > 0 && now - (this.#times[0] ?? 0) >= 1000) {
      this.#times.shift();
    }
    if (this.#times.length >= liveInputLimits.maxPerSecond) {
      throw new LiveInputRefusedError("more than 30 inputs in a second");
    }
    if (this.#inFlight >= liveInputLimits.maxInFlight) {
      throw new LiveInputRefusedError("too many inputs waiting");
    }
    this.#times.push(now);
    this.#inFlight += 1;
  }

  done() {
    this.#inFlight = Math.max(0, this.#inFlight - 1);
  }
}

// Co-browse ------------------------------------------------------------------------

/**
 * Co-browsing (N21, master plan 4.3 8G): the agent acting in a session the person signed in to
 * themselves, in the live view, one step at a time, at a human pace. It is a purpose of its own,
 * not a reason to hand the browser over: the person signs in (`login`), and then the agent goes on
 * in their session under this cap, and every send, connect or message still waits for their yes
 * on its exact words (BW3). It runs only where a market turns it on, which no market does while the
 * founders have not confirmed N21, and FD1 leaves it off for them too.
 */
export const cobrowsePurpose = "cobrowse";

/**
 * The cap, in code: one page action every 10 seconds at most, and 30 pages a session. A network's
 * terms bar bots, and a restricted account is the person's loss, so the pace is a person's, never
 * a script's, whatever a model asks for.
 */
export const cobrowsePace = {
  minGapMs: 10_000,
  maxPages: 30,
} as const;

/** A page action: a new page, or a press, a scroll or typing on the one open. */
export type CobrowseAction = "page" | "act";

/** Where one co-browse session stands. Held on an instance the session owns, never in a module. */
export interface CobrowseState {
  readonly lastActionAt: number | undefined;
  readonly pages: number;
}

export type CobrowseVerdict =
  | { readonly outcome: "go"; readonly next: CobrowseState }
  | { readonly outcome: "wait"; readonly waitMs: number }
  | { readonly outcome: "over"; readonly pages: number };

/** Whether this action may go now, how long it waits first, or that the session has had its pages. */
export function cobrowseStep(
  state: CobrowseState,
  action: CobrowseAction,
  now: number
): CobrowseVerdict {
  if (action === "page" && state.pages >= cobrowsePace.maxPages) {
    return { outcome: "over", pages: state.pages };
  }
  if (state.lastActionAt !== undefined) {
    const gap = now - state.lastActionAt;
    if (gap < cobrowsePace.minGapMs) {
      return { outcome: "wait", waitMs: cobrowsePace.minGapMs - gap };
    }
  }
  return {
    outcome: "go",
    next: {
      lastActionAt: now,
      pages: state.pages + (action === "page" ? 1 : 0),
    },
  };
}

// Wire format ----------------------------------------------------------------------

/** The type byte of a frame on the wire. */
export const frameTypeJpeg = 1;
const frameHeaderBytes = 9;

/** One type byte, a u32 sequence number, u16 width, u16 height, then the JPEG (plan 3.7). */
export function encodeFrame(frame: LiveFrame): Uint8Array {
  const out = new Uint8Array(frameHeaderBytes + frame.jpeg.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, frameTypeJpeg);
  view.setUint32(1, frame.seq >>> 0);
  view.setUint16(5, Math.min(frame.width, 0xffff));
  view.setUint16(7, Math.min(frame.height, 0xffff));
  out.set(frame.jpeg, frameHeaderBytes);
  return out;
}

export function decodeFrame(bytes: Uint8Array): LiveFrame | null {
  if (bytes.byteLength < frameHeaderBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== frameTypeJpeg) return null;
  return {
    seq: view.getUint32(1),
    width: view.getUint16(5),
    height: view.getUint16(7),
    jpeg: bytes.slice(frameHeaderBytes),
  };
}

/** JPEG quality and scale from the viewer's round trip: 70, then 55, then 40 and dpr 1. */
export interface LiveQuality {
  readonly quality: number;
  readonly maxDpr: number;
}

export function qualityFor(rttMs: number): LiveQuality {
  if (rttMs > 300) return { quality: 40, maxDpr: 1 };
  if (rttMs > 180) return { quality: 55, maxDpr: 2 };
  return { quality: 70, maxDpr: 2 };
}
