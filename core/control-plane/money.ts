/**
 * The shape of `config/money.ts`: the tax fields an invoice takes in each market, and the money
 * desk's own clock (wave 9, 9B; decisions MO1 to MO4). It is data a founder can read and change by
 * a reviewed deploy, validated here at import, so a file that says something impossible (a rate
 * the law has no slab for, a state code that is not two digits) never boots. Nothing here decides
 * anyone's tax: it is what goes on the file, and the person checks it (section 9's red line on
 * deciding tax).
 */
import { z } from "zod";
import { formats } from "../ports/formats";

const basisPoints = z.number().int().min(0).max(10_000);
const minute = z
  .number()
  .int()
  .min(0)
  .max(24 * 60 - 1);
const words = z.string().trim().min(1).max(200);

/** One state or union territory as its GST state code names it, and whether it levies UTGST. */
const gstStateSchema = z.strictObject({
  name: words,
  /** A union territory with no legislature charges UTGST where a state charges SGST. */
  utgst: z.boolean().default(false),
});

/** India: CGST and SGST (or UTGST) inside one state, IGST across states (CGST Rules, rule 46). */
const gstIndiaSchema = z.strictObject({
  kind: z.literal("gst-india"),
  currency: z.literal("INR"),
  /** What a registered supplier's invoice is called. */
  title: words,
  /** Without a GSTIN no tax is charged, and the file is a plain invoice that says why. */
  titleUnregistered: words,
  idLabel: z.literal("GSTIN"),
  /** The slabs an invoice may carry, in basis points (1800 is 18%). */
  ratesBp: z.array(basisPoints).min(1),
  defaultRateBp: basisPoints,
  /** An invoice number's most characters, letters, digits, `-` and `/` only (rule 46(b)). */
  numberMaxLength: z.number().int().min(4).max(30),
  dueDays: z.number().int().min(0).max(120),
  /** The state codes a GSTIN starts with, and their names for "place of supply". */
  states: z.record(z.string().regex(/^\d{2}$/u), gstStateSchema),
  /** Lines every GST invoice carries, whatever it is for. */
  footer: z.array(words).max(6),
  /** Where these rates were read, and when, for the founders' next look. */
  readFrom: z.url(),
  readOn: formats.isoDate(),
});

/** Australia: GST at one rate, the seller's ABN, the buyer named at or above a total. */
const gstAustraliaSchema = z.strictObject({
  kind: z.literal("gst-australia"),
  currency: z.literal("AUD"),
  title: words,
  titleUnregistered: words,
  idLabel: z.literal("ABN"),
  rateBp: basisPoints,
  /** At or above this total, GST in, the buyer's identity or ABN must be on it (ATO). */
  buyerNamedFromMinor: z.number().int().positive(),
  dueDays: z.number().int().min(0).max(120),
  footer: z.array(words).max(6),
  readFrom: z.url(),
  readOn: formats.isoDate(),
});

/** Anywhere we know no invoice tax: a plain invoice, with a rate only where they give one. */
const noInvoiceTaxSchema = z.strictObject({
  kind: z.literal("none"),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  title: words,
  dueDays: z.number().int().min(0).max(120),
  footer: z.array(words).max(6),
});

const invoiceTaxSchema = z.discriminatedUnion("kind", [
  gstIndiaSchema,
  gstAustraliaSchema,
  noInvoiceTaxSchema,
]);
export type InvoiceTax = z.infer<typeof invoiceTaxSchema>;

export const moneyDeskConfigSchema = z
  .strictObject({
    /** Each market's invoice tax, by market id. A market not named makes a plain invoice. */
    invoiceTax: z.record(z.string().min(2).max(8), invoiceTaxSchema),
    /** The weekly money card: the day (1 is Monday, ISO) and the minute of their day it goes. */
    card: z.strictObject({ weekday: z.number().int().min(1).max(7), minute }),
    /** A regular payee's reminder goes at this minute of its day, their time. */
    payeeMinute: minute,
    /** An invoice's chasers: the first so many days after it was due, then every so many, at most. */
    chasers: z.strictObject({
      firstAfterDays: z.number().int().min(0).max(30),
      everyDays: z.number().int().min(1).max(60),
      most: z.number().int().min(1).max(10),
      minute,
    }),
    /** How long each kind of row is kept after its last use (rule 8). */
    keepDays: z.strictObject({
      /** Money in or out, and a price change: long enough for a quarter's cards. */
      moved: z.number().int().min(7).max(400),
      /** A bill once paid or dismissed, a payee or subscription once stopped or cancelled. */
      closed: z.number().int().min(1).max(400),
      /** An invoice, from the day it was made: a financial year and a month. */
      invoice: z.number().int().min(30).max(800),
    }),
    /** Price protection: a drop under this many basis points of what they paid is not worth a claim. */
    protectFromBp: basisPoints,
    /**
     * The site each known service is cancelled on, as a bare host the browser opens (N4): a
     * service not named here is cancelled only on a site they name themselves.
     */
    cancelSites: z.record(
      words,
      z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/u)
    ),
  })
  .superRefine((config, issues) => {
    for (const [market, tax] of Object.entries(config.invoiceTax)) {
      if (
        tax.kind === "gst-india" &&
        !tax.ratesBp.includes(tax.defaultRateBp)
      ) {
        issues.addIssue({
          code: "custom",
          path: ["invoiceTax", market, "defaultRateBp"],
          message: "The default rate must be one of the rates.",
        });
      }
    }
  });
export type MoneyDeskConfig = z.infer<typeof moneyDeskConfigSchema>;

/** Parse and freeze the money desk's config. Throws at import on anything impossible. */
export function defineMoneyDesk(
  input: z.input<typeof moneyDeskConfigSchema>
): MoneyDeskConfig {
  return Object.freeze(moneyDeskConfigSchema.parse(input));
}
