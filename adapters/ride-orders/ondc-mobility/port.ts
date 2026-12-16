/**
 * Rides on ONDC, India's open network (round 2b, builder RD, decision RDE9): Namma Yatri and the
 * other mobility sellers on ONDC sell autos and cabs to any registered buyer app, so this is the
 * one partner route in India open to us without a private deal. The protocol is Beckn, domain
 * `ONDC:TRV10` (on-demand ride hailing), read from ONDC's own specification on 2026-11-14
 * (github.com/ONDC-Official/mobility-specification, draft-TRV10-2.1.0).
 *
 * We do not sign Beckn messages here. Our own buyer-app client (a Beckn protocol server we run
 * in India, registered with ONDC under our subscriber id) signs, routes through the gateway and
 * gathers the sellers' `on_` answers; this adapter speaks to it in its synchronous mode: one POST
 * per action, the answers back as `responses`. That keeps every key in the client, and the ride
 * data in India.
 *
 * - search: both ends as points; every seller's catalog, each ride type with its fare range and
 *   cancellation terms by fulfillment state;
 * - quote: select, then init, so the price and terms are the seller's final draft;
 * - request: confirm, with the rider's first name and number, which the driver needs;
 * - status and track: the ride's state, the driver, the auto or cab and its registration, the
 *   start code, and the seller's tracking page;
 * - cancel: a soft cancel first, which prices it, then a confirm cancel after the yes.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  CancelQuote,
  LinkTarget,
  ProviderOrder,
  Quote,
} from "@core/ports/booking/on-demand";
import { minorOf, rideOrderState, rideQuote } from "@core/ports/booking/rides";
import type {
  CancelStep,
  RideOption,
  RidePort,
  RideStage,
  RideStatus,
} from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";

const domain = "ONDC:TRV10";
const version = "2.1.0";

/** ONDC's city codes for the cities its mobility sellers serve, by their centre. */
const cities: readonly { code: string; latitude: number; longitude: number }[] =
  [
    { code: "std:080", latitude: 12.97, longitude: 77.59 },
    { code: "std:011", latitude: 28.61, longitude: 77.21 },
    { code: "std:044", latitude: 13.08, longitude: 80.27 },
    { code: "std:040", latitude: 17.39, longitude: 78.49 },
    { code: "std:033", latitude: 22.57, longitude: 88.36 },
    { code: "std:022", latitude: 19.08, longitude: 72.88 },
    { code: "std:020", latitude: 18.52, longitude: 73.86 },
    { code: "std:0821", latitude: 12.3, longitude: 76.64 },
    { code: "std:0484", latitude: 9.93, longitude: 76.27 },
  ];

/** The city a point is in, within about 60 km of its centre, or every city. */
export function cityCodeFor(point: {
  readonly latitude: number;
  readonly longitude: number;
}) {
  let best: { code: string; d: number } | null = null;
  for (const city of cities) {
    const dLat = city.latitude - point.latitude;
    const dLng =
      (city.longitude - point.longitude) *
      Math.cos((point.latitude * Math.PI) / 180);
    const d = Math.hypot(dLat, dLng) * 111;
    if (d < 60 && (!best || d < best.d)) best = { code: city.code, d };
  }
  return best?.code ?? "*";
}

/** Who and where a ride is with: kept in the ids we hand out, so a later call needs no memory. */
const routeSchema = z.object({
  txn: z.string(),
  city: z.string(),
  bppId: z.string(),
  bppUri: z.string(),
  provider: z.string(),
  item: z.string(),
  fulfillment: z.string(),
  from: z.string(),
  to: z.string(),
});
type Route = z.infer<typeof routeSchema>;

function encode(route: Route) {
  return btoa(JSON.stringify(route))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decode(id: string): Route {
  try {
    const text = atob(id.replaceAll("-", "+").replaceAll("_", "/"));
    return routeSchema.parse(JSON.parse(text));
  } catch {
    throw new OrderRefusedError("not_found", "not one of ours");
  }
}

const moneySchema = z.object({ currency: z.string(), value: z.string() });
const priceSchema = z.object({
  currency: z.string(),
  value: z.string(),
  minimum_value: z.string().optional(),
  maximum_value: z.string().optional(),
});
const descriptorCode = z.object({ descriptor: z.object({ code: z.string() }) });
const termsSchema = z.array(
  z.object({
    cancellation_fee: z
      .object({
        percentage: z.string().optional(),
        amount: moneySchema.optional(),
      })
      .optional(),
    fulfillment_state: descriptorCode.optional(),
  })
);
const tagsSchema = z
  .array(
    z.object({
      descriptor: z.object({ code: z.string() }),
      list: z
        .array(
          z.object({
            descriptor: z.object({ code: z.string() }).optional(),
            value: z.string(),
          })
        )
        .optional(),
    })
  )
  .optional();
const itemSchema = z.object({
  id: z.string(),
  descriptor: z
    .object({ name: z.string().optional(), code: z.string().optional() })
    .optional(),
  fulfillment_ids: z.array(z.string()).optional(),
  price: priceSchema.optional(),
  tags: tagsSchema,
  cancellation_terms: termsSchema.optional(),
});
const contextSchema = z.object({
  bpp_id: z.string(),
  bpp_uri: z.string(),
  transaction_id: z.string(),
});
const answersSchema = z.object({
  responses: z.array(
    z.object({
      context: contextSchema,
      message: z.unknown().optional(),
      error: z
        .object({ code: z.string(), message: z.string().optional() })
        .optional(),
    })
  ),
});
const catalogSchema = z.object({
  catalog: z.object({
    providers: z.array(
      z.object({
        id: z.string(),
        descriptor: z.object({ name: z.string() }).optional(),
        fulfillments: z.array(z.object({ id: z.string() })).optional(),
        items: z.array(itemSchema),
      })
    ),
  }),
});
const fulfillmentSchema = z.object({
  id: z.string().optional(),
  state: descriptorCode.optional(),
  agent: z
    .object({ person: z.object({ name: z.string().optional() }).optional() })
    .nullish(),
  vehicle: z
    .object({
      category: z.string().optional(),
      make: z.string().optional(),
      model: z.string().optional(),
      registration: z.string().optional(),
    })
    .nullish(),
  stops: z
    .array(
      z.object({
        type: z.string().optional(),
        authorization: z
          .object({ type: z.string().optional(), token: z.string().optional() })
          .nullish(),
      })
    )
    .optional(),
});
const orderSchema = z.object({
  order: z.object({
    id: z.string().optional(),
    status: z.string().optional(),
    items: z.array(itemSchema).optional(),
    fulfillments: z.array(fulfillmentSchema).optional(),
    quote: z
      .object({
        price: moneySchema,
        breakup: z
          .array(z.object({ title: z.string(), price: moneySchema }))
          .optional(),
        ttl: z.string().optional(),
      })
      .optional(),
    cancellation_terms: termsSchema.optional(),
    cancellation: z.object({ cancelled_by: z.string().optional() }).nullish(),
  }),
});
const trackSchema = z.object({
  tracking: z.object({
    url: z.string().optional(),
    status: z.string().optional(),
  }),
});

function stageOfState(code: string): RideStage | undefined {
  switch (code) {
    case "RIDE_CONFIRMED":
    case "NEW":
      return "requested";
    case "RIDE_ASSIGNED":
      return "driver_assigned";
    case "RIDE_ENROUTE_PICKUP":
      return "driver_en_route";
    case "RIDE_ARRIVED_PICKUP":
      return "driver_arrived";
    case "RIDE_STARTED":
      return "started";
    case "RIDE_ENDED":
      return "completed";
    case "RIDE_CANCELLED":
      return "cancelled";
    default:
      return undefined;
  }
}

function ends(query: RideQuery) {
  const to = query.to.point;
  const from = query.from?.point;
  if (!to || !from) {
    throw new PortError(
      "rides.points_needed",
      "ONDC sellers need both ends as points",
      { retryable: false }
    );
  }
  return { from, to };
}

function orderStops(route: Route) {
  return [
    { type: "START", location: { gps: route.from } },
    { type: "END", location: { gps: route.to } },
  ];
}

function stepsOf(terms: z.infer<typeof termsSchema> | undefined): CancelStep[] {
  return (terms ?? []).flatMap((term): CancelStep[] => {
    const stage = stageOfState(term.fulfillment_state?.descriptor.code ?? "");
    const fee = term.cancellation_fee;
    if (!stage || !fee) return [];
    if (fee.amount)
      return [
        {
          from: stage,
          fee: { amount: minorOf(fee.amount.value, fee.amount.currency) },
        },
      ];
    if (fee.percentage !== undefined)
      return [{ from: stage, fee: { percent: Number(fee.percentage) } }];
    return [];
  });
}

function fareOf(price: z.infer<typeof priceSchema>): RideOption["fare"] {
  if (price.minimum_value !== undefined && price.maximum_value !== undefined) {
    return {
      kind: "range",
      low: minorOf(price.minimum_value, price.currency),
      high: minorOf(price.maximum_value, price.currency),
      likely: minorOf(price.value, price.currency),
    };
  }
  return { kind: "upfront", total: minorOf(price.value, price.currency) };
}

function nightOf(tags: z.infer<typeof tagsSchema>): RideOption["surge"] {
  for (const tag of tags ?? []) {
    const night = tag.list?.find(
      (entry) => entry.descriptor?.code === "NIGHT_CHARGE_MULTIPLIER"
    );
    if (night && Number(night.value) > 1) {
      return { multiplier: Number(night.value), note: "night fare" };
    }
  }
  return undefined;
}

function gps(point: { readonly latitude: number; readonly longitude: number }) {
  return `${String(point.latitude)}, ${String(point.longitude)}`;
}

export function createOndcMobilityPort(deps: AdapterDeps): RidePort {
  const client = (deps.env.ONDC_BAP_CLIENT_URL ?? "").replace(/\/+$/u, "");
  const bapId = deps.env.ONDC_BAP_ID ?? "";
  const bapUri = deps.env.ONDC_BAP_URI ?? "";
  let counter = 0;
  const id = (prefix: string) => {
    counter += 1;
    return `${prefix}-${String(deps.now())}-${String(counter)}`;
  };

  async function send(
    action: string,
    route: {
      readonly txn: string;
      readonly city: string;
      readonly bppId?: string;
      readonly bppUri?: string;
    },
    message: JsonValue,
    ctl: Ctl
  ) {
    const context = {
      domain,
      action,
      version,
      bap_id: bapId,
      bap_uri: bapUri,
      bpp_id: route.bppId,
      bpp_uri: route.bppUri,
      transaction_id: route.txn,
      message_id: id("msg"),
      timestamp: new Date(deps.now()).toISOString(),
      ttl: "PT30S",
      location: { city: { code: route.city }, country: { code: "IND" } },
    };
    const response = await deps.fetch(`${client}/${action}`, {
      method: "POST",
      signal: ctl.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context, message }),
    });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new PortError(
        "rides.transport",
        `status ${String(response.status)}`,
        { retryable: response.status >= 500 }
      );
    }
    const parsed = answersSchema.safeParse(json);
    if (!parsed.success)
      throw new PortError("rides.shape", "an answer that does not parse", {
        retryable: false,
      });
    return parsed.data.responses;
  }

  /** The one seller's answer, its error as a refusal. */
  async function one<TSchema extends z.ZodType>(
    schema: TSchema,
    action: string,
    route: Route,
    message: JsonValue,
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const answers = await send(action, route, message, ctl);
    const answer =
      answers.find((entry) => entry.context.bpp_id === route.bppId) ??
      answers[0];
    if (!answer)
      throw new PortError("rides.no_answer", `no on_${action}`, {
        retryable: true,
      });
    if (answer.error) {
      const code = answer.error.code;
      if (code === "90201") throw new OrderRefusedError("out_of_range", code);
      if (code === "90203")
        throw new OrderRefusedError("store_closed", "no driver");
      if (code === "30004") throw new OrderRefusedError("not_found", code);
      if (code === "30005") throw new OrderRefusedError("too_late", code);
      throw new PortError("rides.refused", `seller error ${code}`, {
        retryable: false,
      });
    }
    const parsed = schema.safeParse(answer.message);
    if (!parsed.success)
      throw new PortError("rides.shape", "an answer that does not parse", {
        retryable: false,
      });
    return parsed.data;
  }

  async function options(
    query: RideQuery,
    ctl: Ctl
  ): Promise<readonly RideOption[]> {
    const points = ends(query);
    const city = cityCodeFor(points.from);
    const txn = id("txn");
    const answers = await send(
      "search",
      { txn, city },
      {
        intent: {
          fulfillment: {
            stops: [
              { type: "START", location: { gps: gps(points.from) } },
              { type: "END", location: { gps: gps(points.to) } },
            ],
          },
          payment: { collected_by: "BPP" },
        },
      },
      ctl
    );
    if (
      answers.length > 0 &&
      answers.every((answer) => answer.error?.code === "90201")
    ) {
      throw new OrderRefusedError("out_of_range", "90201");
    }
    return answers.flatMap((answer) => {
      const catalog = catalogSchema.safeParse(answer.message);
      if (answer.error || !catalog.success) return [];
      return catalog.data.catalog.providers.flatMap((provider) =>
        provider.items.flatMap((item): RideOption[] => {
          if (!item.price) return [];
          const route: Route = {
            txn,
            city,
            bppId: answer.context.bpp_id,
            bppUri: answer.context.bpp_uri,
            provider: provider.id,
            item: item.id,
            fulfillment:
              item.fulfillment_ids?.[0] ?? provider.fulfillments?.[0]?.id ?? "",
            from: gps(points.from),
            to: gps(points.to),
          };
          return [
            {
              provider: "ondc-mobility",
              supplier: provider.descriptor?.name ?? "ONDC seller",
              product: {
                productId: encode(route),
                name: item.descriptor?.name ?? "Ride",
              },
              fare: fareOf(item.price),
              surge: nightOf(item.tags),
              cancelSteps: stepsOf(item.cancellation_terms),
            },
          ];
        })
      );
    });
  }

  function statusOf(
    route: Route,
    order: z.infer<typeof orderSchema>["order"],
    shareLink?: string
  ): RideStatus {
    const fulfillment = order.fulfillments?.[0];
    const code = fulfillment?.state?.descriptor.code ?? "";
    let stage: RideStage = stageOfState(code) ?? "requested";
    if (order.status === "CANCELLED") stage = "cancelled";
    if (order.status === "COMPLETED") stage = "completed";
    const price = order.quote?.price;
    const finalFare =
      stage === "completed" && price
        ? minorOf(price.value, price.currency)
        : undefined;
    const vehicle = fulfillment?.vehicle;
    const car =
      [vehicle?.make, vehicle?.model].filter(Boolean).join(" ") ||
      vehicle?.category?.replaceAll("_", " ").toLowerCase();
    const orderId = `${order.id ?? ""}@${encode(route)}`;
    const total = price
      ? minorOf(price.value, price.currency)
      : { amountMinor: 0, currency: "INR" };
    const providerOrder: ProviderOrder = {
      orderId,
      reference: order.id ?? "",
      state: rideOrderState[stage],
      total,
      trackLink: shareLink,
      cancel: { possible: stage !== "completed" && stage !== "cancelled" },
    };
    const name = fulfillment?.agent?.person?.name;
    return {
      order: providerOrder,
      stage,
      driver: name
        ? {
            name: name.split(/\s+/u)[0],
            vehicle: car,
            plate: vehicle?.registration,
          }
        : undefined,
      pickupCode: fulfillment?.stops?.find((stop) => stop.type === "START")
        ?.authorization?.token,
      shareLink,
      finalFare,
      cancelledBy:
        stage === "cancelled"
          ? order.cancellation?.cancelled_by === "CONSUMER"
            ? "rider"
            : order.cancellation?.cancelled_by === "PROVIDER"
              ? "driver"
              : "provider"
          : undefined,
    };
  }

  function split(orderId: string) {
    const at = orderId.lastIndexOf("@");
    if (at <= 0) throw new OrderRefusedError("not_found", "not one of ours");
    return {
      sellerId: orderId.slice(0, at),
      route: decode(orderId.slice(at + 1)),
    };
  }

  async function status(orderId: string, ctl: Ctl): Promise<RideStatus | null> {
    const { sellerId, route } = split(orderId);
    let found: z.infer<typeof orderSchema>;
    try {
      found = await one(
        orderSchema,
        "status",
        route,
        { order_id: sellerId },
        ctl
      );
    } catch (error) {
      if (error instanceof OrderRefusedError && error.refusal === "not_found")
        return null;
      throw error;
    }
    let shareLink: string | undefined;
    try {
      shareLink = (
        await one(trackSchema, "track", route, { order_id: sellerId }, ctl)
      ).tracking.url;
    } catch (error) {
      if (
        !(error instanceof OrderRefusedError) &&
        !(error instanceof PortError)
      )
        throw error;
    }
    return statusOf(
      route,
      found.order,
      shareLink?.startsWith("https://") ? shareLink : undefined
    );
  }

  async function cancelWith(
    kind: "SOFT_CANCEL" | "CONFIRM_CANCEL",
    orderId: string,
    ctl: Ctl
  ) {
    const { sellerId, route } = split(orderId);
    const found = await one(
      orderSchema,
      "cancel",
      route,
      {
        order_id: sellerId,
        cancellation_reason_id: "001",
        descriptor: { code: kind, name: "Ride Cancellation" },
      },
      ctl
    );
    const fee = found.order.quote?.breakup?.find(
      (line) => line.title === "CANCELLATION_CHARGES"
    );
    return {
      route,
      order: found.order,
      fee: fee ? minorOf(fee.price.value, fee.price.currency) : undefined,
    };
  }

  const port: RidePort = {
    provider: "ondc-mobility",
    supplier: "ONDC",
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
        name: `${option.supplier} ${option.product.name}`,
        open: true,
      }));
    },
    menu: () => Promise.resolve([]),
    async quote(cart, ctl): Promise<Quote> {
      const route = decode(cart.lines[0]?.itemId ?? cart.storeId);
      const order = {
        provider: { id: route.provider },
        items: [{ id: route.item }],
        fulfillments: [{ id: route.fulfillment, stops: orderStops(route) }],
      };
      await one(orderSchema, "select", route, { order }, ctl);
      const drafted = await one(
        orderSchema,
        "init",
        route,
        {
          order: {
            ...order,
            payments: [{ collected_by: "BPP", type: "ON-FULFILLMENT" }],
          },
        },
        ctl
      );
      const item = drafted.order.items?.[0];
      const price =
        item?.price ??
        (drafted.order.quote ? { ...drafted.order.quote.price } : undefined);
      if (!price)
        throw new PortError("rides.shape", "no price in the draft", {
          retryable: false,
        });
      const option: RideOption = {
        provider: "ondc-mobility",
        supplier: "ONDC",
        product: {
          productId: encode(route),
          name: item?.descriptor?.name ?? "Ride",
        },
        fare: fareOf(price),
        surge: nightOf(item?.tags),
        cancelSteps: stepsOf(drafted.order.cancellation_terms),
      };
      return rideQuote({ option, quoteId: encode(route) });
    },
    place: () =>
      Promise.reject(
        new OrderRefusedError(
          "not_allowed",
          "ONDC rides need the rider's name and number"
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
      if (!rider)
        throw new OrderRefusedError(
          "not_allowed",
          "ONDC rides need the rider's name and number"
        );
      const route = decode(quote.quoteId);
      const confirmed = await one(
        orderSchema,
        "confirm",
        route,
        {
          order: {
            provider: { id: route.provider },
            items: [{ id: route.item }],
            fulfillments: [
              {
                id: route.fulfillment,
                customer: {
                  person: { name: rider.firstName },
                  contact: { phone: rider.phone },
                },
                stops: orderStops(route),
              },
            ],
            payments: [{ collected_by: "BPP", type: "ON-FULFILLMENT" }],
          },
        },
        ctl
      );
      if (!confirmed.order.id)
        throw new PortError("rides.shape", "no order id in on_confirm", {
          retryable: false,
        });
      const read = statusOf(route, confirmed.order);
      return { ...read.order, total: quote.total };
    },
    async track(orderId, ctl) {
      return (await status(orderId, ctl))?.order ?? null;
    },
    status,
    // Nothing here lists the account's rides, so a lost answer is handed back (RDE5).
    listsRecent: false,
    recent: () => Promise.resolve([]),
    async cancelQuote(orderId, ctl): Promise<CancelQuote> {
      try {
        const soft = await cancelWith("SOFT_CANCEL", orderId, ctl);
        return { possible: true, fee: soft.fee };
      } catch (error) {
        if (error instanceof OrderRefusedError && error.refusal === "too_late")
          return { possible: false, why: "too_late" };
        throw error;
      }
    },
    async cancel(orderId, _key, ctl) {
      const done = await cancelWith("CONFIRM_CANCEL", orderId, ctl);
      return statusOf(done.route, done.order).order;
    },
    reportIssue: () => Promise.resolve({ status: "handed_back" }),
    link: (_target: LinkTarget) => null,
  };
  return port;
}
