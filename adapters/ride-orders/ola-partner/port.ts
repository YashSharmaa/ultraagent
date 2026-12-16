/**
 * Ola's partner API, built from Ola's public developer documentation read on 2026-11-14
 * (developers.olacabs.com): a partner key (`X-APP-TOKEN`) for us, and the person's own Ola
 * sign-in (a bearer token) for anything on their account. So a ride is requested on their own
 * Ola account, paid as they pay Ola, with no rider details sent by us.
 *
 * - options: GET /v1/products with both ends: each category's wait, cancel policy and peak
 *   flag, and its estimate (a range, or an upfront fare with a `fare_id` for a signed-in user);
 * - request: POST /v1.5/bookings/create with the `fare_id`, so the price holds;
 * - status: GET /v1/bookings/track_ride: driver, cab, start code, the trip's share link, the bill;
 * - cancel: before a driver is allotted, POST /v1/bookings/abort (free); after, the cancel
 *   reasons and policy, then POST /v1/bookings/cancel with a reason Ola listed.
 *
 * Ola documents no idempotency key for a booking, so a lost request is never resent (RDE5).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  CancelQuote,
  LinkTarget,
  OrderRefusal,
  ProviderOrder,
  Quote,
} from "@core/ports/booking/on-demand";
import { minorOf, rideOrderState, rideQuote } from "@core/ports/booking/rides";
import type {
  RideCtl,
  RideOption,
  RidePort,
  RideStage,
  RideStatus,
} from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";

const policySchema = z.object({
  cancellation_charge: z.number(),
  currency: z.string(),
  cancellation_charge_applies_after_time: z.number().optional(),
  time_unit: z.string().optional(),
});

const productsSchema = z.object({
  categories: z.array(
    z.object({
      id: z.string(),
      display_name: z.string(),
      currency: z.string(),
      eta: z.number(),
      cancellation_policy: policySchema.optional(),
      fare_breakup: z
        .array(z.object({ rates_higher_than_usual: z.boolean().optional() }))
        .optional(),
    })
  ),
  ride_estimate: z
    .array(
      z.object({
        category: z.string(),
        travel_time_in_minutes: z.number().optional(),
        amount_min: z.number(),
        amount_max: z.number(),
        upfront: z
          .object({
            fare: z.number(),
            fare_id: z.string(),
            is_upfront_applicable: z.boolean(),
          })
          .nullish(),
      })
    )
    .optional(),
});

const createdSchema = z.object({
  status: z.literal("SUCCESS"),
  booking_id: z.string(),
});

const trackSchema = z.object({
  booking_id: z.string(),
  booking_status: z.string(),
  driver_name: z.string().optional(),
  cab_details: z
    .object({
      cab_number: z.string().optional(),
      car_model: z.string().optional(),
      color: z.string().optional(),
    })
    .optional(),
  duration: z.object({ value: z.number() }).optional(),
  /** Ola sends the start code as a string, a number, or inside an object; it is a string here. */
  otp: z
    .union([
      z.string(),
      z.number().transform(String),
      z
        .object({
          start_otp: z
            .union([z.string(), z.number().transform(String)])
            .optional(),
        })
        .transform((one) => one.start_otp),
    ])
    .optional(),
  share_ride_url: z.string().optional(),
  trip_info: z.object({ amount: z.number() }).optional(),
});

const reasonsSchema = z.object({
  cancel_reasons: z.record(z.string(), z.array(z.string())),
  cancellation_policies: z.record(z.string(), policySchema).optional(),
});

const failureSchema = z.object({
  code: z.string().optional(),
  reason: z.string().optional(),
});

function refusalOf(code: string): OrderRefusal | undefined {
  switch (code) {
    case "INVALID_CITY":
    case "INVALID_DROP_LOCATION":
      return "out_of_range";
    case "SAME_PICKUP_DROP":
    case "BANNED USER":
      return "not_allowed";
    case "OUTSTANDING_DUE":
    case "PAYMENT_PENDING":
    case "OLA_CREDIT_DUE":
      return "payment_declined";
    case "INVALID_CAR_CATEGORY":
      return "item_unavailable";
    case "FARE_EXPIRED":
      return "price_changed";
    case "BOOKING_ALREADY_EXISTS":
      return "duplicate";
    case "INVALID_BOOKING_ID":
      return "not_found";
    case "RIDE_IN_PROGRESS":
    case "BOOKING_ALREADY_COMPLETED":
    case "BOOKING_ALREADY_CANCELLED":
    case "BOOKING_ALLOTED":
      return "too_late";
    default:
      return undefined;
  }
}

function stageOf(status: string): RideStage {
  switch (status) {
    case "SOFT_ALLOCATED":
      return "driver_assigned";
    case "CALL_DRIVER":
      return "driver_en_route";
    case "CLIENT_LOCATED":
      return "driver_arrived";
    case "IN_PROGRESS":
      return "started";
    case "COMPLETED":
      return "completed";
    case "BOOKING_CANCELLED":
      return "cancelled";
    case "ALLOTMENT_FAILED":
      return "no_driver";
    default:
      return "requested";
  }
}

function ends(query: RideQuery) {
  const to = query.to.point;
  const from = query.from?.point;
  if (!to || !from)
    throw new PortError(
      "rides.points_needed",
      "Ola needs both ends as points",
      { retryable: false }
    );
  return { from, to };
}

/** Ola's documented universal link: the app, or book.olacabs.com without it. */
function link(target: LinkTarget) {
  if (target.kind !== "ride") return null;
  const { query } = target;
  return buildDeepLink(
    {
      origin: "https://olawebcdn.com",
      path: "/assets/ola-universal-link.html",
      query: {
        lat: "{plat}",
        lng: "{plng}",
        drop_lat: "{dlat}",
        drop_lng: "{dlng}",
        drop_address: "{daddr}",
        category: "{category}",
        landing_page: "bk",
        bk_act: "rn",
      },
    },
    {
      plat: query.from?.point?.latitude,
      plng: query.from?.point?.longitude,
      dlat: query.to.point?.latitude,
      dlng: query.to.point?.longitude,
      daddr: query.to.address,
      category: target.product,
    }
  );
}

interface Held {
  readonly query: RideQuery;
  readonly category: string;
  readonly fareId?: string | undefined;
}

export function createOlaPartnerPort(deps: AdapterDeps): RidePort {
  const base = (deps.env.OLA_API_BASE ?? "https://devapi.olacabs.com").replace(
    /\/+$/u,
    ""
  );
  const appToken = deps.env.OLA_APP_TOKEN ?? "";
  const held = new Map<string, Held>();
  /** Each booking's category and pick-up, which the cancel reasons are listed by. */
  const booked = new Map<
    string,
    { category: string; lat: number; lng: number }
  >();
  let counter = 0;

  async function call<TSchema extends z.ZodType>(
    schema: TSchema,
    request: {
      readonly method: "GET" | "POST";
      readonly path: string;
      readonly body?: unknown;
      readonly account: boolean;
    },
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const headers = new Headers({
      "x-app-token": appToken,
      "content-type": "application/json",
    });
    // SAFETY: RideCtl only adds one optional field to Ctl, so any Ctl reads as one, its token absent.
    const token = await (ctl as RideCtl).accountToken?.();
    if (token) headers.set("authorization", `Bearer ${token}`);
    else if (request.account)
      throw new OrderRefusedError(
        "not_allowed",
        "Ola needs the person's own Ola sign-in"
      );
    const init: RequestInit = {
      method: request.method,
      headers,
      signal: ctl.signal,
    };
    if (request.body !== undefined) init.body = JSON.stringify(request.body);
    const response = await deps.fetch(`${base}${request.path}`, init);
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const parsed = schema.safeParse(json);
      if (parsed.success) return parsed.data;
    }
    const failure = failureSchema.safeParse(json).data;
    const refusal = refusalOf(failure?.code ?? failure?.reason ?? "");
    if (refusal)
      throw new OrderRefusedError(
        refusal,
        failure?.code ?? failure?.reason ?? refusal
      );
    if (response.status === 401)
      throw new PortError("rides.auth", "Ola refused the key or the sign-in", {
        retryable: false,
      });
    throw new PortError(
      "rides.transport",
      `status ${String(response.status)}`,
      { retryable: response.status >= 500 }
    );
  }

  async function options(
    query: RideQuery,
    ctl: Ctl
  ): Promise<readonly RideOption[]> {
    const points = ends(query);
    const params = new URLSearchParams({
      pickup_lat: String(points.from.latitude),
      pickup_lng: String(points.from.longitude),
      drop_lat: String(points.to.latitude),
      drop_lng: String(points.to.longitude),
      service_type: "p2p",
    });
    const found = await call(
      productsSchema,
      {
        method: "GET",
        path: `/v1/products?${params.toString()}`,
        account: false,
      },
      ctl
    );
    return found.categories.flatMap((category): RideOption[] => {
      const estimate = found.ride_estimate?.find(
        (one) => one.category === category.id
      );
      if (!estimate) return [];
      const currency = category.currency;
      const upfront = estimate.upfront?.is_upfront_applicable
        ? estimate.upfront
        : undefined;
      const policy = category.cancellation_policy;
      const peak =
        category.fare_breakup?.some((one) => one.rates_higher_than_usual) ??
        false;
      return [
        {
          provider: "ola-partner",
          supplier: "Ola",
          product: { productId: category.id, name: category.display_name },
          fare: upfront
            ? {
                kind: "upfront",
                total: minorOf(upfront.fare, currency),
                fareId: upfront.fare_id,
              }
            : {
                kind: "range",
                low: minorOf(estimate.amount_min, currency),
                high: minorOf(estimate.amount_max, currency),
              },
          surge: peak
            ? { note: "Ola says rates are higher than usual" }
            : undefined,
          pickupEtaMinutes: category.eta >= 0 ? category.eta : undefined,
          tripMinutes: estimate.travel_time_in_minutes,
          cancelSteps:
            policy && policy.cancellation_charge > 0
              ? [
                  {
                    from: "driver_assigned",
                    fee: {
                      amount: minorOf(
                        policy.cancellation_charge,
                        policy.currency
                      ),
                    },
                  },
                ]
              : [],
          freeCancelSeconds:
            policy?.cancellation_charge_applies_after_time !== undefined &&
            policy.time_unit === "minute"
              ? policy.cancellation_charge_applies_after_time * 60
              : undefined,
          noCars: category.eta < 0,
          link:
            link({ kind: "ride", query, product: category.id }) ?? undefined,
        },
      ];
    });
  }

  function statusOf(track: z.infer<typeof trackSchema>): RideStatus {
    const stage = stageOf(track.booking_status);
    const code = track.otp;
    const car = [track.cab_details?.color, track.cab_details?.car_model]
      .filter(Boolean)
      .join(" ");
    const finalFare =
      stage === "completed" && track.trip_info
        ? minorOf(track.trip_info.amount, "INR")
        : undefined;
    const order: ProviderOrder = {
      orderId: track.booking_id,
      reference: track.booking_id,
      state: rideOrderState[stage],
      total: finalFare ?? { amountMinor: 0, currency: "INR" },
      etaMinutes: track.duration?.value,
      trackLink: track.share_ride_url,
      cancel: {
        possible:
          stage === "requested" ||
          stage === "driver_assigned" ||
          stage === "driver_en_route" ||
          stage === "driver_arrived",
      },
    };
    return {
      order,
      stage,
      driver: track.driver_name
        ? {
            name: track.driver_name.split(/\s+/u)[0],
            vehicle: car || undefined,
            plate: track.cab_details?.cab_number,
          }
        : undefined,
      pickupCode: code,
      etaMinutes: track.duration?.value,
      shareLink: track.share_ride_url?.startsWith("https://")
        ? track.share_ride_url
        : undefined,
      finalFare,
      cancelledBy: stage === "cancelled" ? "rider" : undefined,
    };
  }

  async function status(orderId: string, ctl: Ctl) {
    try {
      const track = await call(
        trackSchema,
        {
          method: "GET",
          path: `/v1/bookings/track_ride?booking_id=${encodeURIComponent(orderId)}`,
          account: true,
        },
        ctl
      );
      return statusOf(track);
    } catch (error) {
      if (error instanceof OrderRefusedError && error.refusal === "not_found")
        return null;
      throw error;
    }
  }

  async function reasons(orderId: string, ctl: Ctl) {
    const kept = booked.get(orderId);
    const params = new URLSearchParams({
      category: kept?.category ?? "",
      pickup_lat: String(kept?.lat ?? ""),
      pickup_lng: String(kept?.lng ?? ""),
    });
    const found = await call(
      reasonsSchema,
      {
        method: "GET",
        path: `/v1/bookings/cancel/reasons?${params.toString()}`,
        account: true,
      },
      ctl
    );
    const category =
      kept?.category ?? Object.keys(found.cancel_reasons)[0] ?? "";
    return {
      list: found.cancel_reasons[category] ?? [],
      policy: found.cancellation_policies?.[category],
    };
  }

  const port: RidePort = {
    provider: "ola-partner",
    supplier: "Ola",
    vertical: "ride",
    route: "partner",
    can: {
      search: true,
      menu: true,
      quote: true,
      place: true,
      track: true,
      cancel: true,
      cancelQuote: true,
      issue: false,
      scheduled: false,
      tip: false,
      idempotentPlace: false,
    },
    options,
    async search(query, ctl) {
      if (!("to" in query) || "text" in query || "items" in query) return [];
      return (await options(query, ctl)).map((option) => ({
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
      const category = cart.lines[0]?.itemId ?? cart.storeId;
      const option = (await options(query, ctl)).find(
        (one) => one.product.productId === category
      );
      if (!option || option.noCars)
        throw new OrderRefusedError("store_closed", "no cabs of that kind now");
      counter += 1;
      const quoteId = `ola-q-${String(counter)}`;
      held.set(quoteId, {
        query,
        category,
        fareId: option.fare.kind === "upfront" ? option.fare.fareId : undefined,
      });
      return rideQuote({ option, quoteId });
    },
    place: (request, ctl) => port.request(request, ctl),
    async request(request, ctl) {
      const { quote, approved } = request;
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
      const points = ends(kept.query);
      const made = await call(
        createdSchema,
        {
          method: "POST",
          path: "/v1.5/bookings/create",
          account: true,
          body: {
            pickup_lat: points.from.latitude,
            pickup_lng: points.from.longitude,
            drop_lat: points.to.latitude,
            drop_lng: points.to.longitude,
            category: kept.category,
            pickup_mode: "now",
            fare_id: kept.fareId,
            merchant_txn_id: request.idempotencyKey
              .replace(/[^A-Za-z0-9-]/gu, "")
              .slice(0, 40),
          },
        },
        ctl
      );
      held.delete(quote.quoteId);
      booked.set(made.booking_id, {
        category: kept.category,
        lat: points.from.latitude,
        lng: points.from.longitude,
      });
      return {
        orderId: made.booking_id,
        reference: made.booking_id,
        state: "placed",
        total: quote.total,
        cancel: { possible: true },
      };
    },
    async track(orderId, ctl) {
      return (await status(orderId, ctl))?.order ?? null;
    },
    status,
    // Nothing here lists the account's rides, so a lost answer is handed back (RDE5).
    listsRecent: false,
    recent: () => Promise.resolve([]),
    async cancelQuote(orderId, ctl): Promise<CancelQuote> {
      const now = await status(orderId, ctl);
      if (!now || !now.order.cancel.possible)
        return { possible: false, why: "too_late" };
      if (now.stage === "requested")
        return { possible: true, fee: { amountMinor: 0, currency: "INR" } };
      const { policy } = await reasons(orderId, ctl);
      return {
        possible: true,
        fee: policy
          ? minorOf(policy.cancellation_charge, policy.currency)
          : undefined,
      };
    },
    async cancel(orderId, _key, ctl) {
      const now = await status(orderId, ctl);
      if (!now) throw new OrderRefusedError("not_found", "no such booking");
      if (now.stage === "requested") {
        await call(
          z.object({ status: z.literal("SUCCESS") }),
          {
            method: "POST",
            path: "/v1/bookings/abort",
            body: { booking_id: orderId },
            account: true,
          },
          ctl
        );
      } else {
        const { list } = await reasons(orderId, ctl);
        const reason = list.find((one) => /plan/iu.test(one)) ?? list[0];
        if (!reason)
          throw new OrderRefusedError(
            "not_allowed",
            "Ola listed no cancel reason"
          );
        await call(
          z.object({ status: z.literal("SUCCESS") }),
          {
            method: "POST",
            path: "/v1/bookings/cancel",
            body: { booking_id: orderId, reason },
            account: true,
          },
          ctl
        );
      }
      const after = await status(orderId, ctl);
      if (!after) throw new OrderRefusedError("not_found", "no such booking");
      return after.order;
    },
    reportIssue: () => Promise.resolve({ status: "handed_back" }),
    link,
  };
  return port;
}
