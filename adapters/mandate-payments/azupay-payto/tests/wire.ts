/**
 * A fake Azupay PayTo API (UAT), in its documented shapes: an agreement request with a hosted
 * session, agreement search, Payment Initiation keyed by clientTransactionId, its status, and
 * refunds. Made-up ids, PayIDs and amounts.
 */
import type { JsonValue } from "@core/control-plane/types";
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

interface Initiation {
  paymentInitiationId: string;
  status: string;
  cents: number;
  refunds: { status: string; amount: string }[];
}

function answer(initiation: Initiation) {
  const refunded = initiation.refunds
    .filter((each) => each.status !== "FAILED")
    .reduce((sum, each) => sum + Math.round(Number(each.amount) * 100), 0);
  return {
    PaymentInitiationStatus: {
      paymentInitiationId: initiation.paymentInitiationId,
      status: initiation.status,
      refundInformation: {
        availableBalance: ((initiation.cents - refunded) / 100).toFixed(2),
        requests: initiation.refunds,
      },
    },
  };
}

export function fakeAzupay() {
  const agreements = new Map<string, { status: string; maxCents: number }>();
  const byTransaction = new Map<string, Initiation>();
  const byId = new Map<string, Initiation>();
  const typed: string[] = [];
  let charges = 0;
  let refunds = 0;
  let dropNext = false;
  let counter = 0;
  const seen: { path: string; headers: Headers; body: JsonValue }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { request, url, body, read } = await readWire(input, init);
    seen.push({
      path: `${url.pathname}${url.search}`,
      headers: request.headers,
      body,
    });
    if (url.host !== "api-uat.azupay.com.au")
      return new Response(null, { status: 599 });
    if (!request.headers.get("authorization"))
      return Response.json({}, { status: 401 });
    if (
      request.method === "POST" &&
      url.pathname === "/v1/paymentAgreementRequest"
    ) {
      counter += 1;
      const id = `agr${String(counter)}e81567218cd`;
      agreements.set(id, {
        status: "CREATED",
        maxCents: Math.round(
          read.num("PaymentAgreementRequest.agreementMaximumAmount") * 100
        ),
      });
      return Response.json(
        {
          PaymentAgreementRequest: read.at("PaymentAgreementRequest"),
          PaymentAgreementRequestStatus: {
            paymentAgreementId: id,
            sessionUrl: `https://pay-uat.azupay.com.au/agreement/${id}`,
          },
        },
        { status: 201 }
      );
    }
    if (
      request.method === "POST" &&
      url.pathname === "/v1/paymentAgreement/search"
    ) {
      const id = read.str("PaymentAgreementSearch.paymentAgreementId");
      const agreement = agreements.get(id);
      return Response.json({
        records: agreement
          ? [
              {
                PaymentAgreementStatus: {
                  paymentAgreementId: id,
                  status: agreement.status,
                },
              },
            ]
          : [],
      });
    }
    if (request.method === "POST" && url.pathname === "/v1/paymentInitiation") {
      const transaction = read.str("PaymentInitiation.clientTransactionId");
      const existing = byTransaction.get(transaction);
      if (existing) return Response.json(answer(existing), { status: 201 });
      const agreement = agreements.get(
        read.str("PaymentInitiation.paymentAgreementId")
      );
      if (agreement?.status !== "ACTIVE") {
        return Response.json(
          { details: { failureCode: "ERR0.04" } },
          { status: 400 }
        );
      }
      const centsWanted = Math.round(
        read.num("PaymentInitiation.paymentAmount") * 100
      );
      if (centsWanted > agreement.maxCents) {
        return Response.json(
          { details: { failureCode: "AZP5.18" } },
          { status: 400 }
        );
      }
      counter += 1;
      charges += 1;
      const initiation: Initiation = {
        paymentInitiationId: `pi${String(counter)}`,
        status: "CREATED",
        cents: centsWanted,
        refunds: [],
      };
      byTransaction.set(transaction, initiation);
      byId.set(initiation.paymentInitiationId, initiation);
      if (dropNext) {
        dropNext = false;
        throw new TypeError("fetch failed");
      }
      return Response.json(answer(initiation), { status: 201 });
    }
    if (request.method === "GET" && url.pathname === "/v1/paymentInitiation") {
      const initiation = byId.get(url.searchParams.get("id") ?? "");
      if (!initiation) return Response.json({}, { status: 404 });
      // The NPP finishes a return within seconds.
      for (const each of initiation.refunds)
        if (each.status === "IN_PROGRESS") each.status = "COMPLETE";
      if (initiation.status === "RETURN_IN_PROGRESS")
        initiation.status = "RETURN_COMPLETE";
      return Response.json(answer(initiation));
    }
    if (
      request.method === "POST" &&
      url.pathname === "/v1/paymentInitiation/refund"
    ) {
      const initiation = byId.get(url.searchParams.get("id") ?? "");
      if (!initiation) return Response.json({}, { status: 404 });
      const wanted =
        url.searchParams.get("refundAmount") ??
        (initiation.cents / 100).toFixed(2);
      const done = initiation.refunds
        .filter((each) => each.status !== "FAILED")
        .reduce((sum, each) => sum + Math.round(Number(each.amount) * 100), 0);
      if (
        !["SETTLED", "RETURN_COMPLETE", "RETURN_FAILED"].includes(
          initiation.status
        ) ||
        done + Math.round(Number(wanted) * 100) > initiation.cents
      ) {
        return Response.json(
          { details: { failureCode: "ERR0.03" } },
          { status: 400 }
        );
      }
      refunds += 1;
      initiation.refunds.push({ status: "IN_PROGRESS", amount: wanted });
      initiation.status = "RETURN_IN_PROGRESS";
      return Response.json(answer(initiation));
    }
    return Response.json({}, { status: 404 });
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
    /** The person approves the agreement in their own banking app. */
    approve(sessionUrl: string) {
      const id = new URL(sessionUrl).pathname.split("/").at(-1) ?? "";
      const agreement = agreements.get(id);
      if (!agreement) throw new Error("No such agreement.");
      typed.push("sample.payer@payid.example", "062000 12345678");
      agreement.status = "ACTIVE";
    },
    /** The NPP settles every collection still on its way. */
    settleAll() {
      for (const initiation of byId.values()) {
        if (
          initiation.status === "CREATED" ||
          initiation.status === "PENDING"
        ) {
          initiation.status = "SETTLED";
        }
      }
    },
  };
}
