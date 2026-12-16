/** eBay Post-Order v2 against a fake in its documented shapes. Made-up orders. */
import { describe, expect, it } from "vitest";
import { createEbayPostOrderPort, returnReasonOf } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };
const access = { accessToken: "grant" };
const order = {
  orderId: "23-45678-90123",
  itemId: "110000000001",
  transactionId: "0",
};

function fake(answer: (request: Request) => Response) {
  const seen: {
    method: string;
    url: string;
    body: string;
    headers: Headers;
  }[] = [];
  const port = createEbayPostOrderPort({
    env: {
      EBAY_CLIENT_ID: "id",
      EBAY_CLIENT_SECRET: "s",
      EBAY_ENVIRONMENT: "sandbox",
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push({
        method: request.method,
        url: request.url,
        body: await request.clone().text(),
        headers: request.headers,
      });
      return answer(request);
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("eBay Post-Order", () => {
  it("requests a cancellation as the buyer, and calls it requested with eBay's id", async () => {
    const { port, seen } = fake(() =>
      Response.json({ cancelId: 5_000_000_001 }, { status: 201 })
    );
    const result = await port.cancel(
      { access, order, reason: "Ordered by mistake", idempotencyKey: "k" },
      ctl
    );
    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "https://api.sandbox.ebay.com/post-order/v2/cancellation",
    });
    expect(seen[0]?.headers.get("authorization")).toBe("IAF grant");
    expect(seen[0]?.headers.get("x-ebay-c-marketplace-id")).toBe("EBAY_AU");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toMatchObject({
      legacyOrderId: "23-45678-90123",
    });
    expect(result).toEqual({ state: "requested", storeRef: "5000000001" });
  });

  it("does not offer to start a return while no caller carries the item and sale ids (cold audit 189)", () => {
    const { port } = fake(() => new Response(null, { status: 500 }));
    // The after-sale desk passes an order's id alone, so the return goes to eBay's own page.
    expect(port.abilities.startReturn).toBe(false);
  });

  it("creates a return with eBay's reason, and reads its refund back", async () => {
    const created = fake(() =>
      Response.json({ returnId: "5000123456" }, { status: 201 })
    );
    const started = await created.port.startReturn(
      { access, order, reason: "Too small", quantity: 1, idempotencyKey: "k" },
      ctl
    );
    expect(JSON.parse(created.seen[0]?.body ?? "{}")).toMatchObject({
      itemId: "110000000001",
      transactionId: "0",
      reason: "WRONG_SIZE",
      returnQuantity: 1,
      type: "MONEY_BACK",
    });
    expect(started).toEqual({ state: "requested", storeRef: "5000123456" });
    const read = fake(() =>
      Response.json({
        summary: {
          returnId: "5000123456",
          state: "CLOSED",
          status: "REFUND_ISSUED",
          buyerTotalRefund: {
            actualRefundAmount: { value: 42, currency: "AUD" },
          },
        },
      })
    );
    expect(
      await read.port.refund({ access, order, returnId: "5000123456" }, ctl)
    ).toMatchObject({
      state: "issued",
      amount: { amountMinor: 4200, currency: "AUD" },
      storeRef: "5000123456",
    });
    expect(read.seen[0]?.url).toBe(
      "https://api.sandbox.ebay.com/post-order/v2/return/5000123456"
    );
  });

  it("says refused on eBay's no, and never resends a write whose answer was unclear", async () => {
    expect(
      await fake(
        () => new Response("not eligible", { status: 400 })
      ).port.cancel({ access, order, reason: "x", idempotencyKey: "k" }, ctl)
    ).toMatchObject({ state: "refused" });
    let calls = 0;
    const flaky = fake(() => {
      calls += 1;
      return new Response(null, { status: 502 });
    });
    await expect(
      flaky.port.cancel(
        { access, order, reason: "x", idempotencyKey: "k" },
        ctl
      )
    ).rejects.toMatchObject({ retryable: false });
    expect(calls).toBe(1);
    await expect(
      fake(() => Response.json({})).port.cancel(
        {
          access: { accessToken: "" },
          order,
          reason: "x",
          idempotencyKey: "k",
        },
        ctl
      )
    ).rejects.toThrow("not connected eBay");
  });

  it("maps a person's words to eBay's reasons", () => {
    expect(returnReasonOf("it arrived broken")).toBe("DEFECTIVE_ITEM");
    expect(returnReasonOf("not what I ordered, wrong colour")).toBe(
      "NOT_AS_DESCRIBED"
    );
    expect(returnReasonOf("changed my mind")).toBe("NO_LONGER_NEED_ITEM");
  });
});
