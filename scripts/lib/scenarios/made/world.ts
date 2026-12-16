/**
 * What the made-media lane (`scripts/e2e-made.ts`) hands its scenarios: three made-up people in
 * India on Telegram, the real server's way in, a scripted model, a Jev that reads each turn as the
 * scenario says, the fake sound vendor, what the vision look at a made video's stills was sent, and
 * what reached the fake Bot API. Nothing here reaches a real person or a real vendor.
 */
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import type { FakeTelegramCall } from "../../../../tests/helpers/fake-telegram.ts";
import type { fakeSoundVendor } from "./media.ts";

/**
 * One turn of the scripted model: words, words made from what the model was sent (as a model
 * follows its tool's note), or a call of a tool by its name. A step with `when` is taken only by a
 * request that holds those words, so a photo's own turn never takes the step meant for the ask.
 */
export type ModelStep = { readonly when?: RegExp } & (
  | { readonly say: string }
  | { readonly reply: (sent: string) => string }
  | { readonly call: string; readonly args: JsonObject }
);

/** A made-up person on Telegram, by their chat id. */
export interface TelegramPerson {
  readonly id: number;
  readonly name: string;
  readonly phone: string;
}

/** What the vision look answers: fit to send, or why not. */
export interface LookVerdict {
  readonly ok: boolean;
  readonly problem?: string;
}

/** One look at a made video's stills, as it went on the wire to the fake vision model. */
export interface StillsLookSeen {
  readonly images: number;
  /** Files the route dropped from the call, each left as its note (S4). */
  readonly dropped: number;
  readonly answered: LookVerdict;
  readonly at: number;
}

export interface MadeWorld {
  /** A light turn's GIF; the founder's hard moment; the made videos. */
  readonly light: TelegramPerson;
  readonly hard: TelegramPerson;
  readonly maker: TelegramPerson;
  readonly script: ModelStep[];
  /** Every turn request the model was sent, as text. */
  readonly modelSaw: string[];
  /** Jev's answers for the turns that follow, over the defaults. */
  decides(input: {
    readonly choices?: Readonly<Record<string, string>>;
    readonly chances?: Readonly<Record<string, number>>;
  }): void;
  /** What the look answers when it saw every still; anything it could not see it refuses. */
  lookVerdict: LookVerdict;
  readonly looks: StillsLookSeen[];
  readonly sound: ReturnType<typeof fakeSoundVendor>;
  /** Searches that reached the GIF library's host, which nothing may reach for the founders. */
  readonly giphyAsked: () => number;
  /** Where each scenario keeps what arrived. */
  readonly evidence: string;
  /** The six made-up stills. */
  readonly stills: readonly Uint8Array[];

  scenario(name: string, run: () => Promise<void>): Promise<void>;
  /** What they typed, to their own chat. */
  write(person: TelegramPerson, text: string): Promise<void>;
  /** Each still as a Telegram photo, one message each, and the names they were kept under. */
  sendPhotos(person: TelegramPerson): Promise<readonly string[]>;
  /** Everything said to them in words, in order. */
  said(person: TelegramPerson): readonly string[];
  /** The sends to their chat by one Bot API method, as the fake recorded them. */
  sentTo(person: TelegramPerson, method: string): readonly FakeTelegramCall[];
  /** Waits until a send by `method` to them is more than `from`, and gives back the new one. */
  arrives(
    person: TelegramPerson,
    method: string,
    from: number,
    timeoutMs: number
  ): Promise<FakeTelegramCall>;
  /** Waits until a line said to them since `from` matches, and gives it back. */
  hears(
    person: TelegramPerson,
    line: RegExp,
    from: number,
    timeoutMs?: number
  ): Promise<string>;
  /** Waits until no request is taking a scripted step and the script is spent. */
  settle(): Promise<void>;
  check(condition: boolean, what: string): void;
  sleep(ms: number): Promise<void>;
  /** Kept notes for the report, one line each, per scenario. */
  note(line: string): void;
}
