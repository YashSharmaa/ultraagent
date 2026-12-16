/**
 * Link's agent wallet with shared payment tokens, at a store on the Agentic Commerce Protocol. The
 * store prices first, the wallet is asked for exactly that, and the token goes to the store alone.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import type { Purchase } from "@core/ports/payments";
import { acpVersion } from "../acp";
import { createLinkPort } from "../port";
import { fakeRails, merchants, storeOrigin } from "./wire";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const purchase: Purchase = {
  merchant: { name: "Sample Store", origin: storeOrigin },
  items: [{ name: "Sample mug", quantity: 2, unitMinor: 1200, sku: "mug-1" }],
  total: { amountMinor: 2400, currency: "USD" },
  context:
    "Two sample mugs from Sample Store, which the person chose after comparing them with two other mugs.",
  approvalHash: "a".repeat(64),
  idempotencyKey: "a".repeat(64),
  checkout: {},
  wallet: { accessToken: "wallet-token" },
};

function port(rails: ReturnType<typeof fakeRails>, env = merchants) {
  return createLinkPort({
    env: { LINK_CLIENT_ID: "x", ACP_MERCHANTS: env },
    fetch: rails.fetch,
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
}

describe("the Link rail", () => {
  it("takes only a store that has given us a key", () => {
    const rails = fakeRails({ storeTotal: 2400, walletStatus: "approved" });
    expect(port(rails).accepts(purchase)).toBe(true);
    expect(
      port(rails).accepts({
        ...purchase,
        merchant: { name: "Elsewhere", origin: "https://elsewhere.example" },
      })
    ).toBe(false);
    expect(port(rails, "not json").accepts(purchase)).toBe(false);
  });

  it("prices at the store, then asks the wallet for exactly that, as a token and never a card", async () => {
    const rails = fakeRails({
      storeTotal: 2400,
      walletStatus: "pending_approval",
    });
    const started = await port(rails).start(purchase, ctl);
    expect(started).toEqual({
      kind: "awaiting_approval",
      railRef: "lsrq_1|cs_1",
      approvalUrl: "https://app.link.com/activity/approve/lsrq_1",
      expiresAt: undefined,
    });
    const [session, spend] = rails.calls;
    expect(session?.url.href).toBe(`${storeOrigin}/acp/checkout_sessions`);
    expect(session?.headers.get("api-version")).toBe(acpVersion);
    expect(session?.headers.get("authorization")).toBe(
      "Bearer store-key-for-tests"
    );
    expect(session?.headers.get("idempotency-key")).toBe(
      `${"a".repeat(64)}:session`
    );
    expect(session?.body).toEqual({
      line_items: [{ id: "mug-1", quantity: 2 }],
      currency: "usd",
    });
    expect(spend?.url.href).toBe("https://api.link.com/spend_requests");
    expect(spend?.body).toMatchObject({
      credential_type: "shared_payment_token",
      network_id: "net_sample_store",
      amount: 2400,
      currency: "usd",
      request_approval: true,
      idempotency_key: "a".repeat(64),
      totals: [{ type: "total", display_text: "Total", amount: 2400 }],
    });
    expect(JSON.stringify(spend?.body)).not.toMatch(/"card"/u);
    expect(String(spend?.body && JSON.stringify(spend.body))).toContain(
      purchase.context
    );
  });

  it("asks the wallet for nothing when the store's total is not the approved one", async () => {
    const rails = fakeRails({
      storeTotal: 2600,
      walletStatus: "pending_approval",
    });
    await expect(port(rails).start(purchase, ctl)).rejects.toMatchObject({
      code: "payments.price_changed",
    });
    expect(rails.calls.map((call) => call.url.pathname)).toEqual([
      "/acp/checkout_sessions",
      "/acp/checkout_sessions/cs_1/cancel",
    ]);
  });

  it.each([
    ["pending_approval", "awaiting_approval"],
    ["approved", "approved"],
    ["denied", "denied"],
    ["expired", "expired"],
    ["something_new", "failed"],
  ] as const)("reads a wallet's %s as %s", async (walletStatus, state) => {
    const rails = fakeRails({ storeTotal: 2400, walletStatus });
    expect(await port(rails).status("lsrq_1|cs_1", purchase, ctl)).toBe(state);
  });

  it("pays the store with the one-time token, and comes back with the store's own receipt", async () => {
    const rails = fakeRails({ storeTotal: 2400, walletStatus: "approved" });
    const receipt = await port(rails).finish("lsrq_1|cs_1", purchase, ctl);
    expect(receipt).toEqual({
      orderId: "order_1",
      total: { amountMinor: 2400, currency: "USD" },
      merchantOrigin: storeOrigin,
      orderUrl: `${storeOrigin}/orders/order_1`,
      returnsUrl: `${storeOrigin}/returns`,
    });
    const [token, complete] = rails.calls;
    expect(token?.url.searchParams.get("include")).toBe("shared_payment_token");
    expect(complete?.url.pathname).toBe("/acp/checkout_sessions/cs_1/complete");
    expect(complete?.body).toEqual({
      payment_data: { token: "spt_sample_1", provider: "stripe" },
    });
    // The token went to the store, and nowhere else.
    expect(
      rails.calls
        .filter((call) =>
          JSON.stringify(call.body ?? "").includes("spt_sample_1")
        )
        .map((call) => call.url.host)
    ).toEqual(["store.example"]);
  });

  it("gives the store who is buying at checkout, and never when the cart is priced", async () => {
    const buyer = {
      name: "Sam Sample",
      email: "sam@example.com",
      address: "1 Sample Street, Springfield",
    };
    const rails = fakeRails({ storeTotal: 2400, walletStatus: "approved" });
    await port(rails).start({ ...purchase, buyer }, ctl);
    expect(JSON.stringify(rails.calls.map((call) => call.body))).not.toMatch(
      /Sam Sample|sam@example\.com|Sample Street/u
    );
    const finishing = fakeRails({ storeTotal: 2400, walletStatus: "approved" });
    await port(finishing).finish("lsrq_1|cs_1", { ...purchase, buyer }, ctl);
    const complete = finishing.calls.find((call) =>
      call.url.pathname.endsWith("/complete")
    );
    expect(complete?.body).toEqual({
      payment_data: { token: "spt_sample_1", provider: "stripe" },
      buyer: { name: "Sam Sample", email: "sam@example.com" },
      fulfillment_address: { text: "1 Sample Street, Springfield" },
    });
  });

  // LAH4: the token went to the store with the complete, so only the store's own word that it took
  // no payment says nothing was paid; any other answer is one we could not take, and may be paid.
  it.each([
    [{ completed: false }, "payments.store_declined"],
    [{ completeStatus: "ready_for_payment" }, "payments.store_declined"],
    [{ completeStatus: "processing" }, "payments.store_unreadable"],
    [{ completeStatus: "in_progress" }, "payments.store_unreadable"],
    [{ completeWithoutTotal: true }, "payments.store_unreadable"],
  ] as const)("reads a store's complete of %o as %s", async (answer, code) => {
    const rails = fakeRails({
      storeTotal: 2400,
      walletStatus: "approved",
      ...answer,
    });
    await expect(
      port(rails).finish("lsrq_1|cs_1", purchase, ctl)
    ).rejects.toMatchObject({ code });
  });

  it("pays nothing before the wallet has approved", async () => {
    const rails = fakeRails({
      storeTotal: 2400,
      walletStatus: "pending_approval",
    });
    await expect(
      port(rails).finish("lsrq_1|cs_1", purchase, ctl)
    ).rejects.toMatchObject({
      code: "payments.not_approved",
    });
    expect(
      rails.calls.some((call) => call.url.pathname.endsWith("/complete"))
    ).toBe(false);
  });

  it("says a wallet that is not connected is not connected", async () => {
    const rails = fakeRails({ storeTotal: 2400, walletStatus: "approved" });
    await expect(
      port(rails).status("lsrq_1|cs_1", { ...purchase, wallet: undefined }, ctl)
    ).rejects.toMatchObject({ code: "payments.wallet_not_connected" });
    await expect(
      port(rails).status(
        "lsrq_1|cs_1",
        { ...purchase, wallet: { accessToken: "stale" } },
        ctl
      )
    ).rejects.toMatchObject({ code: "payments.wallet_not_connected" });
  });
});
