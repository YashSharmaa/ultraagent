/**
 * Portfolio updates (8G; GAP-90, W-34 to W-36): which of their companies sent this month's update
 * and which did not, each update's numbers into a sheet with the mail each came from, and a flag
 * where runway is under six months. A model reads one update mail and says each number with the
 * words it read it from; here, in code, a number stands only where those words are in the mail and
 * the number is in them. A number the mail did not give stays blank and is never worked out or
 * guessed. The sheet is their own file, sent to them, and the numbers are their founders' claims.
 * Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import type { SheetSpecInput } from "../ports/document";

const name = z.string().trim().min(1).max(120);

/** A portfolio company as they keep it: its name, and the domain its founders write from. */
export const portfolioCompanySchema = z.strictObject({
  name,
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u),
  /** Who sends the update, where they said: the founder's address. */
  contact: formats.email().max(254).optional(),
});
export type PortfolioCompany = z.infer<typeof portfolioCompanySchema>;

/** A mail as the matching reads it: who, when, what about. Someone else's words. */
export interface UpdateMail {
  readonly messageId: string;
  readonly threadId: string;
  readonly from: string | undefined;
  readonly subject: string | undefined;
  /** Epoch ms. */
  readonly at: number;
}

const updateWords =
  /\b(?:update|updates|investor|monthly|quarterly|month|report|kpis?|metrics|newsletter)\b/iu;

function domainOf(from: string | undefined) {
  const address = /<([^>]+)>/u.exec(from ?? "")?.[1] ?? from ?? "";
  return address.split("@")[1]?.trim().toLowerCase().replace(/>$/u, "");
}

/** Whether a mail is this company's update: from its domain, and worded as an update. */
function isUpdateFrom(company: PortfolioCompany, mail: UpdateMail) {
  const domain = domainOf(mail.from);
  const fromThem =
    domain !== undefined &&
    (domain === company.domain || domain.endsWith(`.${company.domain}`));
  return fromThem && updateWords.test(mail.subject ?? "");
}

export interface UpdateStatus {
  readonly company: PortfolioCompany;
  /** The newest update since the window opened, or nothing. */
  readonly update: UpdateMail | undefined;
}

/** Each company, with its newest update in the window, those who sent first by date. */
export function updatesOf(
  companies: readonly PortfolioCompany[],
  mail: readonly UpdateMail[],
  since: number
): readonly UpdateStatus[] {
  return companies
    .map((company) => ({
      company,
      update: mail
        .filter((one) => one.at >= since && isUpdateFrom(company, one))
        .toSorted((left, right) => right.at - left.at)[0],
    }))
    .toSorted(
      (left, right) =>
        Number(right.update !== undefined) -
          Number(left.update !== undefined) ||
        (left.update?.at ?? 0) - (right.update?.at ?? 0) ||
        left.company.name.localeCompare(right.company.name)
    );
}

// The numbers ---------------------------------------------------------------------------------

const figure = z
  .object({
    value: z.number().nullable().catch(null),
    quote: z.string().trim().max(200).nullable().catch(null),
  })
  .nullable()
  .catch(null);

/** What the reader model answers for one update mail. */
export const updateReadingSchema = z.object({
  currency: z.string().trim().max(3).nullable().catch(null),
  revenue: figure,
  burn: figure,
  runwayMonths: figure,
  headcount: figure,
});
export type UpdateReading = z.infer<typeof updateReadingSchema>;

export interface UpdateNumbers {
  readonly currency: string | undefined;
  readonly revenue: number | undefined;
  readonly burn: number | undefined;
  readonly runwayMonths: number | undefined;
  readonly headcount: number | undefined;
  /** Numbers the model gave that are not in the mail's own words, so they were left out. */
  readonly dropped: number;
}

const plain = (text: string) =>
  text.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();

/** What a written multiplier makes a number: 12k, 2.5M, 3 Cr, 50L, 1.2bn. */
const multipliers: ReadonlyMap<string, number> = new Map([
  ["k", 1e3],
  ["thousand", 1e3],
  ["m", 1e6],
  ["mn", 1e6],
  ["mm", 1e6],
  ["million", 1e6],
  ["b", 1e9],
  ["bn", 1e9],
  ["billion", 1e9],
  ["l", 1e5],
  ["lakh", 1e5],
  ["lakhs", 1e5],
  ["lac", 1e5],
  ["lacs", 1e5],
  ["cr", 1e7],
  ["crore", 1e7],
  ["crores", 1e7],
]);

/**
 * Every number a quote writes, as a person reads it (A2B12): its grouping, Western (1,200,000) or
 * Indian (1,20,00,000), and its multiplier, so "$12k" is 12,000 and "15 months" is 15.
 */
function numbersIn(quote: string): readonly number[] {
  const written =
    /(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d+))?\s?(k|thousand|mn|mm|million|m|bn|billion|b|lakhs?|lacs?|l|crores?|cr)?(?![\p{L}\d])/giu;
  return [...quote.matchAll(written)].map((match) => {
    const whole = (match[1] ?? "").replaceAll(",", "");
    const value = Number(`${whole}.${match[2] ?? "0"}`);
    const by =
      match[3] === undefined
        ? 1
        : (multipliers.get(match[3].toLowerCase()) ?? 1);
    return value * by;
  });
}

/** A figure the quote writes, to a rounding: "$1.2M" stands for 1,234,567 and not for 1,300,000. */
function writes(quote: string, value: number) {
  const wanted = Math.abs(value);
  return numbersIn(quote).some(
    (written) => Math.abs(written - wanted) <= written * 0.005 + 1e-9
  );
}

/**
 * A figure stands where its quote is in the mail and writes that very number, so "runway of 15
 * months" stands as 15 and neither a 5 nor a 7 the model worked out from cash and burn does.
 */
function stands(
  mail: string,
  one: z.infer<typeof figure>,
  label: RegExp
): number | undefined | "dropped" {
  if (!one || one.value === null) return undefined;
  if (!one.quote) return "dropped";
  const quote = plain(one.quote);
  if (!plain(mail).includes(quote) || !label.test(quote)) return "dropped";
  return writes(quote, one.value) ? one.value : "dropped";
}

/** The signs a currency is written with, beside its code. "$" is every dollar's. */
const currencySigns: ReadonlyMap<string, readonly string[]> = new Map([
  ["USD", ["$", "us$", "usd"]],
  ["AUD", ["$", "a$", "au$", "aud"]],
  ["CAD", ["$", "c$", "cad"]],
  ["NZD", ["$", "nz$", "nzd"]],
  ["SGD", ["$", "s$", "sgd"]],
  ["HKD", ["$", "hk$", "hkd"]],
  ["INR", ["₹", "rs", "rs.", "inr", "lakh", "lakhs", "crore", "crores"]],
  ["EUR", ["€", "eur"]],
  ["GBP", ["£", "gbp"]],
  ["JPY", ["¥", "jpy"]],
]);

/** The currency the model named, kept only where a quote that stood shows it (A2B12). */
function shownCurrency(
  currency: string | null,
  kept: readonly string[]
): string | undefined {
  if (currency === null) return undefined;
  const code = currency.toUpperCase();
  const signs = currencySigns.get(code) ?? [code.toLowerCase()];
  const shown = kept.some((quote) => {
    const said = plain(quote);
    return signs.some((sign) =>
      /^[\p{L}.]+$/u.test(sign)
        ? new RegExp(
            `(?<![\\p{L}])${sign.replaceAll(".", "\\.")}(?![\\p{L}])`,
            "u"
          ).test(said)
        : said.includes(sign)
    );
  });
  return shown ? code : undefined;
}

/** The words each number's quote has to name it by, so a burn is not read as a runway. */
const labels = {
  revenue: /revenue|mrr|arr|sales|gmv|income|bookings|turnover/iu,
  burn: /burn|spend|net loss|outflow|expenses/iu,
  runwayMonths: /runway|months? of (?:cash|money)/iu,
  headcount: /team|people|employees|headcount|staff|fte|hires?\b/iu,
} as const;

export function checkedNumbers(
  mail: string,
  reading: UpdateReading
): UpdateNumbers {
  let dropped = 0;
  const kept: string[] = [];
  const take = (one: z.infer<typeof figure>, label: RegExp) => {
    const value = stands(mail, one, label);
    if (value === "dropped") {
      dropped += 1;
      return undefined;
    }
    if (value !== undefined && one?.quote) kept.push(one.quote);
    return value;
  };
  const numbers = {
    revenue: take(reading.revenue, labels.revenue),
    burn: take(reading.burn, labels.burn),
    runwayMonths: take(reading.runwayMonths, labels.runwayMonths),
    headcount: take(reading.headcount, labels.headcount),
  };
  return {
    currency: shownCurrency(reading.currency, kept),
    ...numbers,
    dropped,
  };
}

/** Runway under this many months is said in the sheet and in one line in chat (W-35). */
export const shortRunwayMonths = 6;

export interface SheetRow {
  readonly company: string;
  readonly numbers: UpdateNumbers | undefined;
  /** The mail each number came from, said and linked. */
  readonly source:
    | { readonly said: string; readonly link: string | undefined }
    | undefined;
}

/**
 * The workbook spec: one row per company, a blank where its update did not say, its source beside
 * it, runway under six months flagged and toned, and the companies that sent nothing listed as
 * such. Every cell is text or a number: nothing in it runs.
 */
export interface UpdatesSheet {
  readonly sheet: SheetSpecInput;
  /** The companies whose runway, as their update says it, is under six months. */
  readonly shortRunway: readonly string[];
}

export function updatesSheet(input: {
  readonly month: string;
  readonly rows: readonly SheetRow[];
}): UpdatesSheet {
  const flagged: { row: number; reason: string }[] = [];
  const shortRunway: string[] = [];
  const rows = input.rows.map((row, index) => {
    const numbers = row.numbers;
    if (
      numbers?.runwayMonths !== undefined &&
      numbers.runwayMonths < shortRunwayMonths
    ) {
      flagged.push({
        row: index,
        reason: `Runway under ${String(shortRunwayMonths)} months, as the update says`,
      });
      shortRunway.push(row.company);
    }
    return [
      row.company,
      numbers?.revenue ?? null,
      numbers?.burn ?? null,
      numbers?.runwayMonths ?? null,
      numbers?.headcount ?? null,
      numbers?.currency ?? null,
      row.source?.said ?? "No update this month",
      row.source?.link ?? null,
    ];
  });
  return {
    sheet: {
      name: input.month.slice(0, 31),
      columns: [
        { header: "Company" },
        { header: "Revenue", kind: "number" },
        { header: "Burn", kind: "number" },
        { header: "Runway (months)", kind: "number" },
        { header: "Headcount", kind: "number" },
        { header: "Currency" },
        { header: "Source", wrap: true },
        { header: "Mail" },
      ],
      rows,
      flagged,
    },
    shortRunway,
  };
}

// The card -----------------------------------------------------------------------------------------

export interface ChaseRow {
  readonly company: string;
  /** Epoch ms of its update, where one came. */
  readonly receivedAt: number | undefined;
  readonly nudged: boolean;
}

function dayOf(at: number, zone: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone ?? "UTC",
      day: "numeric",
      month: "short",
    }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

/**
 * Who sent and who did not, ticking off in place as updates arrive (W-34): one line per company,
 * the senders with their dates, and one button that drafts the nudges for the rest.
 */
export function drawChaseCard(input: {
  readonly month: string;
  readonly rows: readonly ChaseRow[];
  readonly zone: string | undefined;
  /** The nudge button's value, where a tap comes back to us. */
  readonly nudgeKey: string | undefined;
}) {
  const sent = input.rows.filter((row) => row.receivedAt !== undefined);
  const waiting = input.rows.filter((row) => row.receivedAt === undefined);
  const lines = [
    `Portfolio updates for ${input.month}: ${String(sent.length)} of ${String(input.rows.length)} sent.`,
    ...sent.map(
      (row) => `✓ ${row.company}, ${dayOf(row.receivedAt ?? 0, input.zone)}`
    ),
    ...waiting.map(
      (row) => `· ${row.company}: not yet${row.nudged ? " (nudged)" : ""}`
    ),
  ];
  const content = lines.join("\n");
  const unnudged = waiting.some((row) => !row.nudged);
  return {
    text: content,
    content,
    buttons:
      input.nudgeKey !== undefined && unnudged
        ? [
            [
              {
                kind: "callback" as const,
                label: "Draft the nudges",
                value: input.nudgeKey,
              },
            ],
          ]
        : undefined,
    settled: waiting.length === 0,
  };
}
