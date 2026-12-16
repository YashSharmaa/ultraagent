/**
 * The quarantined reader (decision PV4, CaMeL's Q-LLM): typed fields taken out of something
 * untrusted by a reader that has no tools and whose answer is only data. What it hands back is
 * checked against the field's type, an identifier it names must be written in the source (a
 * reader cannot make one up), and every field is registered untrusted with its source, so it can
 * be shown and chosen but never steers an act by itself.
 *
 * A choice closes the loop (PV5): options shown to them word for word, and their pick in their
 * own words this turn, endorse that one option's values, which is what "book the second one" and
 * "the 7:30 slot" mean. The others stay untrusted.
 *
 * The reader itself is passed in: the composition root hands it the memory route's model with
 * the data framed as data (as AM6), or `patternReader` below, which needs no model.
 */
import { z } from "zod";
import { identifierForms, numbersWritten, timesWritten } from "./forms";
import type { Readers, UntrustedVia } from "./labels";
import type { ValueFlow } from "./values";

const fieldKindSchema = z.enum([
  "email",
  "phone",
  "url",
  "amount",
  "time",
  "date",
  "label",
]);
export type FieldKind = z.infer<typeof fieldKindSchema>;

export interface FieldSpec {
  readonly name: string;
  readonly kind: FieldKind;
  /** Up to this many values; a list of slots or prices. */
  readonly many?: number | undefined;
}

/** A reader with no tools: text in, raw fields out. Whatever it says is checked here. */
export type QuarantinedReader = (request: {
  readonly text: string;
  readonly fields: readonly FieldSpec[];
}) => Promise<RawFields>;

/** What a reader hands back, before each value is checked against its field's type. */
const rawFieldsSchema = z.record(
  z.string(),
  z.union([z.string(), z.array(z.string())])
);
type RawFields = z.infer<typeof rawFieldsSchema>;

export interface ExtractedValue {
  readonly handle: string;
  readonly text: string;
}

const labelChars = 80;

const checkers: Readonly<Record<FieldKind, z.ZodType<string>>> = {
  email: z.email(),
  phone: z.string().regex(/^\+?[\d\s()-]{7,20}$/u),
  url: z.url({ protocol: /^https?$/u }),
  amount: z.string().regex(/^[^\n]{0,8}\d[\d.,\s]*[^\n]{0,8}$/u),
  time: z.string().regex(/^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/iu),
  date: z
    .string()
    .regex(
      /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/u
    ),
  // One line, short: a restaurant's name, a dish, a seat. Never instructions-length text.
  label: z
    .string()
    .min(1)
    .max(labelChars)
    .regex(/^[^\n\r]+$/u),
};

function digitsOf(text: string) {
  return text.replaceAll(/\D/gu, "");
}

/** Whether the source holds this value, so the reader did not invent it. */
function writtenIn(kind: FieldKind, value: string, source: string) {
  const lower = source.toLowerCase();
  switch (kind) {
    case "email":
    case "url":
      return lower.includes(value.toLowerCase().replace(/\/$/u, ""));
    case "phone":
      return digitsOf(source).includes(digitsOf(value));
    case "amount": {
      const wanted = numbersWritten(value);
      const had = new Set(numbersWritten(source));
      return wanted.length > 0 && wanted.every((one) => had.has(one));
    }
    case "time": {
      const wanted = timesWritten(
        /\d:\d|am|pm/iu.test(value) ? value : `${value}:00`
      );
      const had = new Set(timesWritten(source));
      return wanted.length > 0 && wanted.every((one) => had.has(one));
    }
    case "date":
    case "label":
      // A date can be reworded ("Sat 15th"), and a label is free: both stay untrusted anyway.
      return true;
  }
  return false;
}

/**
 * Take typed fields out of untrusted text and register each, untrusted, on the flow. Anything
 * that fails its type, or names an identifier the text does not hold, is dropped and counted.
 */
export async function extractFrom(
  flow: ValueFlow,
  reader: QuarantinedReader,
  source: {
    readonly text: string;
    readonly via: UntrustedVia;
    readonly readers: Readers;
  },
  fields: readonly FieldSpec[]
) {
  // A reader is a model: what it says is parsed here, and anything not strings is nothing.
  const raw = rawFieldsSchema
    .catch({})
    .parse(await reader({ text: source.text, fields }));
  const values: Record<string, ExtractedValue[]> = {};
  let dropped = 0;
  for (const field of fields) {
    const answer = raw[field.name];
    const listed = Array.isArray(answer)
      ? answer
      : answer === undefined
        ? []
        : [answer];
    const kept: ExtractedValue[] = [];
    for (const item of listed.slice(0, field.many ?? 1)) {
      const checked = checkers[field.kind].safeParse(item.trim());
      if (
        !checked.success ||
        !writtenIn(field.kind, checked.data, source.text)
      ) {
        dropped += 1;
        continue;
      }
      kept.push({
        text: checked.data,
        handle: flow.extracted(checked.data, source.via, source.readers),
      });
    }
    values[field.name] = kept;
  }
  dropped += Math.max(
    0,
    Object.keys(raw).filter(
      (name) => !fields.some((field) => field.name === name)
    ).length
  );
  return { values, dropped };
}

/**
 * A reader that needs no model: emails, phones, addresses, amounts and times by pattern, as they
 * are written. Labels and dates need the model reader; this one leaves them out.
 */
export const patternReader: QuarantinedReader = async ({ text, fields }) => {
  const found: RawFields = {};
  for (const field of fields) {
    const many = field.many ?? 1;
    switch (field.kind) {
      case "email":
        found[field.name] = identifierForms(text)
          .map((form) => form.slice("id:".length))
          .filter((one) => one.includes("@"))
          .slice(0, many);
        break;
      case "phone":
        found[field.name] = (
          text.match(/\+?\d[\d\s()-]{6,18}\d/gu) ?? []
        ).slice(0, many);
        break;
      case "url":
        found[field.name] = (
          text.match(/https?:\/\/[^\s"'<>()]+/gu) ?? []
        ).slice(0, many);
        break;
      case "amount":
        found[field.name] = (
          text.match(
            /(?:₹|\$|€|£|rs\.?\s?|inr\s?|usd\s?|aud\s?)\d[\d,]*(?:\.\d{1,2})?/giu
          ) ?? []
        ).slice(0, many);
        break;
      case "time":
        found[field.name] = (
          text.match(
            /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/giu
          ) ?? []
        ).slice(0, many);
        break;
      default:
        break;
    }
  }
  return found;
};

/**
 * Options shown to them word for word, and the one they picked: that option's handle is endorsed
 * (PV5). The pick is a 1-based number or the option's text in their own words this turn; anything
 * else, or two options matching, endorses nothing and the call asks as before.
 */
export function endorseChoice(
  flow: ValueFlow,
  shownOptions: readonly ExtractedValue[],
  ownThisTurn: string
): ExtractedValue | undefined {
  const said = ownThisTurn.toLowerCase();
  const ordinal =
    /\b(?:the\s+)?(?<number>\d{1,2})(?![:.]\d)(?:st|nd|rd|th)?\b|\b(?<word>first|second|third|fourth|fifth|pehla|doosra|teesra)\b/iu.exec(
      said
    );
  const words: ReadonlyMap<string, number> = new Map([
    ["first", 1],
    ["second", 2],
    ["third", 3],
    ["fourth", 4],
    ["fifth", 5],
    ["pehla", 1],
    ["doosra", 2],
    ["teesra", 3],
  ]);
  const saidTimes = new Set(timesWritten(said));
  const byText = shownOptions.filter(
    (option) =>
      said.includes(option.text.toLowerCase()) ||
      timesWritten(option.text).some((time) => saidTimes.has(time))
  );
  let picked: ExtractedValue | undefined;
  if (byText.length === 1) picked = byText[0];
  else if (byText.length === 0 && ordinal?.groups) {
    const number = ordinal.groups.word
      ? words.get(ordinal.groups.word.toLowerCase())
      : Number(ordinal.groups.number);
    picked =
      number !== undefined && number >= 1 && number <= shownOptions.length
        ? shownOptions[number - 1]
        : undefined;
  }
  if (!picked) return undefined;
  return { text: picked.text, handle: flow.endorse(picked.handle) };
}
