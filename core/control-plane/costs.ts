/**
 * The shape of `config/costs.ts`: what each adapter costs us and on whose key it calls, which
 * vendor and project bills it, and the founders' money data for the margin model and the budget
 * alert (decisions OV5 to OV7, OV17). It is data, changed by a reviewed deploy, and validated here
 * at import, so a file that says something impossible never boots.
 */
import { z } from "zod";

const codeSchema = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u);
const isoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const isoMonthSchema = z.string().regex(/^\d{4}-\d{2}$/u);

/**
 * How a vendor charges for an adapter (OV7). `metered` prices each call into the ledger,
 * `fixed` is a monthly bill spread at report time, `free` costs nothing per call, and `unknown`
 * has no published price, so each call stays an unknown on the ledger and counts against a
 * ceiling at the market's stated figure. Unknown is never zero.
 */
const billingBasisSchema = z.enum(["metered", "fixed", "free", "unknown"]);

/**
 * On whose credential an adapter calls. A 401, 402 or 403 on the deployment's own key is our
 * account in trouble and opens the vendor-account incident; on a person's own connection it is
 * their token, and pages nobody (OV12). `none` is our own code, which has no vendor to refuse it.
 */
const credentialOwnerSchema = z.enum(["deployment", "person", "none"]);

/** How a fixed cost is spread over people when cost per person is worked out (OV6). */
export const allocationSchema = z.enum([
  "active_accounts",
  "service_share",
  "imessage_accounts",
  "browser_seconds",
  "none",
]);
export type Allocation = z.infer<typeof allocationSchema>;

/**
 * Where a fixed cost's figure came from. `metered_elsewhere` is a host whose use is already
 * priced into the ledger per use, so it is never spread a second time (OV5), and `development`
 * is our own testing, which is operational cost and never in cost per person (OV6).
 */
export const fixedCostBasisSchema = z.enum([
  "list",
  "contract",
  "invoice",
  "credit",
  "metered_elsewhere",
  "development",
]);
export type FixedCostBasis = z.infer<typeof fixedCostBasisSchema>;

export const currencySchema = z.enum(["USD", "AUD", "INR"]);
export type Currency = z.infer<typeof currencySchema>;

const adapterCostSchema = z.strictObject({
  basis: billingBasisSchema,
  credential: credentialOwnerSchema,
  /** Who sends the bill, as a code. Reconciliation groups adapters by it. */
  vendor: codeSchema,
  /**
   * Which of the vendor's projects bills this cell's calls. `cell` is the cell's own production
   * project (OV6), so an invoice for it holds nothing the cell's ledger did not see.
   */
  project: codeSchema.optional(),
  /** For a `fixed` adapter: how its bill is spread. */
  allocation: allocationSchema.optional(),
  /**
   * A host this adapter calls on another vendor's key, and that vendor (decision RAP3): a refusal
   * or a paid answer from that host is that vendor's account, never `vendor`'s.
   */
  accounts: z
    .record(z.string().regex(/^[a-z0-9.-]{1,253}$/u), codeSchema)
    .optional(),
});

/** One market's money: its currency, the tax inside or on top of a price, and the fees. */
const marketMoneySchema = z.strictObject({
  currency: currencySchema,
  /** The tax rate, such as 0.18 for GST at 18%. */
  taxRate: z.number().min(0).lt(1),
  /** Inside the price, as GST is; or added on top, as US sales tax is. */
  taxInside: z.boolean(),
  /** The payment fee as a share of the price charged, every percentage added together. */
  feeRate: z.number().min(0).lt(1),
  /** The fixed fee per charge, in the market's currency. */
  feeFixed: z.number().min(0),
  /** One unit of the market's currency in US dollars, and the day that rate was read. */
  usdPerUnit: z.number().positive(),
  rateReadOn: isoDaySchema,
  /** The month's budget for AL1, in millionths of a US dollar. */
  budgetMicros: z.number().int().positive(),
});
export type MarketMoney = z.infer<typeof marketMoneySchema>;

/** A candidate plan, for the what-if in `/economics` and `pnpm ctl economics --plan`. */
const planSchema = z.strictObject({
  market: codeSchema,
  /** In the market's currency, as a person would pay it. */
  price: z.number().positive(),
  /** The plan's own ceiling a month, in micros, where it has one. */
  monthlyCeilingMicros: z.number().int().positive().optional(),
});
export type CandidatePlan = z.infer<typeof planSchema>;

/**
 * What a month costs the three usage profiles, in micros, and the mix of them.
 * These are the assumptions the live numbers replace (plan 4.4), kept so §4's tables can be
 * reproduced to the cent and so a what-if can run before anyone has paid.
 */
const profileSchema = z.strictObject({
  light: z.number().int().min(0),
  typical: z.number().int().min(0),
  heavy: z.number().int().min(0),
});

const assumptionsSchema = z.strictObject({
  readOn: isoDaySchema,
  /** The share of light, typical and heavy people. They add to 1. */
  mix: z.strictObject({
    light: z.number().min(0).max(1),
    typical: z.number().min(0).max(1),
    heavy: z.number().min(0).max(1),
  }),
  /** A month of each, per market, after that market's daily ceiling. */
  monthMicros: z.record(codeSchema, profileSchema),
  /** The same on the careful unit costs. */
  monthMicrosHigh: z.record(codeSchema, profileSchema),
  /** A month of each before any ceiling, for a plan's own ceiling to cut. */
  uncappedMonthMicros: profileSchema,
  uncappedMonthMicrosHigh: profileSchema,
  /** Hosting and mail per subscriber a month, at 1,000 subscribers. */
  hostingMicros: z.number().int().min(0),
  /** One iMessage user's share of a Linq line a month, at 1,000 subscribers. */
  imessageMicros: z.number().int().min(0),
  /** The share of each market's people on iMessage. */
  imessageShare: z.record(codeSchema, z.number().min(0).max(1)),
  /** Each market's daily ceiling today, in micros, for the ceiling-to-price ratio. */
  dailyCeilingMicros: z.record(codeSchema, z.number().int().positive()),
});
export type CostAssumptions = z.infer<typeof assumptionsSchema>;

const costsSchema = z
  .strictObject({
    /** Every adapter in the registry, by id. A test fails on one that is missing. */
    adapters: z.record(codeSchema, adapterCostSchema),
    markets: z.record(codeSchema, marketMoneySchema),
    plans: z.record(codeSchema, planSchema),
    /** What an unpriced call counts as when a total is planned from: half a cent. */
    unknownCallMicros: z.number().int().positive(),
    /** A gap between ledger and invoice past this share opens AL15's ticket. */
    reconcileGap: z.number().gt(0).lt(1),
    /** A price table read longer ago than this is stale, and AL15 and the doctor say so. */
    priceReviewDays: z.number().int().positive(),
    assumptions: assumptionsSchema,
  })
  .superRefine((costs, context) => {
    for (const [id, plan] of Object.entries(costs.plans)) {
      if (!Object.hasOwn(costs.markets, plan.market)) {
        context.addIssue({
          code: "custom",
          path: ["plans", id, "market"],
          message: `Plan "${id}" names market "${plan.market}", which has no money row.`,
        });
      }
    }
    for (const [id, adapter] of Object.entries(costs.adapters)) {
      if ((adapter.basis === "fixed") !== (adapter.allocation !== undefined)) {
        context.addIssue({
          code: "custom",
          path: ["adapters", id, "allocation"],
          message: `Adapter "${id}": a fixed bill says how it is spread, and nothing else does.`,
        });
      }
    }
    const { mix } = costs.assumptions;
    if (Math.abs(mix.light + mix.typical + mix.heavy - 1) > 1e-9) {
      context.addIssue({
        code: "custom",
        path: ["assumptions", "mix"],
        message: "The mix of light, typical and heavy people adds to 1.",
      });
    }
  });
export type Costs = z.infer<typeof costsSchema>;
export type CostsInput = z.input<typeof costsSchema>;

/** Parse and freeze the cost file. Throws at import on anything invalid. */
export function defineCosts(input: CostsInput): Costs {
  return Object.freeze(costsSchema.parse(input));
}

/**
 * A dated price table, as each priced adapter's prices module exports it (OV7). `readOn` is the
 * day its figures were read from the vendor's own page; `validUntil` names a figure that stops
 * holding on a known day, such as a promotional price, by the model or item it is for.
 */
const priceBookSchema = z.strictObject({
  readOn: isoDaySchema,
  validUntil: z.record(z.string().min(1), isoDaySchema).default({}),
});
export type PriceBook = z.input<typeof priceBookSchema>;

/**
 * Days until a price table wants reading again: the earlier of its review date (`readOn` plus
 * the review window) and any figure's own end. Zero or below is stale (AL15, the doctor).
 */
export function priceReviewDaysLeft(
  book: PriceBook,
  reviewDays: number,
  now: number
) {
  const dayMs = 86_400_000;
  const reviewAt = Date.parse(`${book.readOn}T23:59:59Z`) + reviewDays * dayMs;
  const ends = Object.values(book.validUntil ?? {}).map((day) =>
    Date.parse(`${day}T23:59:59Z`)
  );
  return Math.floor((Math.min(reviewAt, ...ends) - now) / dayMs);
}

const fixedCostRowSchema = z.strictObject({
  month: isoMonthSchema,
  vendor: codeSchema,
  item: codeSchema,
  /** A market's id, or `shared` for the whole cell. */
  market: codeSchema,
  amountMicros: z.number().int(),
  currency: currencySchema,
  usdPerUnit: z.number().positive(),
  rateReadOn: isoDaySchema,
  basis: fixedCostBasisSchema,
  allocation: allocationSchema,
  source: codeSchema,
});
export type FixedCostRow = z.infer<typeof fixedCostRowSchema>;
