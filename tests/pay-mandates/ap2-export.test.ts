/**
 * AP2's own carriage, wired to the desk (agent protocols, P6; AGB-p6-p7-2): a mandate confirmed and
 * each payment made under it leave a signed record whose receipt carries the same approval as an
 * SD-JWT, which verifies under the ledger's key, hides the terms until disclosed, and refuses a
 * changed claim or disclosure.
 */
import { describe, expect, it } from "vitest";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import {
  ap2OpenMandateSdJwt,
  toAp2OpenPaymentMandate,
} from "@core/pay-mandates/ap2";
import { verifyRecords } from "@core/pay-mandates/records";
import { issueSdJwt, readSdJwt } from "@core/pay-mandates/sd-jwt";
import { stripeSharedTokensDefinition } from "@adapters/mandate-payments/stripe-shared-tokens/definition";
import type { AgentCommerceScheme } from "@core/ports/mandate-payments";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { FakeStripeSharedTokens } from "@tests/helpers/pay-fakes/stripe-shared-tokens";
import { ctlFor, deskWith, person, start, table, testCrypto } from "./kit";

const ctl = ctlFor();

/** Stripe's shared payment tokens over their fake, in test mode. */
function sharedTokens(fake: FakeStripeSharedTokens): AgentCommerceScheme {
  return stripeSharedTokensDefinition.create({
    env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(19)}` },
    fetch: fake.wire.fetch,
    routeFor: () => {
      throw new Error("no routes here");
    },
    now: () => start,
  });
}

async function confirmed() {
  const fake = new FakeStripeMandates();
  const port = stripeMandatesDefinition.create({
    env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(19)}` },
    fetch: fake.wire.fetch,
    routeFor: () => {
      throw new Error("no routes here");
    },
    now: () => start,
  });
  const kit = deskWith(new Map([["stripe", port]]));
  const proposed = await kit.desk.proposeMandate({
    personRef: person,
    proposal: {
      description: "Dinners at Le Petit",
      payees: [table],
      currency: "USD",
      perPaymentMaxMinor: 15_000,
      budgetMinor: 40_000,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: "2027-02-14T00:00:00Z",
    },
  });
  if (proposed.kind !== "confirm") throw new Error("no draft");
  const setup = await kit.desk.startSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      country: "US",
      returnUrl: "https://agent.example.test/pay/back",
    },
    ctl
  );
  if (setup.kind !== "setup") throw new Error("no setup");
  fake.completeSetup(setup.setupRef);
  const withCard = await kit.desk.finishSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctl
  );
  if (withCard.kind !== "confirm") throw new Error("no card");
  const active = await kit.desk.confirmMandate({
    personRef: person,
    mandateId: withCard.mandateId,
    termsHash: withCard.termsHash,
  });
  if (active.kind !== "active") throw new Error("not active");
  return { ...kit, fake, active };
}

describe("the AP2 export, wired to the desk", () => {
  it("puts the open mandate on the confirmation's record, verifying under the ledger key", async () => {
    const { crypto, active, book } = await confirmed();
    const exported = active.record.ap2;
    expect(exported).toBeDefined();
    const read = readSdJwt(crypto, exported ?? "");
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.kid).toBe(crypto.keyId);
    expect(read.claims).toMatchObject({
      vct: "mandate.payment.open.1",
      cnf: { kid: crypto.keyId },
      x_budget_unit: "minor",
    });
    // The terms come back, disclosed, exactly as the AP2 export writes them for this mandate.
    expect(read.claims).toEqual(
      JSON.parse(
        JSON.stringify(toAp2OpenPaymentMandate(active.mandate, crypto.keyId))
      )
    );
    // The signed records still verify: the export sits beside the record, not in it.
    expect(verifyRecords(crypto, await book.recordsOf(person))).toEqual([]);
  });

  it("hides the constraints until disclosed: the JWT alone names no payee or amount", async () => {
    const { crypto, active } = await confirmed();
    const [jwt = ""] = (active.record.ap2 ?? "").split("~");
    const payload = Buffer.from(
      jwt.split(".")[1] ?? "",
      "base64url"
    ).toString();
    expect(payload).not.toContain("Le Petit");
    expect(payload).not.toContain("15000");
    expect(payload).toContain("_sd");
    expect(readSdJwt(crypto, `${jwt}~`)).toMatchObject({
      ok: true,
      claims: { vct: "mandate.payment.open.1" },
    });
  });

  it("puts a closed Payment Mandate on each payment's record, bound to the terms said yes to", async () => {
    const { desk, crypto, active } = await confirmed();
    const paid = await desk.pay(
      {
        personRef: person,
        payee: table,
        amount: { amountMinor: 12_000, currency: "USD" },
        purpose: "dinner for two, Saturday 8pm",
        requestId: "booking-ap2",
      },
      ctl
    );
    expect(paid.kind).toBe("paid");
    if (paid.kind !== "paid") return;
    const read = readSdJwt(crypto, paid.record?.ap2 ?? "");
    expect(read).toMatchObject({
      ok: true,
      claims: {
        vct: "mandate.payment.1",
        transaction_id: active.mandate.termsHash,
        payee: { id: table.id, name: table.name },
        payment_amount: { amount: 12_000, currency: "USD" },
        payment_instrument: {
          id: "stripe:pm_card_visa",
          type: "card",
          description: "Visa ending 4242",
        },
      },
    });
  });

  it("refuses a changed signature, a changed disclosure and one disclosed twice", async () => {
    const crypto = testCrypto();
    const other = testCrypto();
    const token = issueSdJwt({
      crypto,
      open: { vct: "mandate.payment.1" },
      hidden: { payment_amount: { amount: 100, currency: "USD" } },
    });
    expect(readSdJwt(crypto, token).ok).toBe(true);
    // Signed by another key under the same key id.
    expect(readSdJwt(other, token)).toEqual({
      ok: false,
      problem: "signature",
    });
    const [jwt = "", disclosure = ""] = token.split("~");
    const forged = Buffer.from(
      JSON.stringify(["salt", "payment_amount", { amount: 1, currency: "USD" }])
    ).toString("base64url");
    expect(readSdJwt(crypto, `${jwt}~${forged}~`)).toEqual({
      ok: false,
      problem: "disclosure",
    });
    expect(readSdJwt(crypto, `${jwt}~${disclosure}~${disclosure}~`)).toEqual({
      ok: false,
      problem: "disclosure",
    });
    expect(readSdJwt(crypto, jwt)).toEqual({ ok: false, problem: "shape" });
  });

  it("makes a fresh salt each time, so two exports of one mandate share no digest", async () => {
    const { crypto, active } = await confirmed();
    const first = ap2OpenMandateSdJwt(crypto, active.mandate);
    const second = ap2OpenMandateSdJwt(crypto, active.mandate);
    expect(first).not.toBe(second);
    expect(readSdJwt(crypto, second).ok).toBe(true);
  });
});

describe("a shared payment token under a mandate (AGB-p6-p7-4)", () => {
  const dinner = {
    personRef: person,
    payee: table,
    amount: { amountMinor: 12_000, currency: "USD" },
    purpose: "dinner for two, Saturday 8pm",
    requestId: "booking-spt",
  };

  it("issues one token for this payment only, from the mandate's card, to the seller's profile", async () => {
    const { desk, crypto, clock, active } = await confirmed();
    const fake = new FakeStripeSharedTokens();
    const issued = await desk.issueSharedToken(
      {
        request: dinner,
        scheme: sharedTokens(fake),
        sellerRef: "profile_test_le_petit",
        lifetimeMs: 30 * 60_000,
      },
      ctl
    );
    expect(issued).toMatchObject({ kind: "issued", state: "active" });
    const [token] = [...fake.tokens.values()];
    expect(token).toMatchObject({
      payment_method: "pm_card_visa",
      seller: "profile_test_le_petit",
      currency: "usd",
      max_amount: 12_000,
      expires_at: Math.floor((clock.now + 30 * 60_000) / 1000),
    });
    // On the record, with AP2's closed mandate bound to the terms they confirmed.
    if (issued.kind !== "issued") return;
    expect(issued.record?.record).toMatchObject({
      kind: "credential_issued",
      outcome: "pending",
      providerPaymentId: issued.credentialRef,
    });
    expect(readSdJwt(crypto, issued.record?.ap2 ?? "")).toMatchObject({
      ok: true,
      claims: { transaction_id: active.mandate.termsHash },
    });
    // A retry is the same token, never a second.
    const again = await desk.issueSharedToken(
      {
        request: dinner,
        scheme: sharedTokens(fake),
        sellerRef: "profile_test_le_petit",
        lifetimeMs: 30 * 60_000,
      },
      ctl
    );
    expect(again).toMatchObject({
      kind: "issued",
      credentialRef: issued.credentialRef,
    });
    expect(fake.issued).toBe(1);
  });

  it("holds the mandate's budget while it waits, and issues nothing outside the mandate", async () => {
    const { desk } = await confirmed();
    const fake = new FakeStripeSharedTokens();
    const scheme = sharedTokens(fake);
    const lifetimeMs = 30 * 60_000;
    const issue = (requestId: string) =>
      desk.issueSharedToken(
        {
          request: { ...dinner, requestId },
          scheme,
          sellerRef: "profile_test_le_petit",
          lifetimeMs,
        },
        ctl
      );
    // One after another, as a person's payments are.
    await issue("one");
    await issue("two");
    await issue("three");
    // 40,000 a month: three of 12,000 fit, a fourth does not, as a payment would not.
    const fourth = await desk.issueSharedToken(
      {
        request: { ...dinner, requestId: "four" },
        scheme,
        sellerRef: "profile_test_le_petit",
        lifetimeMs,
      },
      ctl
    );
    expect(fourth).toEqual({ kind: "refused", why: "outside_mandate" });
    const elsewhere = await desk.issueSharedToken(
      {
        request: {
          ...dinner,
          requestId: "other",
          payee: { id: "https://other.example", name: "Other" },
        },
        scheme,
        sellerRef: "profile_test_other",
        lifetimeMs,
      },
      ctl
    );
    expect(elsewhere).toEqual({ kind: "refused", why: "outside_mandate" });
    expect(fake.issued).toBe(3);
  });
});
