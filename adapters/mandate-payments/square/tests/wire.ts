/**
 * A fake Square, in the shapes of its documented Customers, Cards, Payments and Refunds APIs, with
 * its idempotency: a create with a key already seen returns the first object. Made-up ids, cards
 * and amounts. Square's test card number lives only here, as typed into Square's own fields.
 */
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

const testCard = "4111111111111111";

interface Payment {
  id: string;
  status: string;
  amount: number;
  currency: string;
  refunded: number;
  receipt_url: string;
}

interface Card {
  id: string;
  card_brand: string;
  last_4: string;
  enabled: boolean;
  customer_id: string;
  reference_id: string;
}

interface Refund {
  id: string;
  status: string;
  amount_money: { amount: number; currency: string };
}

interface Seen {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export function fakeSquare() {
  const customersByKey = new Map<string, string>();
  const cardsByKey = new Map<string, Card>();
  const paymentsByKey = new Map<string, Payment>();
  const refundsByKey = new Map<string, Refund>();
  const nonces = new Map<string, string>();
  const cards: Card[] = [];
  const payments = new Map<string, Payment>();
  let charges = 0;
  let refunds = 0;
  let dropNext = false;
  let counter = 0;
  const typed: string[] = [];
  const seen: Seen[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { request, url, body, read } = await readWire(input, init);
    seen.push({
      method: request.method,
      path: url.pathname,
      headers: request.headers,
      body,
    });
    if (url.host !== "connect.squareupsandbox.com")
      return new Response(null, { status: 599 });
    if (!request.headers.get("authorization")?.startsWith("Bearer ")) {
      return Response.json(
        { errors: [{ code: "UNAUTHORIZED" }] },
        { status: 401 }
      );
    }
    const key = read.str("idempotency_key");
    if (request.method === "POST" && url.pathname === "/v2/customers") {
      const id = customersByKey.get(key) ?? `CUST${String((counter += 1))}`;
      customersByKey.set(key, id);
      return Response.json({ customer: { id } });
    }
    if (request.method === "POST" && url.pathname === "/v2/cards") {
      const number = nonces.get(read.str("source_id"));
      if (!number)
        return Response.json(
          { errors: [{ code: "INVALID_CARD" }] },
          { status: 400 }
        );
      const card = cardsByKey.get(key) ?? {
        id: `ccof:${String((counter += 1))}`,
        card_brand: "VISA",
        last_4: number.slice(-4),
        enabled: true,
        customer_id: read.str("card.customer_id"),
        reference_id: read.str("card.reference_id"),
      };
      if (!cardsByKey.has(key)) cards.push(card);
      cardsByKey.set(key, card);
      return Response.json({ card });
    }
    if (request.method === "GET" && url.pathname === "/v2/cards") {
      const found = cards.filter(
        (card) =>
          card.customer_id === url.searchParams.get("customer_id") &&
          card.reference_id === url.searchParams.get("reference_id")
      );
      return Response.json(found.length > 0 ? { cards: found } : {});
    }
    if (request.method === "POST" && url.pathname === "/v2/payments") {
      const earlier = paymentsByKey.get(key);
      if (earlier) return Response.json({ payment: earlier });
      counter += 1;
      charges += 1;
      const payment: Payment = {
        id: `PAY${String(counter)}`,
        status: "COMPLETED",
        amount: read.num("amount_money.amount"),
        currency: read.str("amount_money.currency"),
        refunded: 0,
        receipt_url: `https://squareupsandbox.com/receipt/preview/PAY${String(counter)}`,
      };
      payments.set(payment.id, payment);
      paymentsByKey.set(key, payment);
      if (dropNext) {
        dropNext = false;
        throw new TypeError("fetch failed");
      }
      return Response.json({ payment });
    }
    if (request.method === "GET" && url.pathname.startsWith("/v2/payments/")) {
      const payment = payments.get(url.pathname.split("/").at(-1) ?? "");
      return payment
        ? Response.json({ payment })
        : Response.json({ errors: [{ code: "NOT_FOUND" }] }, { status: 404 });
    }
    if (request.method === "POST" && url.pathname === "/v2/refunds") {
      const earlier = refundsByKey.get(key);
      if (earlier) return Response.json({ refund: earlier });
      const payment = payments.get(read.str("payment_id"));
      const amount = read.num("amount_money.amount");
      if (!payment || payment.refunded + amount > payment.amount) {
        return Response.json(
          { errors: [{ code: "REFUND_AMOUNT_INVALID" }] },
          { status: 400 }
        );
      }
      counter += 1;
      refunds += 1;
      payment.refunded += amount;
      const refund: Refund = {
        id: `REF${String(counter)}`,
        status: "PENDING",
        amount_money: { amount, currency: read.str("amount_money.currency") },
      };
      refundsByKey.set(key, refund);
      return Response.json({ refund });
    }
    return Response.json({ errors: [{ code: "NOT_FOUND" }] }, { status: 404 });
  };

  const fake: FakeProcessor = {
    charges: () => charges,
    refunds: () => refunds,
    dropNextAnswer: () => {
      dropNext = true;
    },
    typedByPerson: () => typed,
  };

  return {
    fetch,
    fake,
    seen,
    /** The person types a card into Square's own fields; the SDK hands the page a one-time token. */
    typeCard(number = testCard) {
      typed.push(number);
      counter += 1;
      const nonce = `cnon:fake-${String(counter)}`;
      nonces.set(nonce, number);
      return nonce;
    },
  };
}
