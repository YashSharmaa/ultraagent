/**
 * Stripe's API as its docs describe it, for payments under a mandate: customers, Checkout in setup
 * mode, off-session PaymentIntents, search by metadata, and refunds. The `Idempotency-Key` header
 * returns the first request's saved answer, errors included, and a key reused with different
 * parameters is refused (docs.stripe.com/api/idempotent_requests). Test-mode keys only.
 */
import { FakeWire, formOf, json } from "./common";
import type { FakeBody, FakeRequest } from "./common";

interface Intent {
  id: string;
  status: string;
  amount: number;
  currency: string;
  customer: string | undefined;
  payment_method: string;
  metadata: Record<string, string>;
  latest_charge: { id: string; receipt_url: string };
  transfer_destination?: string | undefined;
  refunded: number;
}

function bodyOf(intent: Intent): FakeBody {
  return { ...intent };
}

export class FakeStripeMandates {
  /** Money actually taken: one per successful PaymentIntent. */
  charges = 0;
  /** Refunds actually made. */
  refunds = 0;
  /** Search trails writes, as Stripe's does: while true, search finds nothing. */
  searchLags = false;
  readonly intents = new Map<string, Intent>();
  readonly sessions = new Map<
    string,
    { id: string; status: string; customer: string; pm?: string }
  >();
  readonly #saved = new Map<
    string,
    { params: string; status: number; body: FakeBody }
  >();
  #seq = 0;
  readonly wire = new FakeWire((request) => this.#handle(request));

  #id(prefix: string) {
    this.#seq += 1;
    return `${prefix}_test${String(this.#seq).padStart(6, "0")}`;
  }

  /** The person finishes Stripe's setup page with this test card. */
  completeSetup(sessionId: string, paymentMethod = "pm_card_visa") {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = "complete";
      session.pm = paymentMethod;
    }
  }

  #handle(request: FakeRequest) {
    const auth = request.headers.authorization ?? "";
    if (!/^Bearer (?:sk|rk)_test_/u.test(auth)) {
      return json(401, {
        error: { type: "invalid_request_error", code: "api_key_invalid" },
      });
    }
    const key = request.headers["idempotency-key"];
    if (request.method === "POST" && key) {
      const params = `${request.url.pathname}?${request.body}`;
      const saved = this.#saved.get(key);
      if (saved) {
        if (saved.params !== params) {
          return json(400, {
            error: {
              type: "idempotency_error",
              code: "idempotency_key_in_use",
            },
          });
        }
        return json(saved.status, saved.body);
      }
      const [status, body] = this.#route(request);
      this.#saved.set(key, { params, status, body });
      return json(status, body);
    }
    const [status, body] = this.#route(request);
    return json(status, body);
  }

  #route(request: FakeRequest): [number, FakeBody] {
    const path = request.url.pathname;
    const form = formOf(request.body);
    if (request.method === "POST" && path === "/v1/customers") {
      return [200, { id: this.#id("cus"), object: "customer" }];
    }
    if (request.method === "POST" && path === "/v1/checkout/sessions") {
      const id = this.#id("cs_test");
      this.sessions.set(id, {
        id,
        status: "open",
        customer: form.customer ?? "",
      });
      return [
        200,
        {
          id,
          url: `https://checkout.stripe.com/c/pay/${id}`,
          status: "open",
          customer: form.customer,
        },
      ];
    }
    const session = /^\/v1\/checkout\/sessions\/([^/]+)$/u.exec(path);
    if (request.method === "GET" && session) {
      const found = this.sessions.get(session[1] ?? "");
      if (!found) return [404, { error: { code: "resource_missing" } }];
      return [
        200,
        {
          id: found.id,
          status: found.status,
          customer: found.customer,
          url: null,
          setup_intent:
            found.status === "complete"
              ? {
                  id: "seti_test",
                  status: "succeeded",
                  payment_method: {
                    id: found.pm,
                    type: "card",
                    card: { brand: "visa", last4: "4242" },
                  },
                }
              : {
                  id: "seti_test",
                  status: "requires_payment_method",
                  payment_method: null,
                },
        },
      ];
    }
    if (request.method === "POST" && path === "/v1/payment_intents") {
      const id = this.#id("pi");
      const intent: Intent = {
        id,
        status: "succeeded",
        amount: Number(form.amount),
        currency: form.currency ?? "",
        customer: form.customer,
        payment_method: form.payment_method ?? "",
        metadata: { idempotency: form["metadata[idempotency]"] ?? "" },
        latest_charge: {
          id: `ch_${id}`,
          receipt_url: `https://pay.stripe.com/receipts/${id}`,
        },
        transfer_destination: form["transfer_data[destination]"],
        refunded: 0,
      };
      if (form.off_session !== "true" || form.confirm !== "true") {
        return [
          400,
          {
            error: { type: "invalid_request_error", code: "parameter_missing" },
          },
        ];
      }
      if (intent.payment_method === "pm_card_chargeDeclined") {
        intent.status = "requires_payment_method";
        this.intents.set(id, intent);
        return [
          402,
          {
            error: {
              type: "card_error",
              code: "card_declined",
              decline_code: "generic_decline",
              payment_intent: { id, status: intent.status },
            },
          },
        ];
      }
      if (intent.payment_method === "pm_card_authenticationRequired") {
        intent.status = "requires_payment_method";
        this.intents.set(id, intent);
        return [
          402,
          {
            error: {
              type: "card_error",
              code: "authentication_required",
              payment_intent: { id, status: intent.status },
            },
          },
        ];
      }
      this.charges += 1;
      this.intents.set(id, intent);
      return [200, { ...intent }];
    }
    if (request.method === "GET" && path === "/v1/payment_intents/search") {
      const query = request.url.searchParams.get("query") ?? "";
      const wanted = /metadata\['idempotency'\]:'([^']+)'/u.exec(query)?.[1];
      const data = this.searchLags
        ? []
        : [...this.intents.values()].filter(
            (intent) => intent.metadata.idempotency === wanted
          );
      return [200, { object: "search_result", data: data.map(bodyOf) }];
    }
    const intent = /^\/v1\/payment_intents\/([^/]+)$/u.exec(path);
    if (request.method === "GET" && intent) {
      const found = this.intents.get(intent[1] ?? "");
      return found
        ? [200, { ...found }]
        : [404, { error: { code: "resource_missing" } }];
    }
    if (request.method === "POST" && path === "/v1/refunds") {
      const found = this.intents.get(form.payment_intent ?? "");
      const amount = Number(form.amount);
      if (
        found?.status !== "succeeded" ||
        found.refunded + amount > found.amount
      ) {
        return [
          400,
          {
            error: {
              type: "invalid_request_error",
              code: "charge_already_refunded",
            },
          },
        ];
      }
      found.refunded += amount;
      this.refunds += 1;
      return [
        200,
        {
          id: this.#id("re"),
          status: "succeeded",
          amount,
          currency: found.currency,
        },
      ];
    }
    return [404, { error: { code: "resource_missing" } }];
  }
}
