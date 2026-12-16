/**
 * A UPI payment link: it opens the person's own UPI app with the payee and amount filled in, and
 * they check and approve it there with their PIN. Nothing is sent from here, no PIN or one-time
 * code is ever asked for or relayed, and whether it went through is theirs to say. India only.
 */
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type {
  HandOffPayment,
  PaymentsPort,
  Purchase,
} from "@core/ports/payments";

/** A virtual payment address: a handle, an at sign, and the bank's handle. */
const payeeAddressPattern =
  /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,64}$/u;

/** The most a payment handed over from here may be, in paise: NPCI's ₹1 lakh. */
const mostMinor = 10_000_000;

/** NPCI's deep link for a payment: `upi://pay` with `pa`, `pn`, `am`, `cu`, `tn` and `tr`. */
function upiLink(
  purchase: Omit<Purchase, "approvalHash" | "idempotencyKey"> & {
    approvalHash?: string;
  }
) {
  const upi = purchase.checkout.upi;
  if (!upi || !payeeAddressPattern.test(upi.payeeAddress)) return undefined;
  // NPCI's cap holds for a store's checkout too, not only a payee's link (finding 184).
  if (
    purchase.total.currency !== "INR" ||
    purchase.total.amountMinor <= 0 ||
    purchase.total.amountMinor > mostMinor
  ) {
    return undefined;
  }
  const params = new URLSearchParams({
    pa: upi.payeeAddress,
    pn: upi.payeeName.slice(0, 50),
    am: (purchase.total.amountMinor / 100).toFixed(2),
    cu: "INR",
    tn: (purchase.items[0]?.name ?? purchase.merchant.name).slice(0, 50),
  });
  if (purchase.approvalHash)
    params.set("tr", purchase.approvalHash.slice(0, 35));
  return `upi://pay?${params.toString()}`;
}

/** Nothing follows a hand back: they pay on their own device, and say so themselves. */
function notHere(): Promise<never> {
  return Promise.reject(
    new PortError(
      "payments.on_their_device",
      "They pay in their own UPI app; there is nothing to follow."
    )
  );
}

/** Paise from NPCI's `am`, "1299.00" or "1299": two decimals at most, more than nothing. */
function paiseOf(amount: string) {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/u.test(amount)) return undefined;
  const [whole = "0", paise = ""] = amount.split(".");
  const minor = Number(whole) * 100 + Number(paise.padEnd(2, "0"));
  return minor > 0 && minor <= mostMinor ? minor : undefined;
}

/** A value with words in it, or undefined. */
function filled(value: string | undefined) {
  return value === undefined || value === "" ? undefined : value;
}

/**
 * A store's own UPI payment link, as its payment page offers it: `upi://pay?…`, or Android's
 * `intent://pay?…#Intent;scheme=upi;…;end` (decision FN5). Read only when it names a payee, an
 * amount in rupees and nothing else, so a link that leaves the amount to be typed, or asks for a
 * collect, is never handed over as a payment.
 */
function readUpiLink(link: string): HandOffPayment | undefined {
  const trimmed = link.trim();
  let query: string | undefined;
  if (/^upi:\/\/pay\?/iu.test(trimmed)) {
    query = trimmed.slice(trimmed.indexOf("?") + 1);
  } else {
    const intent = /^intent:\/\/pay\?([^#]*)#Intent;(.*);end;?$/iu.exec(
      trimmed
    );
    if (intent?.[2]?.split(";").includes("scheme=upi")) query = intent[1];
  }
  if (query === undefined) return undefined;
  const params = new URLSearchParams(query);
  const payeeAddress = params.get("pa")?.trim() ?? "";
  const payeeName = params.get("pn")?.trim() ?? "";
  const currency = (params.get("cu") ?? "INR").trim().toUpperCase();
  const amount = paiseOf(params.get("am")?.trim() ?? "");
  if (
    !payeeAddressPattern.test(payeeAddress) ||
    payeeName === "" ||
    currency !== "INR" ||
    amount === undefined
  ) {
    return undefined;
  }
  return {
    payeeAddress,
    payeeName: payeeName.slice(0, 50),
    amountMinor: amount,
    currency: "INR",
    note: filled(params.get("tn")?.trim().slice(0, 50)),
    reference: filled(params.get("tr")?.trim().slice(0, 35)),
  };
}

/** NPCI's deep link for exactly this payment, or nothing for one it cannot carry (FN6). */
function writeUpiLink(payment: HandOffPayment) {
  if (
    payment.currency !== "INR" ||
    !payeeAddressPattern.test(payment.payeeAddress) ||
    payment.amountMinor <= 0 ||
    payment.amountMinor > mostMinor
  ) {
    return undefined;
  }
  const params = new URLSearchParams({
    pa: payment.payeeAddress,
    pn: payment.payeeName.slice(0, 50),
    am: (payment.amountMinor / 100).toFixed(2),
    cu: "INR",
  });
  if (payment.note) params.set("tn", payment.note.slice(0, 50));
  if (payment.reference) params.set("tr", payment.reference.slice(0, 35));
  return `upi://pay?${params.toString()}`;
}

export function createUpiLinkPort(): PaymentsPort {
  return {
    readHandOff: readUpiLink,
    handOffLink: writeUpiLink,
    accepts: (purchase) => upiLink(purchase) !== undefined,
    start(purchase) {
      const url = upiLink(purchase);
      if (!url)
        return Promise.reject(
          new PortUnsupportedError("upi-link", "this payee")
        );
      return Promise.resolve({ kind: "pay_on_device", url, what: "upi" });
    },
    status: notHere,
    finish: notHere,
    cancel: () => Promise.resolve(),
  };
}
