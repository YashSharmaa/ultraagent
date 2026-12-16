/**
 * One phone's socket to one live stream (plan 3.7): frames, focus, signals and notices down;
 * taps, touches, text and keys up, clamped again here whatever the adapter also clamps. Nothing
 * passing through is kept, logged or counted: not a key, not a length, not a time per field. What
 * leaves this file is an ending (with a count of fields and the label of a button that commits)
 * and coarse activity for the idle timer (decision BW11).
 */
import { z } from "zod";
import {
  encodeFrame,
  liveFileLimits,
  liveInputLimits,
  liveKeys,
} from "@core/ports/browser-live";
import type { LiveNotice, LiveStream } from "@core/ports/browser-live";
import type { HandoffOutcome } from "@core/browser/handoff";
import type { LiveEnding } from "./offer";

const point = z.object({ x: z.number(), y: z.number() });

/** Everything the phone may send after its hello. Anything else is dropped unread. */
export const upstreamSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("tap"), x: z.number(), y: z.number() }),
  z.object({
    t: z.literal("touch"),
    phase: z.enum(["start", "move", "end", "cancel"]),
    points: z.array(point).max(liveInputLimits.maxTouchPoints),
  }),
  z.object({
    t: z.literal("text"),
    s: z.string().min(1).max(liveInputLimits.maxTextChars),
  }),
  z.object({ t: z.literal("key"), k: z.enum(liveKeys) }),
  z.object({
    t: z.literal("scroll"),
    dy: z
      .number()
      .min(-liveInputLimits.maxScroll)
      .max(liveInputLimits.maxScroll),
  }),
  z.object({
    t: z.literal("ack"),
    seq: z.number().int().nonnegative(),
    rtt: z.number().nonnegative().max(60_000),
  }),
  z.object({ t: z.literal("blur"), seq: z.number().int().nonnegative() }),
  z.object({ t: z.literal("back") }),
  z.object({ t: z.literal("done") }),
  z.object({ t: z.literal("stop") }),
  z.object({ t: z.literal("mine") }),
  z.object({ t: z.literal("more_time") }),
  z.object({ t: z.literal("save"), keep: z.boolean() }),
  // Taking over a watch (decision SW3): the one thing a watching screen may ask for.
  z.object({ t: z.literal("take") }),
  // A part of a file they picked for the page's own chooser, in order (decision FN4).
  z.object({
    t: z.literal("file"),
    name: z.string().min(1).max(200),
    type: z.string().max(200),
    size: z.number().int().positive().max(liveFileLimits.maxBytes),
    at: z.number().int().nonnegative(),
    data: z.base64().max(liveFileLimits.partChars),
  }),
]);
export type Upstream = z.infer<typeof upstreamSchema>;

/** The phone's first message: its device key and its own screen. */
export const helloSchema = z.object({
  t: z.literal("hello"),
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  w: z.number().int().min(200).max(2000),
  h: z.number().int().min(200).max(3000),
  dpr: z.number().min(1).max(4),
});

/** What the relay tells the phone, besides frames. */
type Downstream =
  | { readonly t: "focus"; readonly f: unknown }
  | {
      readonly t: "signals";
      readonly captcha: boolean;
      readonly login: boolean;
      readonly code: boolean;
    }
  | { readonly t: "notice"; readonly code: LiveNotice; readonly text: string }
  | { readonly t: "time"; readonly leftMs: number }
  | { readonly t: "ended"; readonly how: "ended" | "other_device" | "gone" }
  | { readonly t: "extended" }
  | { readonly t: "mode"; readonly mode: "watch" | "hand" };

export interface RelayHooks {
  readonly send: (data: string | Uint8Array) => void;
  /** A notice's words, from config copy. */
  readonly noticeText: (code: LiveNotice) => string;
  /** They did something. Coarse: the caller keeps a minute, never a key time. */
  readonly active: () => void;
  /** They pressed something that would commit. Called once. */
  readonly committed: () => void;
  readonly end: (outcome: HandoffOutcome, ending: LiveEnding) => Promise<void>;
  readonly extend: () => Promise<boolean>;
  readonly firstFrame?: (ms: number) => void;
  /**
   * Set on a screen that only watches (decision SW3): every input is dropped unread, and a tap on
   * Take over is the one thing that goes, here.
   */
  readonly take?: (() => Promise<void>) | undefined;
}

/** One relay per socket. State is on the instance, never in the module. */
export class LiveRelay {
  readonly #stream: LiveStream;
  readonly #hooks: RelayHooks;
  readonly #openedAt: number;
  #keep = false;
  #ended = false;
  #toldCommitted = false;
  #frames = 0;
  /** The file coming up in parts, held in memory only until it goes into the page. */
  #file:
    | {
        readonly name: string;
        readonly type: string;
        readonly size: number;
        readonly parts: Buffer[];
        received: number;
      }
    | undefined;

  constructor(stream: LiveStream, hooks: RelayHooks, now = Date.now()) {
    this.#stream = stream;
    this.#hooks = hooks;
    this.#openedAt = now;
  }

  /** Pumps every downstream stream to the phone until the stream ends. */
  async pump() {
    const json = (value: Downstream) => {
      this.#hooks.send(JSON.stringify(value));
    };
    const frames = (async () => {
      for await (const frame of this.#stream.frames()) {
        if (this.#frames === 0)
          this.#hooks.firstFrame?.(Date.now() - this.#openedAt);
        this.#frames += 1;
        this.#hooks.send(encodeFrame(frame));
      }
    })();
    const focus = (async () => {
      for await (const state of this.#stream.focus())
        json({ t: "focus", f: state });
    })();
    const signals = (async () => {
      for await (const state of this.#stream.signals()) {
        json({
          t: "signals",
          captcha: state.captcha,
          login: state.login,
          code: state.code,
        });
      }
    })();
    const notices = (async () => {
      for await (const code of this.#stream.notices()) {
        json({ t: "notice", code, text: this.#hooks.noticeText(code) });
      }
    })();
    await Promise.allSettled([frames, focus, signals, notices]);
  }

  get frameCount() {
    return this.#frames;
  }

  /** It ended, by their hand or because its socket let it go: its ending decides what follows. */
  get finished() {
    return this.#ended;
  }

  #noteCommit() {
    if (this.#toldCommitted) return;
    if (this.#stream.pressedCommit()) {
      this.#toldCommitted = true;
      this.#hooks.committed();
    }
  }

  #ending(): LiveEnding {
    return {
      filled: this.#stream.personFilled(),
      pressed: this.#stream.pressedCommit(),
      committed: this.#toldCommitted,
      keep: this.#keep,
    };
  }

  async #finish(outcome: HandoffOutcome) {
    if (this.#ended) return;
    this.#ended = true;
    const ending = this.#ending();
    // Marks what they typed into as theirs and arms the scrubber before anything else reads it.
    await this.#stream.close().catch(() => undefined);
    await this.#hooks.end(outcome, ending);
  }

  /** One upstream message, already parsed. Input past the limits is refused by the adapter. */
  async receive(message: Upstream) {
    if (this.#ended) return;
    // A watching screen sends nothing to the page: acks pace its frames, and Take over asks.
    const take = this.#hooks.take;
    if (take !== undefined) {
      if (message.t === "ack") this.#stream.ack(message.seq, message.rtt);
      if (message.t === "take") await take();
      return;
    }
    switch (message.t) {
      case "tap":
        this.#hooks.active();
        await this.#stream.tap(message.x, message.y);
        this.#noteCommit();
        return;
      case "touch":
        this.#hooks.active();
        await this.#stream.touch(message.phase, message.points);
        if (message.phase === "end") this.#noteCommit();
        return;
      case "text":
        this.#hooks.active();
        await this.#stream.insertText(message.s);
        return;
      case "key":
        this.#hooks.active();
        await this.#stream.key(message.k);
        this.#noteCommit();
        return;
      case "scroll":
        this.#hooks.active();
        await this.#stream.scroll(message.dy);
        return;
      case "ack":
        this.#stream.ack(message.seq, message.rtt);
        return;
      case "blur":
        await this.#stream.blur(message.seq);
        return;
      case "back":
        this.#hooks.active();
        await this.#stream.back();
        return;
      case "save":
        this.#keep = message.keep;
        return;
      case "more_time":
        if (await this.#hooks.extend()) {
          this.#hooks.send(
            JSON.stringify({ t: "extended" } satisfies Downstream)
          );
        }
        return;
      case "done":
        await this.#finish("handed_back");
        return;
      case "stop":
        await this.#finish("cancelled");
        return;
      case "mine":
        await this.#finish("finished_by_person");
        return;
      case "take":
        // Already theirs.
        return;
      case "file":
        this.#hooks.active();
        await this.#filePart(message);
        return;
    }
  }

  /**
   * One part of their file: parts come in order, and once the whole of it is here it goes into
   * the field whose chooser the page opened. A part out of order drops what came before it.
   */
  async #filePart(part: Extract<Upstream, { readonly t: "file" }>) {
    const refuse = () => {
      this.#file = undefined;
      this.#hooks.send(
        JSON.stringify({
          t: "notice",
          code: "file_refused",
          text: this.#hooks.noticeText("file_refused"),
        } satisfies Downstream)
      );
    };
    if (part.at === 0) {
      this.#file = {
        name: part.name,
        type: part.type,
        size: part.size,
        parts: [],
        received: 0,
      };
    }
    const file = this.#file;
    if (
      !file ||
      part.at !== file.received ||
      part.size !== file.size ||
      part.name !== file.name
    ) {
      refuse();
      return;
    }
    const bytes = Buffer.from(part.data, "base64");
    file.received += bytes.byteLength;
    if (file.received > file.size) {
      refuse();
      return;
    }
    file.parts.push(bytes);
    if (file.received < file.size) return;
    this.#file = undefined;
    if (!this.#stream.chooseFile) {
      refuse();
      return;
    }
    try {
      await this.#stream.chooseFile({
        name: file.name,
        mediaType: file.type === "" ? "application/octet-stream" : file.type,
        bytes: new Uint8Array(Buffer.concat(file.parts)),
      });
    } catch {
      refuse();
    }
  }

  /** Mode lines the server sends this screen, such as Take over going through. */
  tell(message: Downstream) {
    this.#hooks.send(JSON.stringify(message));
  }

  /** The socket closed or the row moved on: let the stream go, with nothing kept. */
  async drop() {
    this.#ended = true;
    await this.#stream.close().catch(() => undefined);
  }
}
