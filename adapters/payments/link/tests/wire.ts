/**
 * A fake Link wallet and a fake store speaking the Agentic Commerce Protocol, in their own
 * shapes, for this adapter's tests. Made-up store, items and amounts.
 */
import { z } from "zod";

interface WireCall {
  readonly method: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: unknown;
}

export const storeOrigin = "https://store.example";

export const merchants = JSON.stringify([
  {
    origin: storeOrigin,
    endpoint: `${storeOrigin}/acp`,
    token: "store-key-for-tests",
    networkId: "net_sample_store",
  },
]);

const lineItems = z.object({
  line_items: z.array(z.object({ id: z.string(), quantity: z.number() })),
});

/** Answers as both sides would, with the store's total and the wallet's status set by the test. */
export function fakeRails(state: {
  storeTotal: number;
  walletStatus: string;
  completed?: boolean;
  /** The state the store's complete answers with, where it is neither completed nor canceled. */
  completeStatus?: string;
  /** The store's complete answers with no total line (LAH4). */
  completeWithoutTotal?: boolean;
}) {
  const calls: WireCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    const url = new URL(request.url);
    calls.push({ method: request.method, url, headers: request.headers, body });
    if (url.host === "store.example") {
      if (url.pathname === "/acp/checkout_sessions") {
        const items = lineItems.parse(body).line_items;
        return Response.json({
          id: "cs_1",
          status: "ready_for_payment",
          currency: "usd",
          line_items: items,
          totals: [
            { type: "total", display_text: "Total", amount: state.storeTotal },
          ],
          fulfillment_options: [],
          messages: [],
          links: [{ type: "return_policy", url: `${storeOrigin}/returns` }],
          capabilities: {},
        });
      }
      if (url.pathname.endsWith("/complete")) {
        return Response.json({
          id: "cs_1",
          status:
            state.completeStatus ??
            (state.completed === false ? "canceled" : "completed"),
          currency: "usd",
          line_items: [],
          totals: state.completeWithoutTotal
            ? [
                {
                  type: "grand_total",
                  display_text: "Total",
                  amount: state.storeTotal,
                },
              ]
            : [
                {
                  type: "total",
                  display_text: "Total",
                  amount: state.storeTotal,
                },
              ],
          fulfillment_options: [],
          messages: [],
          links: [{ type: "return_policy", url: `${storeOrigin}/returns` }],
          capabilities: {},
          order: {
            id: "order_1",
            checkout_session_id: "cs_1",
            permalink_url: `${storeOrigin}/orders/order_1`,
          },
        });
      }
      if (url.pathname.endsWith("/cancel")) {
        return Response.json({
          id: "cs_1",
          status: "canceled",
          currency: "usd",
          line_items: [],
          totals: [],
          fulfillment_options: [],
          messages: [],
          links: [],
          capabilities: {},
        });
      }
    }
    if (url.host === "api.link.com") {
      if (request.headers.get("authorization") !== "Bearer wallet-token") {
        return new Response("{}", { status: 401 });
      }
      if (url.pathname === "/spend_requests" && request.method === "POST") {
        return Response.json({
          id: "lsrq_1",
          status: "pending_approval",
          approval_url: "https://app.link.com/activity/approve/lsrq_1",
          created_at: "2026-11-06T00:00:00Z",
          updated_at: "2026-11-06T00:00:00Z",
        });
      }
      if (url.pathname === "/spend_requests/lsrq_1") {
        const answer = {
          id: "lsrq_1",
          status: state.walletStatus,
          created_at: "2026-11-06T00:00:00Z",
          updated_at: "2026-11-06T00:00:00Z",
          shared_payment_token:
            url.searchParams.get("include") === "shared_payment_token" &&
            state.walletStatus === "approved"
              ? { id: "spt_sample_1" }
              : null,
        };
        return Response.json(answer);
      }
      if (url.pathname === "/spend_requests/lsrq_1/cancel") {
        return Response.json({
          id: "lsrq_1",
          status: "canceled",
          created_at: "2026-11-06T00:00:00Z",
          updated_at: "2026-11-06T00:00:00Z",
        });
      }
    }
    return new Response("not here", { status: 404 });
  };
  return { fetch, calls };
}
