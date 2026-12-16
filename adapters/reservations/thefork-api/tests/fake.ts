/**
 * A fake of TheFork's B2B partner interface, by its OpenAPI document: the token, time slots, a
 * reservation made, read, moved and cancelled. Its answers keep the document's own field names
 * and statuses, `DOUBLE_BOOKING` and 409 on a second cancel included.
 */
import type { JsonValue } from "@core/control-plane/types";
import { z } from "zod";

const bodySchema = z.looseObject({
  mealDate: z.string().optional(),
  partySize: z.number().optional(),
  customer: z
    .looseObject({
      email: z.string().optional(),
      locale: z.string().optional(),
      civility: z.string().optional(),
    })
    .optional(),
});

const json = (body: JsonValue, status = 200) => Response.json(body, { status });
export interface FakeForkReservation {
  reservationUuid: string;
  restaurantUuid: string;
  mealDate: string;
  partySize: number;
  status: "RECORDED" | "CANCELED";
  email: string;
}

export function fakeTheFork(options: {
  readonly open: readonly string[];
  readonly prepayment?: number;
  /** A card imprint: nothing taken now, this charged on a no-show or a late cancel. */
  readonly imprint?: number;
  readonly faults?: Set<string>;
}) {
  const guarantee =
    options.prepayment !== undefined
      ? { guaranteeType: "prepayment", amount: options.prepayment }
      : options.imprint !== undefined
        ? { guaranteeType: "imprint", amount: options.imprint }
        : undefined;
  const reservations: FakeForkReservation[] = [];
  const faults = options.faults ?? new Set<string>();
  let serial = 0;
  const taken = (restaurant: string, at: string) =>
    reservations.some(
      (one) =>
        one.restaurantUuid === restaurant &&
        one.mealDate.slice(0, 16) === at &&
        one.status === "RECORDED"
    );
  const view = (one: FakeForkReservation): JsonValue => {
    const shown: JsonValue = {
      reservationUuid: one.reservationUuid,
      restaurantUuid: one.restaurantUuid,
      mealDate: one.mealDate,
      partySize: one.partySize,
      status: one.status,
      customer: {
        customerUuid: "00000000-0000-4000-8000-000000000001",
        email: one.email,
        firstName: "x",
        lastName: "y",
        phone: "",
        locale: "en_GB",
        civility: "mx",
      },
    };
    if (guarantee !== undefined) {
      shown.creditCardGuaranteeDetails = {
        ...guarantee,
        currency: "EUR",
        minimumCancellationHours: 24,
      };
    }
    return shown;
  };

  async function handle(request: Request): Promise<Response> {
    const address = new URL(request.url);
    const method = request.method;
    const text = await request.text();
    if (address.host === "auth.thefork.io") {
      const form = new URLSearchParams(text);
      if (
        form.get("grant_type") !== "client_credentials" ||
        form.get("audience") !== "https://api.thefork.io"
      )
        return json({ error: "bad" }, 401);
      return json({
        access_token: "fork-bearer",
        scope: "tfm-restaurant:reservations",
        expires_in: 8600,
        token_type: "Bearer",
      });
    }
    if (request.headers.get("authorization") !== "Bearer fork-bearer")
      return json({ error: "Unauthorized" }, 401);
    const path = address.pathname.replace(/^\/manager/u, "");
    const body = bodySchema.parse(
      text === "" || method === "GET" ? {} : JSON.parse(text)
    );
    let match = /^\/v1\/restaurants\/([^/]+)\/timeslots$/u.exec(path);
    if (match && method === "GET") {
      const restaurant = match[1] ?? "";
      const day = address.searchParams.get("date") ?? "";
      return json(
        options.open.map((clock) => ({
          datetime: `${day}T${clock}:00+01:00`,
          hasNormalStock: !taken(restaurant, `${day}T${clock}`),
          hasPaymentGuaranteeRequirement: guarantee !== undefined,
          guaranteeRequirementList:
            guarantee === undefined
              ? []
              : [
                  {
                    ...guarantee,
                    minimumCancellationHours: 24,
                    minimumPartySize: 0,
                  },
                ],
        }))
      );
    }
    match = /^\/v1\/restaurants\/([^/]+)\/reservations$/u.exec(path);
    if (match && method === "POST") {
      const restaurant = match[1] ?? "";
      const at = String(body.mealDate).slice(0, 16);
      const { customer } = body;
      if (!customer?.email || !customer.locale || !customer.civility)
        return json({ error: "Bad Request" }, 400);
      if (
        reservations.some(
          (one) =>
            one.status === "RECORDED" &&
            one.email === customer.email &&
            one.mealDate.slice(0, 16) === at
        )
      ) {
        return json(
          {
            data: { code: "DOUBLE_BOOKING" },
            error: "Conflict",
            statusCode: 409,
          },
          409
        );
      }
      if (faults.delete("taken_after_lock") || taken(restaurant, at))
        return json(
          { error: "Bad Request", message: "Timeslot unavailable" },
          400
        );
      serial += 1;
      const made: FakeForkReservation = {
        reservationUuid: `3fa85f64-5717-4562-b3fc-${String(serial).padStart(12, "0")}`,
        restaurantUuid: restaurant,
        mealDate: String(body.mealDate),
        partySize: Number(body.partySize),
        status: "RECORDED",
        email: customer.email,
      };
      reservations.push(made);
      if (faults.delete("answer_lost")) throw new TypeError("fetch failed");
      return json(view(made));
    }
    match = /^\/v1\/reservations\/([^/]+)(\/cancel)?$/u.exec(path);
    if (match) {
      const one = reservations.find(
        (reservation) => reservation.reservationUuid === match[1]
      );
      if (!one) return json({ error: "Not Found" }, 404);
      if (match[2] && method === "PATCH") {
        if (one.status === "CANCELED") return json({ error: "Conflict" }, 409);
        one.status = "CANCELED";
        return json(view(one));
      }
      if (method === "GET") return json(view(one));
      if (method === "PATCH") {
        const at = String(body.mealDate).slice(0, 16);
        if (taken(one.restaurantUuid, at))
          return json({ error: "Conflict" }, 409);
        one.mealDate = String(body.mealDate);
        one.partySize = Number(body.partySize);
        return json(view(one));
      }
    }
    return json({ error: "Not Found" }, 404);
  }

  const fakeFetch: typeof fetch = (input, init) =>
    handle(new Request(input, init));
  return {
    reservations,
    fetch: fakeFetch,
  };
}
