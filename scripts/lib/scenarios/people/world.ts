/**
 * What the people-messaging lane hands each of its scenario files (`scripts/e2e-people.ts`, builder
 * `receive`, PXV): the made-up people, the real server's two ways in (Telegram and Linq, both
 * fakes), a scripted model, a Jev that reads as each scenario says, and SQL against the lane's own
 * throwaway Postgres. Nothing here reaches a real person or a real vendor.
 */
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import type { FakeTelegramCall } from "../../../../tests/helpers/fake-telegram.ts";

/** One step of the scripted model: words, or a call of the first offered tool that matches. */
export type ModelStep =
  | { readonly say: string }
  | { readonly call: RegExp; readonly args: JsonObject };

export const say = (text: string): ModelStep => ({ say: text });
export const call = (name: RegExp, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

/** A made-up person on Telegram, by their chat id. */
export interface TelegramPerson {
  readonly kind: "telegram";
  readonly id: number;
  readonly name: string;
  readonly phone: string;
}

/** A made-up person on iMessage through Linq, by their chat id and number. */
interface LinqPerson {
  readonly kind: "linq";
  readonly chatId: string;
  readonly name: string;
  readonly phone: string;
}

export type Person = TelegramPerson | LinqPerson;

export interface PeopleWorld {
  readonly yash: TelegramPerson;
  readonly dhruv: TelegramPerson;
  readonly asha: LinqPerson;
  /** In India, while the others are in the United States: a cross-market pair with each of them. */
  readonly priya: TelegramPerson;

  /** Each scenario's model turns, in order, taken one per reply request. */
  readonly script: ModelStep[];
  /** How Jev reads a reply as written to its sender (`reply_to_sender`), 0 to 1. */
  replyChance: number;
  /** How Jev reads their own words as asking for something to be kept (`asks_to_keep`), 0 to 1. */
  keepChance: number;
  /** Every reply request the model was sent, as text, for what a model saw. */
  readonly modelSaw: string[];

  /** A registered scenario; `waits` names why it cannot run yet, and it is reported as waiting. */
  scenario(
    name: string,
    run: () => Promise<void>,
    waits?: string
  ): Promise<void>;

  /** Admitted through the real way in, once per run. */
  admit(person: Person): Promise<void>;
  /** What they typed, to their own chat. */
  write(person: Person, text: string, extra?: JsonObject): Promise<void>;
  /** A tap on a button the bot sent them, by its label or data. */
  tap(person: TelegramPerson, which: RegExp): Promise<void>;
  /** Everything said to them, in order. */
  said(person: Person): readonly string[];
  /** The sends to a Telegram chat, as the fake Bot API recorded them. */
  sentTo(person: TelegramPerson, method?: string): readonly FakeTelegramCall[];
  /** Waits until something new is said to them that matches, and gives it back. */
  hears(person: Person, line: RegExp, timeoutMs?: number): Promise<string>;
  /**
   * Waits until a message already sent to them is edited to say something that matches: the undo's
   * countdown, which ends as the send's own outcome where one reply holds (PX16), and gives it back.
   */
  hearsAsEdit(
    person: TelegramPerson,
    line: RegExp,
    timeoutMs?: number
  ): Promise<string>;
  /** That nothing said to them since `from` matches, after waiting `quietMs`. */
  hearsNothing(
    person: Person,
    line: RegExp,
    from: number,
    quietMs?: number
  ): Promise<void>;
  /** The minute sweep, which sends owed request cards and held lines. */
  sweep(): Promise<void>;
  /** One value from SQL, as text. */
  sql(query: string): string;
  check(condition: boolean, what: string): void;
  sleep(ms: number): Promise<void>;
  /** The undo window a plain send waits out before it goes (20 s, BD3). */
  readonly undoMs: number;
}
