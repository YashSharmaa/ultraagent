/**
 * Amadeus's flight APIs in their own wire format, in memory (round 2, BT), as the Self-Service
 * reference documented them before that portal closed on 2026-07-17: the OAuth2 client-credentials
 * token, Flight Offers Search, Flight Offers Price with detailed fare rules, Flight Create Orders,
 * and Flight Order Management (GET and DELETE). An order is a reservation with no ticket, held until
 * the offer's last ticketing date. A priced offer sent back at another price gets Amadeus's 37200
 * "PRICE DISCREPANCY". Made-up carrier and people. Nothing here reaches Amadeus.
 */
import { z } from "zod";

const offersBody = z.looseObject({
  data: z.looseObject({
    flightOffers: z.array(
      z.looseObject({
        id: z.string().optional(),
        price: z.looseObject({ grandTotal: z.string() }).optional(),
      })
    ),
  }),
});

const refuse = (status: number, code: number, title: string) =>
  Response.json({ errors: [{ status, code, title }] }, { status });

export interface FakeAmadeusOptions {
  readonly now: () => number;
  /** YYYY-MM-DD; the offers' last ticketing date. */
  readonly lastTicketingDate: string;
}

export function createFakeAmadeus(options: FakeAmadeusOptions) {
  const orders = new Map<
    string,
    { reference: string; offer: ReturnType<typeof offer> }
  >();
  const seen: { method: string; path: string; auth: string | null }[] = [];
  let counter = 0;
  let grandTotal = "310.40";

  const offer = (id: string) => ({
    type: "flight-offer",
    id,
    source: "GDS",
    lastTicketingDate: options.lastTicketingDate,
    numberOfBookableSeats: 4,
    itineraries: [
      {
        duration: "PT7H15M",
        segments: [
          {
            departure: { iataCode: "BOM", at: "2026-12-10T02:10:00" },
            arrival: { iataCode: "DXB", at: "2026-12-10T03:55:00" },
            carrierCode: "XY",
            number: "201",
          },
        ],
      },
    ],
    price: { currency: "USD", total: grandTotal, base: "250.00", grandTotal },
    travelerPricings: [
      {
        travelerId: "1",
        fareOption: "STANDARD",
        travelerType: "ADULT",
        fareDetailsBySegment: [
          {
            segmentId: "1",
            amenities: [
              {
                description: "CHANGEABLE TICKET",
                isChargeable: true,
                amenityType: "BRANDED_FARES",
              },
            ],
          },
        ],
      },
    ],
  });

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = await request.text();
    seen.push({
      method: request.method,
      path: url.pathname + url.search,
      auth: request.headers.get("authorization"),
    });
    const path = url.pathname;
    if (request.method === "POST" && path === "/v1/security/oauth2/token") {
      const form = new URLSearchParams(text);
      if (
        form.get("grant_type") !== "client_credentials" ||
        !form.get("client_secret")
      ) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }
      return Response.json({
        type: "amadeusOAuth2Token",
        access_token: "fake-token",
        expires_in: 1799,
      });
    }
    if (request.headers.get("authorization") !== "Bearer fake-token") {
      return refuse(401, 38190, "Invalid access token");
    }
    if (request.method === "GET" && path === "/v2/shopping/flight-offers") {
      return Response.json({
        meta: { count: 1 },
        data: [offer("1")],
        dictionaries: { carriers: { XY: "TEST AIR" } },
      });
    }
    if (
      request.method === "POST" &&
      path === "/v1/shopping/flight-offers/pricing"
    ) {
      const sent = offersBody.parse(JSON.parse(text));
      return Response.json({
        data: {
          type: "flight-offers-pricing",
          flightOffers: [offer(sent.data.flightOffers[0]?.id ?? "1")],
        },
        included: {
          "detailed-fare-rules": {
            "1": {
              fareBasis: "YLOWUS",
              name: "PENALTIES",
              fareNotes: {
                descriptions: [
                  {
                    descriptionType: "PENALTIES",
                    text: "CHANGES ANY TIME CHARGE USD 50.00 FOR REISSUE. CANCELLATIONS ANY TIME TICKET IS NON-REFUNDABLE.",
                  },
                ],
              },
            },
          },
        },
      });
    }
    if (request.method === "POST" && path === "/v1/booking/flight-orders") {
      const sent = offersBody.parse(JSON.parse(text));
      if (sent.data.flightOffers[0]?.price?.grandTotal !== grandTotal) {
        return refuse(400, 37200, "PRICE DISCREPANCY");
      }
      const id = `eJzTd9f3NjIJdzUGAAp%2fAiY${String(++counter)}`;
      const reference = `QXR${String(counter).padStart(3, "0")}`;
      const priced = offer("1");
      orders.set(id, { reference, offer: priced });
      return Response.json(
        {
          data: {
            type: "flight-order",
            id,
            associatedRecords: [
              {
                reference,
                creationDate: new Date(options.now()).toISOString(),
                originSystemCode: "GDS",
                flightOfferId: "1",
              },
            ],
            flightOffers: [priced],
          },
        },
        { status: 201 }
      );
    }
    const match = /^\/v1\/booking\/flight-orders\/(.+)$/u.exec(path);
    if (match) {
      const id = decodeURIComponent(match[1] ?? "");
      const order = orders.get(id);
      if (!order) return refuse(404, 1797, "NOT FOUND");
      if (request.method === "DELETE") {
        orders.delete(id);
        return new Response(null, { status: 204 });
      }
      return Response.json({
        data: {
          type: "flight-order",
          id,
          associatedRecords: [
            { reference: order.reference, originSystemCode: "GDS" },
          ],
          flightOffers: [order.offer],
        },
      });
    }
    return refuse(404, 38196, "Resource not found");
  }

  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init)),
    seen,
    orders,
    /** The airline reprices: the next pricing answers at this total. */
    reprice: (total: string) => {
      grandTotal = total;
    },
  };
}
