/**
 * Nothing in the payments book may hold a card number or a security code (PCI DSS; decision 21).
 * Every mandate, ledger row and signed record passes through here before it is written or signed,
 * and a value that reads as a card refuses the write. It reuses the inbound card guard, so the two
 * cannot disagree about what a card looks like, and adds the field names a card travels under.
 */
import type { JsonValue } from "../control-plane/types";
import { scanForCards } from "../safety/card-guard";
import { asJson } from "./canonical";
import type { KeptValue } from "./types";

/** Field names that only ever carry card data. A row with one of them is refused, whatever it holds. */
const cardFieldNames: ReadonlySet<string> = new Set([
  "pan",
  "cardnumber",
  "card_number",
  "number",
  "cvv",
  "cvc",
  "cvv2",
  "card_cvv",
  "security_code",
  "securitycode",
  "expiry",
  "exp_month",
  "exp_year",
  "card_expiry_mm",
  "card_expiry_yy",
  "track",
  "track1",
  "track2",
]);

/**
 * Our own ids and hashes: lower-case hex or a uuid, made by our own code. They are skipped only
 * when they hold a letter, since a card number is digits alone.
 */
const ownIdFields: ReadonlySet<string> = new Set([
  "id",
  "hash",
  "termsHash",
  "mandateTermsHash",
  "yesHash",
  "prevHash",
  "idempotencyKey",
  "mandateId",
  "recordId",
  "refundOf",
  "signature",
  "keyId",
]);
const ownIdPattern = /^(?=.*[a-f])[0-9a-f-]{16,64}$/u;

export class CardDataRefused extends Error {
  readonly path: string;
  constructor(path: string) {
    super(
      `Card data at ${path} is refused: only processor tokens may be kept.`
    );
    this.name = "CardDataRefused";
    this.path = path;
  }
}

function check(value: JsonValue, path: string, field: string | undefined) {
  if (field !== undefined && cardFieldNames.has(field.toLowerCase())) {
    throw new CardDataRefused(path);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      check(item, `${path}[${String(index)}]`, undefined);
    });
    return;
  }
  if (value instanceof Object) {
    for (const [key, child] of Object.entries(value)) {
      check(child, `${path}.${key}`, key);
    }
    return;
  }
  const text = String(value);
  if (
    field !== undefined &&
    ownIdFields.has(field) &&
    ownIdPattern.test(text)
  ) {
    return;
  }
  if (scanForCards(text).verdict === "card") throw new CardDataRefused(path);
}

/** Throws `CardDataRefused` when any value under `value` reads as card data. */
export function refuseCardData(value: KeptValue, where: string) {
  check(asJson(value), where, undefined);
}
