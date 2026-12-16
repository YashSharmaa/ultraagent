/**
 * A fake Stripe in Stripe's own wire format, for the payouts adapter and the restricted-key
 * connector (9B, WS-34): `GET /v1/payouts` filtered by `arrival_date[gte]` and `[lt]` and paged by
 * `limit` and `starting_after`, newest first as Stripe lists them, and `GET /v1/balance_transactions
 * ?payout=` with the same paging. Only the one restricted key it was made with is let in: any other
 * is a 401, and a key it is told cannot read payouts is a 403, each with Stripe's own error body.
 */
export interface FakePayout {
  readonly id: string;
  readonly amount: number;
  readonly currency: string;
  readonly status: "paid" | "pending" | "in_transit" | "failed" | "canceled";
  readonly arrival_date: number;
  readonly failure_code?: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly amount: number;
    readonly fee: number;
    readonly type: string;
    readonly reporting_category: string;
    readonly source: string;
  }[];
}

function errorBody(status: number, message: string) {
  return new Response(
    JSON.stringify({ error: { type: "invalid_request_error", message } }),
    { status, headers: { "content-type": "application/json" } }
  );
}

function listOf(items: readonly { readonly id: string }[], url: URL) {
  const limit = Number(url.searchParams.get("limit") ?? "10");
  const after = url.searchParams.get("starting_after");
  const start =
    after === null ? 0 : items.findIndex((item) => item.id === after) + 1;
  const page = items.slice(start, start + limit);
  return new Response(
    JSON.stringify({
      object: "list",
      data: page,
      has_more: start + limit < items.length,
      url: url.pathname,
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

export class FakeStripe {
  /** Each request, as `GET /v1/payouts`, in order. */
  readonly hits: string[] = [];

  constructor(
    private readonly key: string,
    private readonly payouts: readonly FakePayout[] = [],
    private readonly options: { readonly cannotReadPayouts?: boolean } = {}
  ) {}

  handle(request: Request): Response {
    const url = new URL(request.url);
    this.hits.push(`${request.method} ${url.pathname}`);
    if (url.host !== "api.stripe.com") return errorBody(404, "Unknown host.");
    if (request.headers.get("authorization") !== `Bearer ${this.key}`) {
      return errorBody(401, "Invalid API Key provided.");
    }
    if (this.options.cannotReadPayouts) {
      return errorBody(
        403,
        "The provided key does not have the required permissions."
      );
    }
    if (request.method === "GET" && url.pathname === "/v1/payouts") {
      const from = Number(url.searchParams.get("arrival_date[gte]") ?? "0");
      const to = Number(
        url.searchParams.get("arrival_date[lt]") ??
          String(Number.MAX_SAFE_INTEGER)
      );
      return listOf(
        this.payouts
          .filter(
            (payout) => payout.arrival_date >= from && payout.arrival_date < to
          )
          .toSorted((a, b) => b.arrival_date - a.arrival_date)
          .map((payout) => ({
            object: "payout",
            id: payout.id,
            amount: payout.amount,
            currency: payout.currency,
            status: payout.status,
            arrival_date: payout.arrival_date,
            failure_code: payout.failure_code ?? null,
          })),
        url
      );
    }
    if (
      request.method === "GET" &&
      url.pathname === "/v1/balance_transactions"
    ) {
      const payout = this.payouts.find(
        (one) => one.id === url.searchParams.get("payout")
      );
      return listOf(
        (payout?.lines ?? []).map((line) =>
          Object.assign(
            {
              object: "balance_transaction",
              net: line.amount - line.fee,
              currency: payout?.currency ?? "usd",
            },
            line
          )
        ),
        url
      );
    }
    return errorBody(404, "Unrecognized request URL.");
  }
}
