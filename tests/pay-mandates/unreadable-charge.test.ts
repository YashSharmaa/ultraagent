/**
 * Finding 20 (cold audit, 2026-11-18): a 2xx charge answer whose body did not parse was a refusal
 * that cannot be retried, so the desk recorded the payment as failed while the processor may have
 * taken the money. Stripe already threw `payments.unreadable`, retryable, which leaves the row
 * claimed until `findByKey` settles it; these six now do the same. Every key here is made up and
 * built at run time.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { testCtl } from "@tests/helpers/mandate-rails";
import { createAdyenPort } from "@adapters/mandate-payments/adyen/port";
import { fakeAdyen } from "@adapters/mandate-payments/adyen/tests/wire";
import { createAzupayPaytoPort } from "@adapters/mandate-payments/azupay-payto/port";
import { fakeAzupay } from "@adapters/mandate-payments/azupay-payto/tests/wire";
import { createCashfreeReservePayPort } from "@adapters/mandate-payments/cashfree-reserve-pay/port";
import { fakeCashfree } from "@adapters/mandate-payments/cashfree-reserve-pay/tests/wire";
import { createPaytmPort } from "@adapters/mandate-payments/paytm/port";
import {
  fakePaytm,
  merchantKey,
} from "@adapters/mandate-payments/paytm/tests/wire";
import { createPhonepePort } from "@adapters/mandate-payments/phonepe/port";
import { fakePhonepe } from "@adapters/mandate-payments/phonepe/tests/wire";
import { createSquarePort } from "@adapters/mandate-payments/square/port";
import { fakeSquare } from "@adapters/mandate-payments/square/tests/wire";

const made = (...parts: string[]) => parts.join("-");
const clock = { now: Date.parse("2026-11-14T10:00:00Z") };

/** The processor's own answer to the charge, swapped on the way back for a 2xx we cannot read. */
function garbled(fetch: typeof globalThis.fetch, charge: RegExp, body = "{}") {
  return (async (input, init) => {
    const answer = await fetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input));
    return charge.test(url.pathname)
      ? new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      : answer;
  }) satisfies typeof globalThis.fetch;
}

function deps(
  fetch: typeof globalThis.fetch,
  env: AdapterDeps["env"]
): AdapterDeps {
  return {
    env,
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

function chargeOf(
  port: MandatePaymentsPort,
  market: string,
  currency: string,
  tokenRef: string
) {
  return port.charge(
    {
      token: {
        provider: port.provider,
        tokenRef,
        display: "Sample method",
        kind: "card",
        instant: false,
      },
      amount: { amountMinor: 10_000, currency },
      description: "Deposit",
      idempotencyKey: "ef".repeat(32),
      destination: { kind: "platform" },
    },
    testCtl(market)
  );
}

/** What a charge that cannot be read must throw: retryable, so the desk looks it up by its key. */
const retryable = { code: "payments.unreadable", retryable: true };

describe("a charge answered 2xx with a body that does not parse", () => {
  it("phonepe: is retryable, never a refusal", async () => {
    const wire = fakePhonepe(clock);
    const port = createPhonepePort(
      deps(garbled(wire.fetch, /\/subscriptions\/v2\/notify$/u), {
        PHONEPE_CLIENT_ID: made("SAMPLE", "UAT"),
        PHONEPE_CLIENT_SECRET: made("phonepe", "uat", "made", "up"),
        PHONEPE_CLIENT_VERSION: "1",
      })
    );
    await expect(chargeOf(port, "in", "INR", "sub-1")).rejects.toMatchObject(
      retryable
    );
  });

  it("paytm: is retryable, never a refusal", async () => {
    const wire = fakePaytm();
    const port = createPaytmPort(
      deps(garbled(wire.fetch, /\/subscription\/renew$/u), {
        PAYTM_MID: made("SampleStagingMid01"),
        PAYTM_MERCHANT_KEY: merchantKey,
      })
    );
    const started = await port.startSetup(
      {
        setupId: "cd".repeat(32),
        maxAmount: { amountMinor: 200_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Rides",
        returnUrl: "https://agent.example/back",
      },
      testCtl("in")
    );
    wire.approve(started.setupRef);
    await expect(
      chargeOf(port, "in", "INR", started.setupRef.split("|")[0] ?? "")
    ).rejects.toMatchObject(retryable);
  });

  it("cashfree reserve pay: is retryable, never a refusal", async () => {
    const wire = fakeCashfree();
    const port = createCashfreeReservePayPort(
      deps(garbled(wire.fetch, /\/subscriptions\/pay$/u), {
        CASHFREE_CLIENT_ID: made("TEST", "sample", "app"),
        CASHFREE_CLIENT_SECRET: made("cashfree", "made", "up"),
      })
    );
    await expect(chargeOf(port, "in", "INR", "sub-1")).rejects.toMatchObject(
      retryable
    );
  });

  it("azupay payto: a 200 where a 201 is due is retryable, never a refusal", async () => {
    const wire = fakeAzupay();
    const port = createAzupayPaytoPort(
      deps(garbled(wire.fetch, /\/paymentInitiation$/u), {
        AZUPAY_CLIENT_ID: made("SAMPLEBIZ"),
        AZUPAY_API_KEY: made("azupay", "made", "up"),
      })
    );
    await expect(
      chargeOf(port, "au", "AUD", "agreement-1")
    ).rejects.toMatchObject(retryable);
  });

  it("square: is retryable, never a refusal", async () => {
    const wire = fakeSquare();
    const port = createSquarePort(
      deps(garbled(wire.fetch, /\/v2\/payments$/u), {
        SQUARE_ACCESS_TOKEN: made("square", "made", "up"),
      })
    );
    await expect(chargeOf(port, "us", "USD", "card-1")).rejects.toMatchObject(
      retryable
    );
  });

  it("adyen: a body that is not even JSON is retryable, never a crash", async () => {
    const wire = fakeAdyen();
    const port = createAdyenPort(
      deps(garbled(wire.fetch, /\/payments$/u, "<html>"), {
        ADYEN_API_KEY: made("adyen", "made", "up"),
        ADYEN_MERCHANT_ACCOUNT: made("SampleMerchantECOM"),
        ADYEN_HMAC_KEY: "ab".repeat(32),
      })
    );
    await expect(
      chargeOf(port, "us", "USD", "shopper|method")
    ).rejects.toMatchObject(retryable);
    const plain = createAdyenPort(
      deps(garbled(fakeAdyen().fetch, /\/payments$/u), {
        ADYEN_API_KEY: made("adyen", "made", "up"),
        ADYEN_MERCHANT_ACCOUNT: made("SampleMerchantECOM"),
        ADYEN_HMAC_KEY: "ab".repeat(32),
      })
    );
    await expect(
      chargeOf(plain, "us", "USD", "shopper|method")
    ).rejects.toMatchObject(retryable);
  });
});
