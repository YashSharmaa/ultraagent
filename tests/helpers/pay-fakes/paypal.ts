/**
 * PayPal's sandbox as its docs describe it, for payments under a mandate: OAuth client credentials,
 * vault setup and payment tokens, Orders v2 with a vault_id, captures and refunds. `PayPal-Request-Id`
 * returns the first answer for a repeat; `invoice_id` is refused a second time (DUPLICATE_INVOICE_ID).
 */
import { z } from "zod";
import { FakeWire, json, readJson } from "./common";
import type { FakeBody, FakeRequest } from "./common";

const orderBody = z.looseObject({
  purchase_units: z.array(
    z.looseObject({
      invoice_id: z.string(),
      payee: z.object({ merchant_id: z.string() }).optional(),
    })
  ),
});

export class FakePaypal {
  charges = 0;
  refunds = 0;
  /** Forget saved request ids, as PayPal does after hours. */
  forgetRequestIds = false;
  readonly setups = new Map<string, { id: string; status: string }>();
  readonly orders = new Map<string, FakeBody>();
  readonly #invoices = new Set<string>();
  readonly #saved = new Map<string, string>();
  #seq = 0;
  readonly wire = new FakeWire((request) => this.#handle(request));

  #id(prefix: string) {
    this.#seq += 1;
    return `${prefix}${String(this.#seq).padStart(8, "0")}`;
  }

  approve(setupId: string) {
    const setup = this.setups.get(setupId);
    if (setup) setup.status = "APPROVED";
  }

  #handle(request: FakeRequest) {
    if (request.url.host !== "api-m.sandbox.paypal.com")
      return json(401, { name: "AUTHENTICATION_FAILURE" });
    const path = request.url.pathname;
    if (path === "/v1/oauth2/token")
      return json(200, { access_token: "A21AAtest", expires_in: 32_400 });
    if (request.headers.authorization !== "Bearer A21AAtest")
      return json(401, { name: "AUTHENTICATION_FAILURE" });
    const requestId = request.headers["paypal-request-id"];
    if (request.method === "POST" && requestId && !this.forgetRequestIds) {
      const saved = this.#saved.get(requestId);
      if (saved) return new Response(saved, { status: 201 });
    }
    const respond = (status: number, value: FakeBody) => {
      if (request.method === "POST" && requestId && status < 300)
        this.#saved.set(requestId, JSON.stringify(value));
      return json(status, value);
    };
    const body = readJson(request.body);
    if (request.method === "POST" && path === "/v3/vault/setup-tokens") {
      const id = this.#id("SETUP");
      this.setups.set(id, { id, status: "PAYER_ACTION_REQUIRED" });
      return respond(201, {
        id,
        status: "PAYER_ACTION_REQUIRED",
        links: [
          {
            rel: "approve",
            href: `https://www.sandbox.paypal.com/agreements/approve?approval_session_id=${id}`,
          },
        ],
      });
    }
    const setup = /^\/v3\/vault\/setup-tokens\/([^/]+)$/u.exec(path);
    if (setup) {
      const found = this.setups.get(setup[1] ?? "");
      return found
        ? json(200, found)
        : json(404, { name: "RESOURCE_NOT_FOUND" });
    }
    if (request.method === "POST" && path === "/v3/vault/payment-tokens") {
      return respond(201, {
        id: this.#id("VAULT"),
        customer: { id: "CUST0001" },
      });
    }
    if (request.method === "POST" && path === "/v2/checkout/orders") {
      const unit = orderBody.parse(body).purchase_units[0];
      const invoice = unit?.invoice_id ?? "";
      if (this.#invoices.has(invoice)) {
        return json(422, {
          name: "UNPROCESSABLE_ENTITY",
          details: [{ issue: "DUPLICATE_INVOICE_ID" }],
        });
      }
      this.#invoices.add(invoice);
      const id = this.#id("ORDER");
      const capture = { id: this.#id("CAP"), status: "COMPLETED" };
      this.charges += 1;
      const order = {
        id,
        status: "COMPLETED",
        purchase_units: [
          {
            invoice_id: invoice,
            payee: unit?.payee,
            payments: { captures: [capture] },
          },
        ],
      };
      this.orders.set(id, order);
      return respond(201, order);
    }
    const order = /^\/v2\/checkout\/orders\/([^/]+)$/u.exec(path);
    if (order) {
      const found = this.orders.get(order[1] ?? "");
      return found
        ? json(200, found)
        : json(404, { name: "RESOURCE_NOT_FOUND" });
    }
    if (
      request.method === "POST" &&
      /^\/v2\/payments\/captures\/[^/]+\/refund$/u.test(path)
    ) {
      this.refunds += 1;
      return respond(201, {
        id: this.#id("REF"),
        status: "COMPLETED",
        amount: body.amount ?? null,
      });
    }
    return json(404, { name: "RESOURCE_NOT_FOUND" });
  }
}
