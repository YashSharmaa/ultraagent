/**
 * The mandate in AP2's own format (decision PM3): an Open Payment Mandate, `mandate.payment.open.1`,
 * with its constraints, and a Payment Mandate, `mandate.payment.1`, for each payment made under it.
 * Field names follow the generated models in the AP2 repository
 * (github.com/google-agentic-commerce/AP2, code/sdk/python/ap2/sdk/generated, read 2026-11-14).
 *
 * AP2 carries these as SD-JWT verifiable credentials with key binding (`cnf`). We sign our own
 * records with the ledger's key instead; `cnf` names that key, so a verifier that speaks AP2 can
 * check the claims, and the export never needs anything the record does not hold.
 *
 * Two gaps, both recorded in PM3: AP2 has no merchant category constraint, so a category mandate
 * carries `x_category` beside the constraints (AP2's models ignore an unknown field); and AP2's
 * `payment.budget.max` is a number with no unit stated, so we write minor units, as
 * `payment.amount_range` does, and say so in `x_budget_unit`.
 */
import { jsonValueSchema } from "../control-plane/types";
import type { JsonObject } from "../control-plane/types";
import type { PaymentCrypto } from "./canonical";
import { issueSdJwt } from "./sd-jwt";
import type { Mandate, PaymentRequest, PaymentToken } from "./types";

type Ap2Constraint =
  | {
      readonly type: "payment.allowed_payees";
      readonly allowed: readonly {
        readonly id: string;
        readonly name: string;
        readonly website?: string | undefined;
      }[];
    }
  | {
      readonly type: "payment.amount_range";
      readonly currency: string;
      readonly max: number;
      readonly min?: number | undefined;
    }
  | {
      readonly type: "payment.budget";
      readonly max: number;
      readonly currency: string;
    }
  | {
      readonly type: "payment.agent_recurrence";
      readonly frequency: string;
      readonly max_occurrences?: number | undefined;
    }
  | {
      readonly type: "payment.execution_date";
      readonly not_before?: string | undefined;
      readonly not_after?: string | undefined;
    }
  | {
      readonly type: "payment.allowed_payment_instruments";
      readonly allowed: readonly {
        readonly id: string;
        readonly type: string;
        readonly description?: string | undefined;
      }[];
    };

export interface Ap2OpenPaymentMandate {
  readonly vct: "mandate.payment.open.1";
  readonly constraints: readonly Ap2Constraint[];
  readonly cnf: { readonly kid: string };
  readonly iat?: number | undefined;
  readonly exp?: number | undefined;
  readonly x_category?: string | undefined;
  readonly x_budget_unit: "minor";
}

interface Ap2PaymentMandate {
  readonly vct: "mandate.payment.1";
  readonly transaction_id: string;
  readonly payee: { readonly id: string; readonly name: string };
  readonly payment_amount: {
    readonly amount: number;
    readonly currency: string;
  };
  readonly payment_instrument: {
    readonly id: string;
    readonly type: string;
    readonly description?: string | undefined;
  };
  readonly iat: number;
}

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

function instrumentOf(token: PaymentToken) {
  return {
    id: `${token.provider}:${token.tokenRef}`,
    type: token.kind,
    description: token.display,
  };
}

export function toAp2OpenPaymentMandate(
  mandate: Mandate,
  keyId: string
): Ap2OpenPaymentMandate {
  const constraints: Ap2Constraint[] = [];
  if (mandate.payees) {
    constraints.push({
      type: "payment.allowed_payees",
      allowed: mandate.payees.map(({ id, name, website }) => ({
        id,
        name,
        website,
      })),
    });
  }
  constraints.push({
    type: "payment.amount_range",
    currency: mandate.currency,
    max: mandate.perPaymentMaxMinor,
  });
  constraints.push({
    type: "payment.budget",
    max: mandate.budgetMinor,
    currency: mandate.currency,
  });
  if (mandate.kind === "recurring" && mandate.frequency) {
    constraints.push({
      type: "payment.agent_recurrence",
      frequency: mandate.frequency,
      max_occurrences: mandate.maxOccurrences,
    });
  } else {
    // A one-off mandate is spent by one payment.
    constraints.push({
      type: "payment.agent_recurrence",
      frequency: "ON_DEMAND",
      max_occurrences: 1,
    });
  }
  constraints.push({
    type: "payment.execution_date",
    not_before: mandate.notBefore,
    not_after: mandate.expiresAt,
  });
  if (mandate.token) {
    constraints.push({
      type: "payment.allowed_payment_instruments",
      allowed: [instrumentOf(mandate.token)],
    });
  }
  return {
    vct: "mandate.payment.open.1",
    constraints,
    cnf: { kid: keyId },
    iat: seconds(mandate.confirmedAt ?? mandate.createdAt),
    exp: seconds(mandate.expiresAt),
    x_category: mandate.category,
    x_budget_unit: "minor",
  };
}

/** The closed Payment Mandate for one payment, as AP2 has a trusted surface issue it. */
export function toAp2PaymentMandate(input: {
  readonly request: PaymentRequest;
  readonly token: PaymentToken;
  /** Our hash of what was approved: the mandate's terms, or the exact question said yes to. */
  readonly transactionId: string;
  readonly at: string;
}): Ap2PaymentMandate {
  return {
    vct: "mandate.payment.1",
    transaction_id: input.transactionId,
    payee: { id: input.request.payee.id, name: input.request.payee.name },
    payment_amount: {
      amount: input.request.amount.amountMinor,
      currency: input.request.amount.currency,
    },
    payment_instrument: instrumentOf(input.token),
    iat: seconds(input.at),
  };
}

/**
 * The terms an AP2 Open Payment Mandate from elsewhere carries, as a proposal for `draftMandate`.
 * The person still says yes to it here, in our words: an imported mandate never starts active.
 */
export function fromAp2OpenPaymentMandate(
  mandate: Ap2OpenPaymentMandate,
  description: string
) {
  const find = <T extends Ap2Constraint["type"]>(type: T) =>
    mandate.constraints.find(
      (constraint): constraint is Extract<Ap2Constraint, { type: T }> =>
        constraint.type === type
    );
  const payees = find("payment.allowed_payees");
  const range = find("payment.amount_range");
  const budget = find("payment.budget");
  const recurrence = find("payment.agent_recurrence");
  const dates = find("payment.execution_date");
  const oneOff =
    recurrence === undefined ||
    (recurrence.frequency === "ON_DEMAND" && recurrence.max_occurrences === 1);
  return {
    description,
    payees: payees?.allowed.map(({ id, name, website }) => ({
      id,
      name,
      website,
    })),
    category: mandate.x_category,
    currency: range?.currency ?? budget?.currency,
    perPaymentMaxMinor: range?.max,
    budgetMinor: budget?.max ?? range?.max,
    kind: oneOff ? "one_off" : "recurring",
    frequency: oneOff ? undefined : recurrence.frequency,
    maxOccurrences: oneOff ? undefined : recurrence.max_occurrences,
    notBefore: dates?.not_before,
    expiresAt:
      dates?.not_after ??
      (mandate.exp === undefined
        ? undefined
        : new Date(mandate.exp * 1000).toISOString()),
  };
}

// AP2 v0.2's own carriage: SD-JWT (P6; decision AGB-p6-p7-2) ---------------------------------------

/** A mandate's AP2 object as JSON, with every undefined field left out. */
function claimsOf(
  value: Ap2OpenPaymentMandate | Ap2PaymentMandate
): JsonObject {
  const json = jsonValueSchema.parse(JSON.parse(JSON.stringify(value)));
  if (!(json instanceof Object) || Array.isArray(json)) {
    throw new TypeError("An AP2 mandate is an object.");
  }
  return json;
}

/** Splits an AP2 object into what a verifier always sees and what is disclosed only when shown. */
function split(claims: JsonObject, hiddenNames: readonly string[]) {
  const open: Record<string, JsonObject[string]> = {};
  const hidden: Record<string, JsonObject[string]> = {};
  for (const [name, value] of Object.entries(claims)) {
    if (hiddenNames.includes(name)) hidden[name] = value;
    else open[name] = value;
  }
  return { open, hidden };
}

/**
 * The person's open mandate as AP2 carries it: an SD-JWT signed with the ledger's key, its type,
 * key binding (`cnf`) and dates in the clear, and its constraints and category disclosed only to a
 * verifier it is shown to. `cnf` names the ledger key, the key the agent signs each payment with
 * (AP2's Human Not Present mode).
 */
export function ap2OpenMandateSdJwt(crypto: PaymentCrypto, mandate: Mandate) {
  const { open, hidden } = split(
    claimsOf(toAp2OpenPaymentMandate(mandate, crypto.keyId)),
    ["constraints", "x_category"]
  );
  return issueSdJwt({ crypto, open, hidden });
}

/**
 * One payment's closed Payment Mandate as AP2 carries it: its type, transaction id and time in the
 * clear, and the payee, the amount and the instrument disclosed only to a verifier it is shown to.
 */
export function ap2PaymentMandateSdJwt(
  crypto: PaymentCrypto,
  input: Parameters<typeof toAp2PaymentMandate>[0]
) {
  const { open, hidden } = split(claimsOf(toAp2PaymentMandate(input)), [
    "payee",
    "payment_amount",
    "payment_instrument",
  ]);
  return issueSdJwt({ crypto, open, hidden });
}
