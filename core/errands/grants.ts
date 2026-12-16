/**
 * Grants (wave 8, 8A; the founders' N10, decision CH6). A chain does not ask at every step for
 * reads and reversible steps up to the step before payment, within bounds checked here in code
 * and never by a model: the merchant's site (for a fare, Google Flights and the seller it hands
 * to), the total with fees and its currency, refundable only, an expiry and a number of uses. Their
 * yes to the plan, which named each bound, makes one grant for each step it covers. Every commit
 * still asks with one tap, paying is always handed back, a send or a CRM write is never covered,
 * and "buy without asking under a cap" stays no (BK2). Pure.
 */
import { z } from "zod";

/**
 * What an `act` step may do. Never a payment: paying is always handed back (BK10, BK13), and a
 * press that commits on a site still asks with one tap where the site needs one.
 */
export const chainActions = [
  "checkout",
  "flight",
  "calendar_add",
  "reminder",
  "mail_send",
  "crm_write",
] as const;
export type ChainAction = (typeof chainActions)[number];

/** Reads and reversible steps up to the step before payment: what a grant may cover (N10). */
const grantable = ["checkout", "flight", "calendar_add", "reminder"] as const;
const grantableActions: ReadonlySet<ChainAction> = new Set(grantable);

/** The longest a grant stands, whatever the chain: a yes a month on is about something else. */
const grantMostMs = 30 * 24 * 60 * 60_000;

export const chainGrantSchema = z.strictObject({
  /** The act step it covers, by its place from 1. */
  place: z.number().int().min(1).max(8),
  action: z.enum(grantable),
  /** The merchant's site, as one registrant: `cradleworks.example`, or `google.com` for a fare. */
  site: z.string().min(1).max(120).optional(),
  /** A fare's: the seller Google Flights hands to is covered too, as RR4's flight pass is. */
  sellers: z.boolean().optional(),
  /** The most it may come to with fees, in minor units of `currency`. */
  maxTotalMinor: z.number().int().positive().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  refundableOnly: z.boolean(),
  /** Epoch ms. */
  expiresAt: z.number().int().positive(),
  /** How many times it may be used: once, or once a round of a repeating chain. */
  uses: z.number().int().min(1).max(31),
});
export type GrantDraft = z.infer<typeof chainGrantSchema>;

/** A grant as it is read back from its row. */
export interface GrantHeld extends GrantDraft {
  readonly usesLeft: number;
  /** Epoch ms, when they took it back (a cancel, "forget it", a change to the plan). */
  readonly revokedAt?: number | undefined;
}

/** What code knows of an action about to run, to hold against a grant. */
export interface GrantRequest {
  readonly action: ChainAction;
  /** Where it runs, as one registrant. */
  readonly site?: string | undefined;
  /** A fare's seller, reached by a covered press on the grant's own site. */
  readonly viaSeller?: boolean | undefined;
  /** The total with fees, read by code off the page, in minor units. */
  readonly totalMinor?: number | undefined;
  readonly currency?: string | undefined;
  /** What the page said: refundable or free to cancel. Unread is not refundable. */
  readonly refundable?: boolean | undefined;
  /**
   * `start` before it acts: the clock, its uses, the action and the site. `final` at the step before
   * payment, for the act that already spent its use at `start`: the site again, the total with fees,
   * its currency and the refund terms, as the page shows them.
   */
  readonly stage: "start" | "final";
  readonly now: number;
}

/** Covered, or the one reason it is not, as a code for the trace and the line they read. */
export type GrantVerdict =
  | "covered"
  | "expired"
  | "used"
  | "revoked"
  | "action"
  | "site"
  | "total"
  | "currency"
  | "refundable"
  | "unknown_total";

/** The site a registrant holds, lower-cased, with `www.` gone. */
function plainSite(site: string | undefined) {
  return site
    ?.toLowerCase()
    .replace(/^www\./u, "")
    .trim();
}

/** Whether a grant covers this action now, or why not. No grant covers nothing. */
export function grantCovers(
  grant: GrantHeld | undefined,
  request: GrantRequest
): GrantVerdict {
  if (!grant || !grantableActions.has(request.action)) return "action";
  if (grant.revokedAt !== undefined) return "revoked";
  if (grant.action !== request.action) return "action";
  if (request.stage === "start") {
    if (request.now >= grant.expiresAt) return "expired";
    if (grant.usesLeft <= 0) return "used";
  }
  if (request.action !== "checkout" && request.action !== "flight") {
    return "covered";
  }
  const wanted = plainSite(grant.site);
  const here = plainSite(request.site);
  const onSite = wanted !== undefined && here === wanted;
  const viaSeller = grant.sellers === true && request.viaSeller === true;
  if (!onSite && !viaSeller) return "site";
  if (request.stage === "start") return "covered";
  if (grant.maxTotalMinor !== undefined) {
    if (request.totalMinor === undefined) return "unknown_total";
    if (
      grant.currency !== undefined &&
      request.currency !== undefined &&
      grant.currency !== request.currency.toUpperCase()
    ) {
      return "currency";
    }
    if (request.totalMinor > grant.maxTotalMinor) return "total";
  }
  if (grant.refundableOnly && request.refundable !== true) return "refundable";
  return "covered";
}

/** A grant for one act step, from the bounds the plan said back and they said yes to. */
export function grantOf(input: {
  readonly place: number;
  readonly action: ChainAction;
  readonly site?: string | undefined;
  readonly maxTotalMinor?: number | undefined;
  readonly currency?: string | undefined;
  readonly refundableOnly: boolean;
  readonly now: number;
  readonly endsAt: number;
  readonly uses: number;
}): GrantDraft | undefined {
  if (!grantableActions.has(input.action)) return undefined;
  const action = grantable.find((one) => one === input.action);
  if (action === undefined) return undefined;
  const money = action === "checkout" || action === "flight";
  if (
    money &&
    (input.site === undefined || input.maxTotalMinor === undefined)
  ) {
    return undefined;
  }
  return chainGrantSchema.parse({
    place: input.place,
    action,
    site: money ? plainSite(input.site) : undefined,
    sellers: action === "flight" ? true : undefined,
    maxTotalMinor: money ? input.maxTotalMinor : undefined,
    currency: money ? input.currency?.toUpperCase() : undefined,
    refundableOnly: money ? input.refundableOnly : false,
    expiresAt: Math.min(input.endsAt, input.now + grantMostMs),
    uses: Math.min(31, Math.max(1, input.uses)),
  });
}
