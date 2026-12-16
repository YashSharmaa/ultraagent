/**
 * The rotating greetings (the persona round, R2; decisions PSB1 to PSB8). The founder's words on the
 * one fixed welcome back ("{{name}} here, your AI agent. What's on your plate today?"): "it should
 * say something fun every time". So the lines a person meets most often on the way in and on a bare hello come from closed
 * sets of our own, reviewed like any copy (G1), in `copy.greetings`: the welcome back after a stop
 * and a start, the first welcome's question, the later hello's question and the thanks for a year.
 *
 * Fixed words a model never writes, so they cannot drift or repeat a stock joke (F15). Each is
 * written in English, Hindi and Hinglish, and goes out in the language they wrote in. A set is a
 * numbered list: the number rides on the delivery key (`:w3`), so the next pick leaves out the one
 * sent last and no words are kept for it, as the pre-call nudge's warm lines do (PCN7).
 *
 * Validation holds every line to what the output guard and the voice trims let through whole: no
 * feeling, body, person or relation, no "always here", no stock opener or closer, no emoji, one
 * bubble, and only `{{name}}` (the product's, never typed) and `{{person}}` (their first name).
 * Who gets a line and who gets today's plain one is decided where the person is known
 * (`agent/lib/messaging/greetings.ts`). Pure.
 */
import { z } from "zod";
import { languageKeyOf } from "./language";
import { guardOutput } from "./output-guard";
import { saysAlwaysOn, voiceTrims } from "./eq/voice";

/** The four parts of a day a line may be about. Unknown hours get only the lines for any hour. */
const dayParts = ["morning", "afternoon", "evening", "night"] as const;
export type DayPart = (typeof dayParts)[number];

/** A stand-in for each placeholder, so a line is checked as it would be read. */
const sample = { name: "Product", person: "Sam" } as const;

function filled(line: string) {
  return line
    .replaceAll("{{name}}", sample.name)
    .replaceAll("{{person}}", sample.person);
}

/** Whether the guard and the voice trims would send the line exactly as written. */
export function passesUnchanged(line: string) {
  const text = filled(line);
  if (guardOutput(text, { honest: "-", noFeelings: "-" }).breaches.length > 0) {
    return false;
  }
  if (saysAlwaysOn(text)) return false;
  const voiced = voiceTrims(text, {
    mode: "plain",
    stock: true,
    opens: true,
    closes: true,
    referral: () => false,
  });
  return voiced.trims.length === 0 && voiced.text === text;
}

/** One line in one language: one bubble, our placeholders only, no emoji, sent as written. */
const lineText = z
  .string()
  .min(1)
  // Under a bubble's soft size, so it is always one bubble (`bubbleLimits`).
  .max(180)
  .refine((line) => !/[\n\r]/u.test(line), { message: "One line, no break." })
  .refine((line) => !/\p{Extended_Pictographic}/u.test(line), {
    message: "No emoji: a greeting can land the day after hard news.",
  })
  .refine(
    (line) =>
      [...line.matchAll(/\{\{(\w+)\}\}/gu)].every(
        ([, name]) => name === "name" || name === "person"
      ),
    { message: "Only {{name}} and {{person}}." }
  )
  .refine(passesUnchanged, {
    message:
      "A greeting cannot claim a feeling, a body or a person, say it is always there, or be all stock: the guard or the voice trims would change it.",
  });

const greetingLineSchema = z
  .strictObject({
    en: lineText,
    hinglish: lineText,
    /** Hindi, in Devanagari. */
    hindi: lineText,
    /** Said only at this part of their day. Left out, at any hour. */
    when: z.enum(dayParts).optional(),
  })
  .refine(
    (line) =>
      new Set(
        [line.en, line.hinglish, line.hindi].map((text) =>
          text.includes("{{person}}")
        )
      ).size === 1,
    { message: "Every language names them, or none does." }
  );

export type GreetingLine = z.infer<typeof greetingLineSchema>;

/** A line for any hour and anyone, which every set needs two of so the last can be left out. */
function anytime(line: GreetingLine) {
  return line.when === undefined && !line.en.includes("{{person}}");
}

const greetingSet = z
  .array(greetingLineSchema)
  .max(20)
  .refine((lines) => lines.length === 0 || lines.filter(anytime).length >= 2, {
    message:
      "A set needs at least two lines for any hour and anyone, so the one sent last can be left out.",
  })
  .default([]);

/** A question said word for word after a model's hello: it never names them. */
const askSet = greetingSet.refine(
  (lines) => lines.every((line) => !line.en.includes("{{person}}")),
  { message: "A question names nobody." }
);

/** Empty sets say today's plain line, as a deployment that writes none does. */
export const greetingCopySchema = z.strictObject({
  /** After a stop and a start, in place of `onboarding.welcomeBack`. */
  welcomeBack: greetingSet,
  /** The first welcome's question, in place of `onboarding.welcomeAsk`. */
  welcomeAsk: askSet,
  /** The later bare hello's question, said word for word after the model's hello. */
  helloAsk: askSet,
  /** The thanks for their year, in place of `age.thanks`. */
  ageThanks: askSet,
});

type GreetingCopy = z.infer<typeof greetingCopySchema>;
export type GreetingPart = keyof GreetingCopy;

/** The part of the day an hour (0 to 23) falls in, by the hour each part starts. */
export function dayPartOf(
  hour: number,
  starts: Readonly<Record<DayPart, number>>
): DayPart {
  const { morning, afternoon, evening, night } = starts;
  if (hour >= morning && hour < afternoon) return "morning";
  if (hour >= afternoon && hour < evening) return "afternoon";
  if (hour >= evening && hour < night) return "evening";
  return "night";
}

/** A stable spread of a key over a set's lines: the same key, the same pick, in any process. */
export function spread(text: string) {
  let hash = 0;
  for (const char of text)
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash;
}

/** The line's words in the language they wrote in: Hindi, Hinglish, or English for the rest. */
function inTheirLanguage(line: GreetingLine, words: string) {
  const key = languageKeyOf(words);
  if (key === "Devanagari") return line.hindi;
  if (key === "hinglish") return line.hinglish;
  return line.en;
}

/**
 * Which line of a set goes, and its number for the key: one for this part of their day or any
 * hour, naming them only where a name is known, never the one sent last, spread by `key`. The
 * words are in their language with `{{person}}` filled; `{{name}}` is left for the caller's
 * `fillName`. Undefined for an empty set, where today's plain line goes.
 */
export function pickGreeting(input: {
  readonly set: readonly GreetingLine[];
  /** What varies between two greetings to the same person: the event or the time. */
  readonly key: string;
  /** The number of the one sent last, where it is known. */
  readonly last?: number | undefined;
  /**
   * The numbers sent most recently, newest first (PSV6): left out too while lines for their hour
   * remain, so a line does not come back within a few visits. The newest is always left out.
   */
  readonly recent?: readonly number[] | undefined;
  readonly dayPart?: DayPart | undefined;
  /** Their first name, cleaned, where their channel or they gave one. */
  readonly person?: string | undefined;
  /** What they just wrote, which says what language the line goes out in. */
  readonly words: string;
}): { readonly index: number; readonly text: string } | undefined {
  const fits = input.set
    .map((line, index) => ({ line, index }))
    .filter(
      ({ line }) =>
        (line.when === undefined || line.when === input.dayPart) &&
        (input.person !== undefined || !line.en.includes("{{person}}"))
    );
  const newest = input.last ?? input.recent?.[0];
  const avoid = new Set([
    ...(input.recent ?? []),
    ...(newest === undefined ? [] : [newest]),
  ]);
  const fresh = fits.filter(({ index }) => !avoid.has(index));
  const open = fits.filter(({ index }) => index !== newest);
  const pool = fresh.length > 0 ? fresh : open.length > 0 ? open : fits;
  const chosen = pool[spread(input.key) % Math.max(pool.length, 1)];
  if (chosen === undefined) return undefined;
  return {
    index: chosen.index,
    text: inTheirLanguage(chosen.line, input.words).replaceAll(
      "{{person}}",
      input.person ?? ""
    ),
  };
}

/** A greeting's number in its delivery key (`:w3`), and back, so the last is read from the ledger. */
export function greetingSuffix(index: number | undefined) {
  return index === undefined ? ":n" : `:w${String(index)}`;
}

export function greetingOfKey(key: string): number | undefined {
  const index = /:w(\d{1,2})$/u.exec(key)?.[1];
  return index === undefined ? undefined : Number(index);
}

/**
 * The number of the newest line of a set found in what we said, newest first, for a line said
 * inside a model's reply (the later hello's question), which has no key of its own.
 */
export function lastGreetingIn(
  set: readonly GreetingLine[],
  saidNewestFirst: readonly string[],
  name: string
): number | undefined {
  return recentGreetingsIn(set, saidNewestFirst, name, 1)[0];
}

/** The numbers of the newest lines of a set found in what we said, newest first, at most `most`. */
export function recentGreetingsIn(
  set: readonly GreetingLine[],
  saidNewestFirst: readonly string[],
  name: string,
  most: number
): readonly number[] {
  const found: number[] = [];
  for (const said of saidNewestFirst) {
    if (found.length >= most) break;
    const index = set.findIndex((line) =>
      [line.en, line.hinglish, line.hindi].some((text) =>
        said.includes(text.replaceAll("{{name}}", name))
      )
    );
    if (index >= 0 && !found.includes(index)) found.push(index);
  }
  return found;
}
