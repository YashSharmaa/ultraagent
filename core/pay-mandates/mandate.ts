/**
 * A mandate as the person sets it in chat: a draft first, shown back to them in plain words, then
 * active only on their yes to exactly those words (bound by the terms' hash, as the commit gate
 * binds a booking's yes to its amounts). A model can propose one; only the person's yes makes it.
 */
import { z } from "zod";
import { canonicalOf } from "./canonical";
import type { PaymentCrypto } from "./canonical";
import { refuseCardData } from "./card-check";
import { mandateCategories } from "./types";
import type { Mandate, PaymentToken } from "./types";

const frequencies = [
  "ON_DEMAND",
  "DAILY",
  "WEEKLY",
  "BIWEEKLY",
  "MONTHLY",
  "QUARTERLY",
  "ANNUALLY",
] as const;

const payeeSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  website: z.url().max(300).optional(),
});

/** What a tool may propose. Limits are hard: nothing open-ended, nothing forever. */
const mandateInputSchema = z
  .strictObject({
    description: z.string().trim().min(3).max(300),
    payees: z.array(payeeSchema).min(1).max(10).optional(),
    category: z.enum(mandateCategories).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u, "An ISO 4217 code in capitals, such as INR."),
    perPaymentMaxMinor: z.number().int().positive(),
    budgetMinor: z.number().int().positive(),
    kind: z.enum(["one_off", "recurring"]),
    frequency: z.enum(frequencies).optional(),
    maxOccurrences: z.number().int().positive().max(366).optional(),
    notBefore: z.iso.datetime({ offset: true }).optional(),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .superRefine((input, context) => {
    if ((input.payees === undefined) === (input.category === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["payees"],
        message:
          "Name the merchants or one category, not both and not neither.",
      });
    }
    if (input.budgetMinor < input.perPaymentMaxMinor) {
      context.addIssue({
        code: "custom",
        path: ["budgetMinor"],
        message: "The budget cannot be less than one payment's cap.",
      });
    }
    if (input.kind === "recurring" && input.frequency === undefined) {
      context.addIssue({
        code: "custom",
        path: ["frequency"],
        message: "A recurring mandate needs a frequency.",
      });
    }
    if (input.kind === "one_off" && input.frequency !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["frequency"],
        message: "A one-off mandate has no frequency.",
      });
    }
  });
export type MandateInput = z.infer<typeof mandateInputSchema>;

/** The longest a mandate may last. A year, so nothing is left running and forgotten. */
const longestMandateMs = 366 * 24 * 60 * 60 * 1000;

/** Exactly what the person says yes to. Changing any of it is a different mandate. */
export function mandateTerms(mandate: Mandate) {
  return {
    v: 1,
    personRef: mandate.personRef,
    description: mandate.description,
    payees: mandate.payees?.map(({ id, name }) => ({ id, name })),
    category: mandate.category,
    currency: mandate.currency,
    perPaymentMaxMinor: mandate.perPaymentMaxMinor,
    budgetMinor: mandate.budgetMinor,
    kind: mandate.kind,
    frequency: mandate.frequency,
    maxOccurrences: mandate.maxOccurrences,
    notBefore: mandate.notBefore,
    expiresAt: mandate.expiresAt,
    token: mandate.token
      ? { provider: mandate.token.provider, tokenRef: mandate.token.tokenRef }
      : undefined,
  };
}

export function termsHashOf(crypto: PaymentCrypto, mandate: Mandate) {
  return crypto.digest(
    `mandate-terms-v1\n${canonicalOf(mandateTerms(mandate))}`
  );
}

export type DraftResult =
  | { readonly ok: true; readonly mandate: Mandate }
  | { readonly ok: false; readonly problems: readonly string[] };

/** A draft from what a tool proposed. Nothing is active until `confirm`. */
export function draftMandate(input: {
  readonly crypto: PaymentCrypto;
  readonly personRef: string;
  readonly proposal: unknown;
  readonly token?: PaymentToken | undefined;
  readonly now: number;
}): DraftResult {
  const parsed = mandateInputSchema.safeParse(input.proposal);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "mandate"}: ${issue.message}`
      ),
    };
  }
  const proposal = parsed.data;
  const notBefore = proposal.notBefore ?? new Date(input.now).toISOString();
  const start = Date.parse(notBefore);
  const end = Date.parse(proposal.expiresAt);
  const problems: string[] = [];
  if (end <= input.now) problems.push("expiresAt: It has already passed.");
  if (end <= start) problems.push("expiresAt: It ends before it starts.");
  if (end - Math.max(start, input.now) > longestMandateMs) {
    problems.push("expiresAt: A mandate lasts a year at most.");
  }
  if (problems.length > 0) return { ok: false, problems };
  const created = new Date(input.now).toISOString();
  const base: Mandate = {
    id: input.crypto.randomId(),
    personRef: input.personRef,
    status: "draft",
    description: proposal.description,
    payees: proposal.payees,
    category: proposal.category,
    currency: proposal.currency,
    perPaymentMaxMinor: proposal.perPaymentMaxMinor,
    budgetMinor: proposal.budgetMinor,
    kind: proposal.kind,
    frequency: proposal.frequency,
    maxOccurrences: proposal.maxOccurrences,
    notBefore: new Date(start).toISOString(),
    expiresAt: new Date(end).toISOString(),
    token: input.token,
    createdAt: created,
    termsHash: "",
  };
  refuseCardData(base, "mandate");
  return {
    ok: true,
    mandate: { ...base, termsHash: termsHashOf(input.crypto, base) },
  };
}

/** The same mandate with a saved method attached: new terms, so a new yes. */
export function withToken(
  crypto: PaymentCrypto,
  mandate: Mandate,
  token: PaymentToken
): Mandate {
  if (mandate.status !== "draft") {
    throw new Error(
      "A method is attached to a draft only; an active one is set again."
    );
  }
  const next = { ...mandate, token };
  refuseCardData(next, "mandate");
  return { ...next, termsHash: termsHashOf(crypto, next) };
}

/** The status a mandate has right now, whatever was stored. */
export function liveStatus(mandate: Mandate, now: number): Mandate["status"] {
  if (mandate.status === "active" && Date.parse(mandate.expiresAt) <= now) {
    return "expired";
  }
  return mandate.status;
}
