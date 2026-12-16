/**
 * Stripe's shared payment tokens as the agent issues them, as its agentic-commerce docs describe
 * them (read 2026-11-25): issue with usage limits and a seller profile, read back, revoke. A token
 * starts `active`, or `requires_action` for a card this fake is told needs 3-D Secure; revoked,
 * it is `deactivated` for good. The `Idempotency-Key` header returns the first answer, and a key
 * reused with other parameters is refused. Test-mode keys only, and the preview version header.
 */
import { FakeWire, formOf, json } from "./common";
import type { FakeBody, FakeRequest } from "./common";

/** One answer of the fake: its status and Stripe's own body for it. */
interface Answer {
  readonly status: number;
  readonly body: FakeBody;
}

interface IssuedToken {
  id: string;
  status: "active" | "requires_action" | "deactivated";
  payment_method: string;
  seller: string;
  currency: string;
  max_amount: number;
  expires_at: number;
}

export class FakeStripeSharedTokens {
  /** Tokens actually issued: one per new issue, never per retry. */
  issued = 0;
  /** A payment method that needs the person's 3-D Secure before a seller may use its token. */
  needsAction = new Set<string>();
  readonly tokens = new Map<string, IssuedToken>();
  readonly #saved = new Map<
    string,
    { params: string; status: number; body: FakeBody }
  >();
  #seq = 0;
  readonly wire = new FakeWire((request) => this.#handle(request));

  #bodyOf(token: IssuedToken): FakeBody {
    return {
      id: token.id,
      object: "shared_payment.issued_token",
      status: token.status,
      usage_limits: {
        currency: token.currency,
        max_amount: token.max_amount,
        expires_at: token.expires_at,
      },
      next_action:
        token.status === "requires_action"
          ? { type: "use_stripe_sdk", use_stripe_sdk: { value: "e30=" } }
          : null,
    };
  }

  #handle(request: FakeRequest) {
    const auth = request.headers.authorization ?? "";
    if (!/^Bearer (?:sk|rk)_test_/u.test(auth)) {
      return json(401, {
        error: { type: "invalid_request_error", code: "api_key_invalid" },
      });
    }
    if (!(request.headers["stripe-version"] ?? "").endsWith(".preview")) {
      return json(400, {
        error: { type: "invalid_request_error", code: "preview_required" },
      });
    }
    const key = request.headers["idempotency-key"];
    const params = `${request.url.pathname}?${request.body}`;
    if (request.method === "POST" && key) {
      const saved = this.#saved.get(key);
      if (saved) {
        return saved.params === params
          ? json(saved.status, saved.body)
          : json(400, {
              error: {
                type: "idempotency_error",
                code: "idempotency_key_in_use",
              },
            });
      }
    }
    const answer = this.#route(request);
    if (request.method === "POST" && key) {
      this.#saved.set(key, {
        params,
        status: answer.status,
        body: answer.body,
      });
    }
    return json(answer.status, answer.body);
  }

  #route(request: FakeRequest): Answer {
    const path = request.url.pathname;
    if (
      request.method === "POST" &&
      path === "/v1/shared_payment/issued_tokens"
    ) {
      const form = formOf(request.body);
      const method = form.payment_method ?? "";
      const seller = form["seller_details[network_business_profile]"] ?? "";
      const maxAmount = Number(form["usage_limits[max_amount]"]);
      const expiresAt = Number(form["usage_limits[expires_at]"]);
      const currency = form["usage_limits[currency]"] ?? "";
      if (
        !method.startsWith("pm_") ||
        !seller.startsWith("profile_") ||
        !Number.isInteger(maxAmount) ||
        maxAmount <= 0 ||
        !Number.isInteger(expiresAt) ||
        !/^[a-z]{3}$/u.test(currency)
      ) {
        return {
          status: 400,
          body: {
            error: { type: "invalid_request_error", code: "parameter_missing" },
          },
        };
      }
      this.#seq += 1;
      this.issued += 1;
      const token: IssuedToken = {
        id: `spt_test${String(this.#seq).padStart(6, "0")}`,
        status: this.needsAction.has(method) ? "requires_action" : "active",
        payment_method: method,
        seller,
        currency,
        max_amount: maxAmount,
        expires_at: expiresAt,
      };
      this.tokens.set(token.id, token);
      return { status: 200, body: this.#bodyOf(token) };
    }
    const match =
      /^\/v1\/shared_payment\/issued_tokens\/(spt_[A-Za-z0-9_]+)(\/revoke)?$/u.exec(
        path
      );
    const token =
      match?.[1] === undefined ? undefined : this.tokens.get(match[1]);
    if (!token) {
      return {
        status: 404,
        body: {
          error: { type: "invalid_request_error", code: "resource_missing" },
        },
      };
    }
    if (request.method === "POST" && match?.[2] === "/revoke") {
      token.status = "deactivated";
      return { status: 200, body: this.#bodyOf(token) };
    }
    if (request.method === "GET" && match?.[2] === undefined) {
      return { status: 200, body: this.#bodyOf(token) };
    }
    return {
      status: 405,
      body: { error: { type: "invalid_request_error", code: "method" } },
    };
  }
}
