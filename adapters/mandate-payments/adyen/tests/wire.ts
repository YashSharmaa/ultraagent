/**
 * A fake Adyen Checkout API (v71), in its documented shapes: sessions in hosted mode, stored payment
 * methods, payments by stored method, refunds, and the Idempotency-Key header answered with the
 * first result. Made-up ids and amounts; the test card lives only here, on Adyen's own page.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

export function fakeAdyen() {
  const byKey = new Map<string, JsonObject>();
  const sessions = new Map<
    string,
    { shopperReference: string; payto: boolean }
  >();
  const stored = new Map<string, JsonObject[]>();
  const payments = new Map<string, { value: number; refunded: number }>();
  const typed: string[] = [];
  let charges = 0;
  let refunds = 0;
  let dropNext = false;
  let counter = 0;
  const seen: { path: string; headers: Headers; body: JsonValue }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { request, url, body, read } = await readWire(input, init);
    seen.push({ path: url.pathname, headers: request.headers, body });
    if (url.host !== "checkout-test.adyen.com")
      return new Response(null, { status: 599 });
    if (!request.headers.get("x-api-key"))
      return Response.json({ status: 401 }, { status: 401 });
    const key = request.headers.get("idempotency-key");
    const remembered = key ? byKey.get(`${url.pathname}|${key}`) : undefined;
    if (remembered) return Response.json(remembered);
    const remember = (answer: JsonObject) => {
      if (key) byKey.set(`${url.pathname}|${key}`, answer);
      return answer;
    };
    const path = url.pathname.replace(/^\/v71/u, "");
    if (request.method === "POST" && path === "/sessions") {
      counter += 1;
      const id = `CS${String(counter)}`;
      sessions.set(id, {
        shopperReference: read.str("shopperReference"),
        payto:
          z
            .array(z.string())
            .safeParse(read.at("allowedPaymentMethods"))
            .data?.includes("payto") === true,
      });
      return Response.json(
        remember({
          id,
          url: `https://checkoutshopper-test.adyen.com/checkoutshopper/pay/${id}`,
        })
      );
    }
    if (request.method === "GET" && path === "/storedPaymentMethods") {
      const methods =
        stored.get(url.searchParams.get("shopperReference") ?? "") ?? [];
      return Response.json({ storedPaymentMethods: methods });
    }
    if (request.method === "POST" && path === "/payments") {
      counter += 1;
      charges += 1;
      const psp = `PSP${String(counter).padStart(6, "0")}X`;
      payments.set(psp, { value: read.num("amount.value"), refunded: 0 });
      const answer = remember({
        pspReference: psp,
        resultCode: "Authorised",
        merchantReference: read.str("reference"),
      });
      if (dropNext) {
        dropNext = false;
        throw new TypeError("fetch failed");
      }
      return Response.json(answer);
    }
    const refund = /^\/payments\/([^/]+)\/refunds$/u.exec(path);
    if (request.method === "POST" && refund) {
      const payment = payments.get(refund[1] ?? "");
      const value = read.num("amount.value");
      if (!payment || payment.refunded + value > payment.value) {
        return Response.json(
          { status: 422, errorCode: "167" },
          { status: 422 }
        );
      }
      counter += 1;
      refunds += 1;
      payment.refunded += value;
      return Response.json(
        remember({ pspReference: `RFD${String(counter)}`, status: "received" })
      );
    }
    return Response.json({ status: 404 }, { status: 404 });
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
    sessions,
    /** The person finishes on Adyen's page: a card, or a wallet, or a PayTo agreement in their bank. */
    complete(sessionUrl: string, how: "card" | "applepay" | "payto" = "card") {
      const id = sessionUrl.split("/").at(-1) ?? "";
      const session = sessions.get(id);
      if (!session) throw new Error("No such session.");
      counter += 1;
      const methods = stored.get(session.shopperReference) ?? [];
      if (how === "payto") {
        typed.push("062000 12345678");
        methods.push({ id: `PT${String(counter)}`, type: "payto" });
      } else {
        typed.push("4111111111111111");
        methods.push({
          id: `SM${String(counter)}`,
          type: "scheme",
          brand: how === "applepay" ? "visa_applepay" : "visa",
          lastFour: "1111",
        });
      }
      stored.set(session.shopperReference, methods);
    },
  };
}
