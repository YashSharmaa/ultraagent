/**
 * The money last mile, in code (founder decision N5; decision FN5). Everything here runs only
 * behind `moneyLastMile`, off where a market opens and on at `internal` since EON3.
 * A payment is never made here and no card is ever stored or typed: the person pays on their own
 * phone, in their own app, with their own PIN.
 *
 * - India: the store's own UPI payment, read off its payment page, or a UPI payment to a person,
 *   handed to their UPI app through our https page (a UPI app's link cannot be a chat button).
 *   The link's own format is NPCI's, so it lives in the `upi-link` adapter (`readHandOff`).
 * - Australia: PayID and BPAY details from a bill, as copy buttons for their own bank app.
 */

/** A UPI virtual payment address: a handle, an at sign, and the bank's handle (NPCI). */
const payeeAddressPattern =
  /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,64}$/u;

/** The most a UPI payment handed over from here may be, in paise: NPCI's ₹1 lakh. */
export const upiMostMinor = 10_000_000;

export function isPayeeAddress(value: string) {
  return payeeAddressPattern.test(value);
}

/** Rupees as a person reads them: "₹8,000" or "₹1,299.50", in Indian grouping. */
export function rupees(minor: number) {
  const whole = minor % 100 === 0;
  return `₹${(minor / 100).toLocaleString("en-IN", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** The kinds of PayID a bill can name (NPP Australia): an email, a mobile, an ABN, an org id. */
export type PayIdKind = "email" | "phone" | "abn" | "org";

/** A PayID as a bill shows it, with its kind, or undefined when it is none of those. */
export function readPayId(
  value: string
): { readonly kind: PayIdKind; readonly id: string } | undefined {
  const trimmed = value.trim();
  if (/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/iu.test(trimmed)) {
    return { kind: "email", id: trimmed.toLowerCase() };
  }
  const digits = trimmed.replaceAll(/[\s()-]/gu, "");
  if (/^(?:\+?61|0)4\d{8}$/u.test(digits)) {
    return { kind: "phone", id: `+61${digits.slice(-9)}` };
  }
  if (/^\d{11}$/u.test(digits) && abnChecks(digits)) {
    return { kind: "abn", id: digits };
  }
  if (/^[A-Z0-9][A-Z0-9 .&-]{2,50}$/u.test(trimmed) && !/^\d+$/u.test(digits)) {
    return { kind: "org", id: trimmed };
  }
  return undefined;
}

/** The ABN's own check digit rule (ATO): subtract 1 from the first digit, weights, sum mod 89. */
export function abnChecks(abn: string) {
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const sum = abn
    .split("")
    .reduce(
      (total, digit, index) =>
        total + (Number(digit) - (index === 0 ? 1 : 0)) * (weights[index] ?? 0),
      0
    );
  return sum % 89 === 0;
}

/**
 * A BPAY biller code (3 to 10 digits) and customer reference (2 to 20 digits) as a bill prints
 * them, its spaces taken out, or undefined when either is not one.
 */
export function readBpay(billerCode: string, reference: string) {
  const code = billerCode.replaceAll(/\s/gu, "");
  const crn = reference.replaceAll(/\s/gu, "");
  if (!/^\d{3,10}$/u.test(code) || !/^\d{2,20}$/u.test(crn)) return undefined;
  return { billerCode: code, reference: crn };
}

/** Australian dollars as a person reads them: "$84.20". */
export function dollars(minor: number) {
  return `$${(minor / 100).toLocaleString("en-AU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Cash on delivery, by the words a store's payment option says it with (FN5). */
const cashOnDeliveryWords =
  /(?<![\p{L}\p{N}])(?:cash on delivery|pay on delivery|cash\/(?:card|upi) on delivery|pay (?:in |by )?cash (?:on|at) delivery|cod)(?![\p{L}\p{N}])/iu;

/** Whether a press or a choice picks cash on delivery as how they pay. */
export function picksCashOnDelivery(name: string) {
  return cashOnDeliveryWords.test(name.normalize("NFKC"));
}

/**
 * Australia's own "finish on your phone" card (decision FS7): the cart as its checkout shows it,
 * one line an item (and its delivery or taxes, where the page lists them), then its total, in the
 * copy's words with the site and the total filled by code. The lines are the page's own, read by
 * code and cleaned (`StageOutcome.lines`), never a model's; with none, the total stands alone.
 */
/** A page's words kept from filling a template's own blanks. */
const unfilled = (text: string) => text.replaceAll("{{", "{ {");

export function cartForPhoneWords(
  copy: { readonly finishOnPhone: string; readonly finishTotal: string },
  cart: {
    readonly site: string;
    readonly lines: readonly string[];
    readonly total: string;
  }
) {
  const safe = unfilled;
  return [
    copy.finishOnPhone.replaceAll("{{site}}", safe(cart.site)),
    ...cart.lines.slice(0, 5).map((line) => `• ${safe(line)}`),
    copy.finishTotal.replaceAll("{{total}}", safe(cart.total)),
  ].join("\n");
}
