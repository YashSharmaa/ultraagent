/**
 * The forms a value is compared by in the provenance layer (decision PV2): identifiers (emails,
 * handles, long numbers), whole addresses and their hosts, numbers as amounts, clock times, the
 * telling words of a name, and runs of six words for what free words carry. A value is matched
 * by these, never by "appears somewhere in", so a single shared word proves nothing. Pure.
 */
import {
  exactAddressesWrittenIn,
  identifiersIn,
  isEveryday,
  normalizedLink,
  stemOf,
  wordsOfName,
} from "../safety/saved-text";
import { normalizeHost } from "../safety/untrusted";

type FormKind = "id" | "url" | "host" | "num" | "amt" | "time" | "word" | "run";

/** One form, as `kind:value`. What is kept is only ever a digest of it. */
export type Form = `${FormKind}:${string}`;

const runLength = 6;
const maxRuns = 1500;

function hostOfAddress(address: string) {
  try {
    return normalizeHost(new URL(address).hostname).replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** Addresses, with or without a scheme, as one form each and their hosts. */
export function addressForms(text: string): readonly Form[] {
  const forms: Form[] = [];
  for (const address of exactAddressesWrittenIn(text)) {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(address)
      ? address
      : `https://${address}`;
    const host = hostOfAddress(withScheme);
    forms.push(`url:${normalizedLink(address)}`);
    if (host !== undefined) forms.push(`host:${host}`);
  }
  return forms;
}

/** Emails, handles and long numbers (phones, accounts, ids), as written once plainly. */
export function identifierForms(text: string): readonly Form[] {
  const { emails, handles, long } = identifiersIn(text);
  return [...emails, ...handles, ...long].map((one) => `id:${one}` as const);
}

const scales: ReadonlyMap<string, number> = new Map(
  Object.entries({
    k: 1000,
    thousand: 1000,
    hazar: 1000,
    hazaar: 1000,
    lakh: 100_000,
    lakhs: 100_000,
    lac: 100_000,
    crore: 10_000_000,
    cr: 10_000_000,
    m: 1_000_000,
    mn: 1_000_000,
    million: 1_000_000,
  })
);

const currencyFamilies: readonly (readonly [RegExp, string])[] = [
  [/^(?:₹|rs\.?|inr|rupees?|rupaye)$/iu, "INR"],
  [/^(?:\$|usd|cad|aud|nzd|sgd|hkd|dollars?|bucks)$/iu, "DOLLAR"],
  [/^(?:€|eur|euros?)$/iu, "EUR"],
  [/^(?:£|gbp|pounds?)$/iu, "GBP"],
  [/^(?:¥|jpy|yen|cny|rmb)$/iu, "YEN"],
  [/^(?:₺|tl|try|lira)$/iu, "TRY"],
  [/^(?:r\$|brl|reais|real)$/iu, "BRL"],
];

/** The family a currency mark or code is in: "$" could be any dollar, so it is "DOLLAR". */
export function currencyFamily(mark: string | undefined) {
  if (mark === undefined || mark === "") return undefined;
  return currencyFamilies.find(([pattern]) => pattern.test(mark.trim()))?.[1];
}

const currencyMark =
  "r\\$|₹|\\$|€|£|¥|₺|rs\\.?|inr|usd|cad|aud|nzd|sgd|hkd|eur|gbp|jpy|cny|try|brl|tl|rupees?|rupaye|dollars?|bucks|euros?|pounds?|yen|lira|reais";

/**
 * Every amount written, as the major amount it says (commas and spaces in groups dropped, one
 * scale word applied) and the currency family beside it, if any: "₹4,850" is 4850 INR,
 * "1,20,000" is 120000, "4.850,00" is 4850, "5k" is 5000, "48 EUR" is 48 EUR.
 */
function amountsWritten(text: string) {
  const pattern = new RegExp(
    `(?:(?<before>${currencyMark})\\s?)?(?<![\\p{L}\\d])(?<number>\\d{1,3}(?:[ ,.]\\d{2,3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)\\s*(?<scale>k|thousand|hazaa?r|lakhs?|lac|crore|cr|mn|million|m)?(?![\\p{L}])(?:\\s?(?<after>${currencyMark})(?![\\p{L}]))?`,
    "giu"
  );
  return [...text.matchAll(pattern)].flatMap((match) => {
    const written = match.groups?.number ?? "";
    const scale = scales.get((match.groups?.scale ?? "").toLowerCase()) ?? 1;
    // A last group of one or two digits after a mark is the fraction, whichever mark it uses.
    const fraction = /[.,](?<cents>\d{1,2})$/u.exec(written);
    const whole = (
      fraction ? written.slice(0, fraction.index) : written
    ).replaceAll(/[ ,.]/gu, "");
    const value =
      Number(whole) +
      (fraction ? Number(`0.${fraction.groups?.cents ?? "0"}`) : 0);
    const family = currencyFamily(match.groups?.before ?? match.groups?.after);
    return Number.isFinite(value) ? [{ value: value * scale, family }] : [];
  });
}

export function numbersWritten(text: string): readonly number[] {
  return amountsWritten(text).map((amount) => amount.value);
}

/**
 * `num:` for every number, and for an amount either `amt:<n>:<family>` beside its currency or
 * `amt:<n>:` bare, so a value in another currency is not vouched by the same digits (PV2).
 */
function numberForms(text: string): readonly Form[] {
  return amountsWritten(text).flatMap(({ value, family }) => [
    `num:${String(value)}` as const,
    `amt:${String(value)}:${family ?? ""}` as const,
  ]);
}

/** Clock times written, as minutes after midnight: "7:30 pm", "19:30", "7pm", "T14:00". */
export function timesWritten(text: string): readonly number[] {
  const pattern =
    /(?<![\d:+])(?<hour>[01]?\d|2[0-3])(?:[:.h](?<minute>[0-5]\d))?\s*(?<half>a\.?m\.?|p\.?m\.?|baje)?(?![\d])/giu;
  return [...text.matchAll(pattern)].flatMap((match) => {
    const { hour = "", minute, half } = match.groups ?? {};
    // A bare number is no time: only one with minutes or an am, pm or "baje".
    if (minute === undefined && half === undefined) return [];
    let hours = Number(hour) % 24;
    const lowered = (half ?? "").toLowerCase().replaceAll(".", "");
    if (lowered === "pm" && hours < 12) hours += 12;
    if (lowered === "am" && hours === 12) hours = 0;
    const minutes = hours * 60 + Number(minute ?? 0);
    // "7:30" and "7 baje" say no half of the day, so they are either.
    const either =
      (lowered === "" || lowered === "baje") && hours >= 1 && hours <= 12;
    return either ? [minutes % 720, (minutes % 720) + 720] : [minutes];
  });
}

function timeForms(text: string): readonly Form[] {
  return timesWritten(text).map(
    (minutes) => `time:${String(minutes)}` as const
  );
}

/** The telling words of a name: not everyday words, not titles, at least three letters. */
export function tellingWords(text: string): readonly string[] {
  const words = wordsOfName(text)
    .map((word) => stemOf(word.toLowerCase()))
    .filter((word) => word.length >= 3);
  const telling = words.filter((word) => !isEveryday(word));
  // A name made only of everyday words ("family", "launch") is still those words.
  return telling.length > 0 ? telling : words;
}

function wordForms(text: string): readonly Form[] {
  return [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .map(stemOf)
        .filter((word) => word.length >= 3)
    ),
  ].map((word) => `word:${word}` as const);
}

/** Runs of six words, for what free words carry of something private. */
export function runForms(text: string): readonly Form[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const runs = new Set<Form>();
  for (let at = 0; at + runLength <= words.length; at += 1) {
    runs.add(`run:${words.slice(at, at + runLength).join(" ")}`);
    if (runs.size >= maxRuns) break;
  }
  return [...runs];
}

/** Every form a text holds, for registering what was typed or read. */
export function formsOfText(
  text: string,
  { runs = false }: { readonly runs?: boolean } = {}
): readonly Form[] {
  return [
    ...identifierForms(text),
    ...addressForms(text),
    ...numberForms(text),
    ...timeForms(text),
    ...wordForms(text),
    ...(runs ? runForms(text) : []),
  ];
}
