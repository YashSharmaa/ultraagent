/**
 * Uber Guest Rides (Uber for Business), read from Uber's public reference on 2026-11-14: an
 * organisation requests an Uber for someone, and Uber texts the rider the driver's details. It is
 * the one Uber route open to a business that is not Uber's ride-request partner, and it needs an
 * Uber for Business organisation, the `guests.trips` scope granted to our app, and the
 * organisation's id on every call. The organisation pays Uber; no charge to the person is wired
 * yet (PY), so this route stays off until one is (cold audit 188).
 *
 * - token: POST https://auth.uber.com/oauth/v2/token, client credentials, scope `guests.trips`;
 * - options: POST /v1/guests/trips/estimates (an upfront `fare` with a `fare_id`, or an `estimate`
 *   range with its `surge_multiplier`, the pick-up wait, the product's cancel fee and grace);
 * - request: POST /v1/guests/trips with the `fare_id`, so the price holds; a 409 `surge` or
 *   `fare_expired` is a new price, put to a new yes;
 * - status: GET /v1/guests/trips/{id}; open trips: GET /v1/guests/trips; cancel: DELETE.
 *
 * Uber documents no idempotency key for a trip, so a request whose answer was lost is never sent
 * again: it is read back from the open trips first (decision RDE5).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  LinkTarget,
  ProviderOrder,
  Quote,
} from "@core/ports/booking/on-demand";
import { minorOf, rideOrderState, rideQuote } from "@core/ports/booking/rides";
import type {
  RideOption,
  RidePort,
  RideStage,
  RideStatus,
} from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";

const api = "https://api.uber.com";
const auth = "https://auth.uber.com/oauth/v2/token";

const tokenSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
});

const productSchema = z.object({
  display_name: z.string(),
  product_id: z.string(),
  capacity: z.number().optional(),
  cancellation: z
    .object({
      min_cancellation_fee: z.number().optional(),
      cancellation_grace_period_threshold_sec: z.number().optional(),
    })
    .optional(),
});

const estimatesSchema = z.object({
  fares_unavailable: z.boolean().optional(),
  product_estimates: z.array(
    z.object({
      product: productSchema,
      estimate_info: z.object({
        fare_id: z.string().nullish(),
        pickup_estimate: z.number().nullish(),
        no_cars_available: z.boolean().optional(),
        pricing_explanation: z.string().nullish(),
        trip: z.object({ duration_estimate: z.number().nullish() }).nullish(),
        fare: z
          .object({
            fare_id: z.string(),
            value: z.number(),
            currency_code: z.string(),
            expires_at: z.number().optional(),
            fare_breakdown: z
              .array(
                z.object({
                  type: z.string().optional(),
                  value: z.number(),
                  name: z.string().optional(),
                })
              )
              .optional(),
          })
          .nullish(),
        estimate: z
          .object({
            currency_code: z.string(),
            low_estimate: z.number(),
            high_estimate: z.number(),
            surge_multiplier: z.number().optional(),
          })
          .nullish(),
      }),
    })
  ),
});

const createdSchema = z.object({ request_id: z.string(), status: z.string() });

const tripSchema = z.object({
  request_id: z.string(),
  status: z.string(),
  driver: z
    .object({ name: z.string().optional(), rating: z.number().optional() })
    .nullish(),
  vehicle: z
    .object({
      make: z.string().optional(),
      model: z.string().optional(),
      vehicle_color_name: z.string().optional(),
      license_plate: z.string().optional(),
    })
    .nullish(),
  pickup: z.object({ eta: z.number().nullish() }).nullish(),
  destination: z.object({ eta: z.number().nullish() }).nullish(),
  client_fare: z.number().nullish(),
  currency_code: z.string().nullish(),
});

const tripsSchema = z.object({ trips: z.array(tripSchema) });

const errorSchema = z.object({ code: z.string() });

type Trip = z.infer<typeof tripSchema>;

function stageOf(trip: Trip): RideStage {
  switch (trip.status) {
    case "processing":
    case "scheduled":
      return "requested";
    case "accepted":
      return trip.pickup?.eta === undefined || trip.pickup.eta === null
        ? "driver_assigned"
        : "driver_en_route";
    case "arriving":
      return "driver_arrived";
    case "in_progress":
      return "started";
    case "completed":
      return "completed";
    case "driver_canceled":
    case "rider_canceled":
      return "cancelled";
    case "no_drivers_available":
      return "no_driver";
    default:
      return "requested";
  }
}

/** The ride opened in the person's own Uber app: Uber's documented universal link. */
function link(target: LinkTarget) {
  if (target.kind !== "ride") return null;
  const { query } = target;
  return buildDeepLink(
    {
      origin: "https://m.uber.com",
      path: "/ul/",
      query: {
        action: "setPickup",
        pickup: query.from ? "" : "my_location",
        "pickup[latitude]": "{plat}",
        "pickup[longitude]": "{plng}",
        "pickup[formatted_address]": "{paddr}",
        "dropoff[latitude]": "{dlat}",
        "dropoff[longitude]": "{dlng}",
        "dropoff[formatted_address]": "{daddr}",
        product_id: "{product}",
      },
    },
    {
      plat: query.from?.point?.latitude,
      plng: query.from?.point?.longitude,
      paddr: query.from?.address,
      dlat: query.to.point?.latitude,
      dlng: query.to.point?.longitude,
      daddr: query.to.address,
      product: target.product,
    }
  );
}

function points(query: RideQuery) {
  const to = query.to.point;
  const from = query.from?.point;
  if (!to || !from) {
    throw new PortError(
      "rides.points_needed",
      "Uber Guest Rides needs both ends as points",
      { retryable: false }
    );
  }
  return { from, to };
}

interface Held {
  readonly query: RideQuery;
  readonly option: RideOption;
  readonly fareId?: string | undefined;
}

export function createUberGuestRidesPort(deps: AdapterDeps): RidePort {
  const clientId = deps.env.UBER_GUEST_CLIENT_ID ?? "";
  const clientSecret = deps.env.UBER_GUEST_CLIENT_SECRET ?? "";
  const organization = deps.env.UBER_GUEST_ORG_UUID ?? "";
  const sandboxRun = deps.env.UBER_GUEST_SANDBOX_RUN;
  /** This instance's token and the quotes it priced, keyed by quote id. */
  let token: { value: string; until: number } | null = null;
  const held = new Map<string, Held>();
  let counter = 0;

  async function bearer(ctl: Ctl) {
    if (token && token.until > deps.now() + 60_000) return token.value;
    const response = await deps.fetch(auth, {
      method: "POST",
      signal: ctl.signal,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
        scope: "guests.trips",
      }).toString(),
    });
    const parsed = tokenSchema.safeParse(
      await response.json().catch(() => null)
    );
    if (!response.ok || !parsed.success) {
      throw new PortError(
        "rides.auth",
        `token status ${String(response.status)}`,
        { retryable: false }
      );
    }
    token = {
      value: parsed.data.access_token,
      until: deps.now() + parsed.data.expires_in * 1000,
    };
    return token.value;
  }

  async function call<TSchema extends z.ZodType>(
    schema: TSchema | null,
    request: {
      readonly method: "GET" | "POST" | "DELETE";
      readonly path: string;
      readonly body?: unknown;
    },
    ctl: Ctl
  ): Promise<z.infer<TSchema> | null> {
    const headers = new Headers({
      authorization: `Bearer ${await bearer(ctl)}`,
      "x-uber-organizationuuid": organization,
      "content-type": "application/json",
      "accept-language": "en",
    });
    if (sandboxRun) headers.set("x-uber-sandbox-runuuid", sandboxRun);
    const init: RequestInit = {
      method: request.method,
      headers,
      signal: ctl.signal,
    };
    if (request.body !== undefined) init.body = JSON.stringify(request.body);
    const response = await deps.fetch(`${api}${request.path}`, init);
    if (response.status === 204 || schema === null) {
      if (response.ok) return null;
    }
    const json: unknown = await response.json().catch(() => null);
    if (response.ok && schema) {
      const parsed = schema.safeParse(json);
      if (parsed.success) return parsed.data;
      throw new PortError("rides.shape", "an answer that does not parse", {
        retryable: false,
      });
    }
    const code = errorSchema.safeParse(json).data?.code;
    if (code === "surge" || code === "fare_expired")
      throw new OrderRefusedError("price_changed", code);
    if (code === "current_trip_exists")
      throw new OrderRefusedError("duplicate", code);
    if (code === "not_found") throw new OrderRefusedError("not_found", code);
    if (code === "trip_not_cancellable")
      throw new OrderRefusedError("too_late", code);
    throw new PortError(
      "rides.transport",
      `status ${String(response.status)}`,
      {
        retryable: response.status >= 500,
      }
    );
  }

  async function options(
    query: RideQuery,
    ctl: Ctl
  ): Promise<readonly RideOption[]> {
    const ends = points(query);
    const found = await call(
      estimatesSchema,
      {
        method: "POST",
        path: "/v1/guests/trips/estimates",
        body: {
          pickup: {
            latitude: ends.from.latitude,
            longitude: ends.from.longitude,
          },
          dropoff: { latitude: ends.to.latitude, longitude: ends.to.longitude },
        },
      },
      ctl
    );
    if (!found) return [];
    return found.product_estimates.flatMap((entry): RideOption[] => {
      const info = entry.estimate_info;
      const product = {
        productId: entry.product.product_id,
        name: entry.product.display_name,
        capacity: entry.product.capacity,
      };
      let fare: RideOption["fare"];
      let surge: RideOption["surge"];
      let currency: string;
      if (info.fare) {
        currency = info.fare.currency_code;
        fare = {
          kind: "upfront",
          total: minorOf(info.fare.value, currency),
          fareId: info.fare.fare_id,
          expiresAt: info.fare.expires_at
            ? new Date(info.fare.expires_at * 1000).toISOString()
            : undefined,
        };
        const surgeLine = info.fare.fare_breakdown?.find((line) =>
          /surge|busy/iu.test(`${line.type ?? ""} ${line.name ?? ""}`)
        );
        if (surgeLine || info.pricing_explanation) {
          surge = {
            amount: surgeLine ? minorOf(surgeLine.value, currency) : undefined,
            multiplier:
              surgeLine && info.fare.value > surgeLine.value
                ? Math.round(
                    (info.fare.value / (info.fare.value - surgeLine.value)) *
                      100
                  ) / 100
                : undefined,
            note: info.pricing_explanation ?? undefined,
          };
        }
      } else if (info.estimate) {
        currency = info.estimate.currency_code;
        fare = {
          kind: "range",
          low: minorOf(info.estimate.low_estimate, currency),
          high: minorOf(info.estimate.high_estimate, currency),
        };
        if (
          info.estimate.surge_multiplier &&
          info.estimate.surge_multiplier > 1
        ) {
          surge = { multiplier: info.estimate.surge_multiplier };
        }
      } else {
        return [];
      }
      const fee = entry.product.cancellation?.min_cancellation_fee;
      return [
        {
          provider: "uber-guest-rides",
          supplier: "Uber",
          product,
          fare,
          surge,
          pickupEtaMinutes: info.pickup_estimate ?? undefined,
          tripMinutes: info.trip?.duration_estimate
            ? Math.round(info.trip.duration_estimate / 60)
            : undefined,
          cancelSteps:
            fee && fee > 0
              ? [
                  {
                    from: "driver_assigned",
                    fee: { amount: minorOf(fee, currency) },
                  },
                ]
              : [],
          freeCancelSeconds:
            entry.product.cancellation?.cancellation_grace_period_threshold_sec,
          noCars: info.no_cars_available ?? false,
          link:
            link({ kind: "ride", query, product: product.productId }) ??
            undefined,
        },
      ];
    });
  }

  function statusOf(trip: Trip): RideStatus {
    const stage = stageOf(trip);
    const car = [
      trip.vehicle?.vehicle_color_name,
      trip.vehicle?.make,
      trip.vehicle?.model,
    ]
      .filter(Boolean)
      .join(" ");
    const currency = trip.currency_code ?? "USD";
    const finalFare =
      stage === "completed" &&
      trip.client_fare !== undefined &&
      trip.client_fare !== null
        ? minorOf(trip.client_fare, currency)
        : undefined;
    const eta = stage === "started" ? trip.destination?.eta : trip.pickup?.eta;
    const order: ProviderOrder = {
      orderId: trip.request_id,
      reference: trip.request_id,
      state: rideOrderState[stage],
      total: finalFare ?? { amountMinor: 0, currency },
      etaMinutes: eta ?? undefined,
      cancel: {
        possible:
          stage !== "completed" &&
          stage !== "cancelled" &&
          stage !== "no_driver",
      },
    };
    return {
      order,
      stage,
      driver: trip.driver
        ? {
            name: trip.driver.name,
            vehicle: car || undefined,
            plate: trip.vehicle?.license_plate,
            rating: trip.driver.rating,
          }
        : undefined,
      etaMinutes: eta ?? undefined,
      finalFare,
      cancelledBy:
        trip.status === "driver_canceled"
          ? "driver"
          : trip.status === "rider_canceled"
            ? "rider"
            : undefined,
    };
  }

  async function status(orderId: string, ctl: Ctl) {
    try {
      const trip = await call(
        tripSchema,
        {
          method: "GET",
          path: `/v1/guests/trips/${encodeURIComponent(orderId)}`,
        },
        ctl
      );
      return trip ? statusOf(trip) : null;
    } catch (error) {
      if (error instanceof OrderRefusedError && error.refusal === "not_found")
        return null;
      throw error;
    }
  }

  const port: RidePort = {
    provider: "uber-guest-rides",
    supplier: "Uber",
    vertical: "ride",
    route: "partner",
    can: {
      search: true,
      menu: true,
      quote: true,
      place: true,
      track: true,
      cancel: true,
      cancelQuote: false,
      issue: false,
      scheduled: false,
      tip: false,
      idempotentPlace: false,
    },
    options,
    async search(query, ctl) {
      if (!("to" in query) || "text" in query || "items" in query) return [];
      const found = await options(query, ctl);
      return found.map((option) => ({
        storeId: option.product.productId,
        name: option.product.name,
        open: !option.noCars,
        etaMinutes: option.pickupEtaMinutes,
        link: option.link,
      }));
    },
    menu: () => Promise.resolve([]),
    async quote(cart, ctl): Promise<Quote> {
      const query: RideQuery = { to: cart.to, from: cart.from };
      const productId = cart.lines[0]?.itemId ?? cart.storeId;
      const option = (await options(query, ctl)).find(
        (one) => one.product.productId === productId
      );
      if (!option || option.noCars)
        throw new OrderRefusedError(
          "store_closed",
          "no cars for that ride type now"
        );
      counter += 1;
      const quoteId = `uber-q-${String(counter)}`;
      held.set(quoteId, {
        query,
        option,
        fareId: option.fare.kind === "upfront" ? option.fare.fareId : undefined,
      });
      return rideQuote({ option, quoteId });
    },
    place: () =>
      Promise.reject(
        new OrderRefusedError(
          "not_allowed",
          "Uber Guest Rides needs the rider's name and number"
        )
      ),
    async request(request, ctl) {
      const { quote, approved, rider } = request;
      if (
        approved.currency !== quote.total.currency ||
        approved.amountMinor !== quote.total.amountMinor
      ) {
        throw new OrderRefusedError(
          "price_changed",
          "the yes does not match the quote"
        );
      }
      const kept = held.get(quote.quoteId);
      if (!kept) throw new OrderRefusedError("quote_expired", "price it again");
      if (!rider)
        throw new OrderRefusedError(
          "not_allowed",
          "Uber Guest Rides needs the rider's name and number"
        );
      const ends = points(kept.query);
      const made = await call(
        createdSchema,
        {
          method: "POST",
          path: "/v1/guests/trips",
          body: {
            product_id: kept.option.product.productId,
            fare_id: kept.fareId,
            guest: {
              first_name: rider.firstName,
              last_name: rider.lastName ?? "-",
              phone_number: rider.phone,
            },
            pickup: {
              latitude: ends.from.latitude,
              longitude: ends.from.longitude,
              address: kept.query.from?.address,
            },
            dropoff: {
              latitude: ends.to.latitude,
              longitude: ends.to.longitude,
              address: kept.query.to.address,
            },
            call_enabled: true,
          },
        },
        ctl
      );
      if (!made)
        throw new PortError("rides.shape", "no trip in the answer", {
          retryable: false,
        });
      held.delete(quote.quoteId);
      return {
        orderId: made.request_id,
        reference: made.request_id,
        state: "placed",
        total: quote.total,
        cancel: { possible: true },
      };
    },
    async track(orderId, ctl) {
      return (await status(orderId, ctl))?.order ?? null;
    },
    status,
    listsRecent: true,
    async recent(ctl) {
      const found = await call(
        tripsSchema,
        { method: "GET", path: "/v1/guests/trips" },
        ctl
      );
      return (found?.trips ?? []).map(statusOf);
    },
    cancelQuote: () => Promise.resolve({ possible: true }),
    async cancel(orderId, _key, ctl) {
      await call(
        null,
        {
          method: "DELETE",
          path: `/v1/guests/trips/${encodeURIComponent(orderId)}`,
        },
        ctl
      );
      const after = await status(orderId, ctl);
      if (!after) throw new OrderRefusedError("not_found", "no such trip");
      return after.order;
    },
    reportIssue: (report) =>
      Promise.resolve({
        status: "handed_back",
        link: link({ kind: "order", orderId: report.orderId }) ?? undefined,
      }),
    link,
  };
  return port;
}
