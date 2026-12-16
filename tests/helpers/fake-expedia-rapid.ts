/**
 * Expedia Group's Rapid API in its own wire format, in memory (round 2, BT), as its reference
 * describes it (read 2026-11-14): properties in a polygon, availability with bed-group price-check
 * links, price check with a book link, book (201 with a retrieve link), itinerary retrieve with room
 * cancel and shop-for-change links, a hard change (availability for new dates, a pricing link with
 * amount_owed or refund and a commit link), and room cancel. Every request must carry the signed
 * `EAN` authorization; the `test` header is recorded. Made-up hotel and people. Nothing here
 * reaches Expedia.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

const commitBody = z
  .looseObject({ payments: z.array(z.json()).optional() })
  .optional();

const penalties = (checkin: string) => [
  {
    currency: "USD",
    start: new Date(
      Date.parse(`${checkin}T00:00:00Z`) - 86_400_000
    ).toISOString(),
    end: `${checkin}T23:59:00.000Z`,
    nights: "1",
  },
];

export interface FakeRapidOptions {
  readonly now: () => number;
  readonly apiKey: string;
  readonly sharedSecret: string;
}

interface Itinerary {
  id: string;
  roomId: string;
  checkin: string;
  checkout: string;
  status: "booked" | "canceled";
  totalCents: number;
  confirmation: string;
}

const base = "https://test.ean.com";
const money = (cents: number) => (cents / 100).toFixed(2);

function nights(checkin: string, checkout: string) {
  return Math.max(
    1,
    Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86_400_000)
  );
}

export function createFakeExpediaRapid(options: FakeRapidOptions) {
  const itineraries = new Map<string, Itinerary>();
  const seen: {
    method: string;
    path: string;
    test: string | null;
    text: string;
  }[] = [];
  let counter = 0;
  /** Nightly rate, in cents. */
  let nightly = 120_00;
  const resortFee = 25_00;

  const pricing = (cents: number) => ({
    totals: {
      inclusive: {
        request_currency: { value: money(cents), currency: "USD" },
        billable_currency: { value: money(cents), currency: "USD" },
      },
      property_fees: {
        request_currency: { value: money(resortFee), currency: "USD" },
      },
    },
  });

  const availability = (
    checkin: string,
    checkout: string,
    priceCheckHref: string
  ) => [
    {
      property_id: "1001",
      status: "available",
      rooms: [
        {
          id: "2001",
          room_name: "Deluxe King",
          rates: [
            {
              id: "3001",
              status: "available",
              refundable: true,
              cancel_penalties: penalties(checkin),
              bed_groups: {
                "4001": {
                  id: "4001",
                  links: {
                    price_check: { method: "GET", href: priceCheckHref },
                  },
                },
              },
              occupancy_pricing: {
                "2": pricing(nightly * nights(checkin, checkout)),
              },
            },
          ],
        },
      ],
    },
  ];

  const signed = (header: string | null) => {
    const match =
      /^EAN APIKey=([^,]+),Signature=([0-9a-f]+),timestamp=(\d+)$/u.exec(
        header ?? ""
      );
    if (!match) return false;
    const [, key, signature, timestamp] = match;
    const expected = createHash("sha512")
      .update(`${options.apiKey}${options.sharedSecret}${timestamp ?? ""}`)
      .digest("hex");
    return (
      key === options.apiKey &&
      signature === expected &&
      Math.abs(Number(timestamp) * 1000 - options.now()) <= 300_000
    );
  };

  const itineraryJson = (it: Itinerary) => ({
    itinerary_id: it.id,
    property_id: "1001",
    rooms: [
      {
        id: it.roomId,
        confirmation_id: {
          expedia: it.confirmation,
          property: `P${it.confirmation}`,
        },
        checkin: it.checkin,
        checkout: it.checkout,
        status: it.status,
        rate: {
          id: "3001",
          refundable: true,
          cancel_refund: {
            amount: money(
              Date.parse(it.checkin) - options.now() > 86_400_000
                ? it.totalCents
                : it.totalCents - nightly
            ),
            currency: "USD",
          },
          cancel_penalties: penalties(it.checkin),
          pricing: pricing(it.totalCents),
        },
        links:
          it.status === "booked"
            ? {
                cancel: {
                  method: "DELETE",
                  href: `/v3/itineraries/${it.id}/rooms/${it.roomId}?token=CXL${it.id}`,
                },
                shop_for_change: {
                  method: "GET",
                  href: `/v3/properties/1001/availability?token=CHG${it.id}`,
                },
              }
            : {},
      },
    ],
  });

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = await request.text();
    seen.push({
      method: request.method,
      path: url.pathname + url.search,
      test: request.headers.get("test"),
      text,
    });
    if (url.origin !== base)
      return Response.json({ type: "unknown.host" }, { status: 404 });
    if (!signed(request.headers.get("authorization"))) {
      return Response.json(
        { type: "request_unauthenticated" },
        { status: 401 }
      );
    }
    const path = url.pathname;
    const token = url.searchParams.get("token") ?? "";
    if (request.method === "POST" && path === "/v3/properties/geography") {
      return Response.json({ "1001": { property_id: "1001" } });
    }
    if (request.method === "GET" && path === "/v3/properties/content") {
      return Response.json({
        "1001": { property_id: "1001", name: "Harbour Test Hotel" },
      });
    }
    if (request.method === "GET" && path === "/v3/properties/availability") {
      const checkin = url.searchParams.get("checkin") ?? "";
      const checkout = url.searchParams.get("checkout") ?? "";
      return Response.json(
        availability(
          checkin,
          checkout,
          `/v3/properties/1001/rooms/2001/rates/3001?token=PC_${checkin}_${checkout}`
        )
      );
    }
    if (
      request.method === "GET" &&
      path === "/v3/properties/1001/rooms/2001/rates/3001"
    ) {
      const [, checkin = "", checkout = ""] = token.split("_");
      return Response.json({
        status: "available",
        occupancy_pricing: {
          "2": pricing(nightly * nights(checkin, checkout)),
        },
        links: {
          book: {
            method: "POST",
            href: `/v3/itineraries?token=BK_${checkin}_${checkout}_${String(nightly)}`,
          },
        },
      });
    }
    if (request.method === "POST" && path === "/v3/itineraries") {
      const [, checkin = "", checkout = "", rate = ""] = token.split("_");
      if (Number(rate) !== nightly)
        return Response.json({ type: "price.mismatch" }, { status: 409 });
      const id = `8${String(++counter).padStart(12, "0")}`;
      itineraries.set(id, {
        id,
        roomId: "9001",
        checkin,
        checkout,
        status: "booked",
        totalCents: nightly * nights(checkin, checkout),
        confirmation: `EXP${String(counter).padStart(6, "0")}`,
      });
      return Response.json(
        {
          itinerary_id: id,
          links: {
            retrieve: {
              method: "GET",
              href: `/v3/itineraries/${id}?token=RT${id}`,
            },
          },
        },
        { status: 201 }
      );
    }
    let match = /^\/v3\/itineraries\/(\d+)$/u.exec(path);
    if (match && request.method === "GET") {
      const it = itineraries.get(match[1] ?? "");
      if (!it || token !== `RT${it.id}`)
        return Response.json({ type: "resource_not_found" }, { status: 404 });
      return Response.json(itineraryJson(it));
    }
    if (
      request.method === "GET" &&
      path === "/v3/properties/1001/availability" &&
      token.startsWith("CHG")
    ) {
      const id = token.slice(3);
      const checkin = url.searchParams.get("checkin") ?? "";
      const checkout = url.searchParams.get("checkout") ?? "";
      return Response.json(
        availability(
          checkin,
          checkout,
          `/v3/itineraries/${id}/rooms/9001/pricing?token=CP_${checkin}_${checkout}`
        )
      );
    }
    match = /^\/v3\/itineraries\/(\d+)\/rooms\/9001\/pricing$/u.exec(path);
    if (match) {
      const it = itineraries.get(match[1] ?? "");
      if (!it)
        return Response.json({ type: "resource_not_found" }, { status: 404 });
      const [, checkin = "", checkout = ""] = token.split("_");
      const newTotal = nightly * nights(checkin, checkout);
      const delta = newTotal - it.totalCents;
      if (request.method === "GET") {
        const amount = {
          request_currency: { value: money(Math.abs(delta)), currency: "USD" },
        };
        // JSON leaves out an undefined field, as Rapid leaves out the side that does not apply.
        return Response.json({
          status: "available",
          amount_owed: delta > 0 ? amount : undefined,
          refund: delta < 0 ? amount : undefined,
          links: {
            commit: {
              method: "PUT",
              href: `/v3/itineraries/${it.id}/rooms/9001/pricing?token=${token}`,
            },
          },
        });
      }
      if (request.method === "PUT") {
        const payments = commitBody.parse(
          text ? JSON.parse(text) : undefined
        )?.payments;
        if (delta > 0 && (payments?.length ?? 0) === 0)
          return Response.json({ type: "payments.required" }, { status: 400 });
        it.checkin = checkin;
        it.checkout = checkout;
        it.totalCents = newTotal;
        it.confirmation = `EXP${String(++counter).padStart(6, "0")}`;
        return new Response(null, { status: 204 });
      }
    }
    match = /^\/v3\/itineraries\/(\d+)\/rooms\/9001$/u.exec(path);
    if (match && request.method === "DELETE") {
      const it = itineraries.get(match[1] ?? "");
      if (!it || token !== `CXL${it.id}`)
        return Response.json({ type: "resource_not_found" }, { status: 404 });
      it.status = "canceled";
      return new Response(null, { status: 204 });
    }
    return Response.json({ type: "resource_not_found" }, { status: 404 });
  }

  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init)),
    seen,
    itineraries,
    /** The hotel's nightly rate moves, in cents. */
    reprice: (cents: number) => {
      nightly = cents;
    },
  };
}
