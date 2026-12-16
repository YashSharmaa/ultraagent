/**
 * A made-up ride provider for the rides builder (round 2b, RD), with every fault a ride can meet
 * switched on by name. Nothing here reaches a real provider: the places, drivers, cars, fares and
 * people are invented. One state answers two partner wires, each in the shape its public
 * documentation gives (read 2026-11-14):
 * - Uber Guest Rides (`developer.uber.com/docs/guest-rides`), on its documented hosts but answered
 *   here in memory, with no socket: a client-credentials token, trip
 *   estimates, create, get, list and cancel a guest trip, and its 409 `surge` and `fare_expired`;
 * - an ONDC TRV10 buyer-app client in synchronous mode (`github.com/ONDC-Official/mobility-
 *   specification`, draft-TRV10-2.1.0): search, select, init, confirm, status, track and cancel
 *   (soft, then confirm), each answered with its `on_` message.
 *
 * - Ola's partner API (`developers.olacabs.com`, on its documented host, in memory): products and
 *   estimates, create a booking for the signed-in user, track ride, cancel reasons, abort and cancel.
 *
 * Faults: `no_drivers`, `surge`, `fare_expired`, `out_of_range`, `driver_cancels`, `cancel_fee`,
 * `no_cancel`, `lost_answer` (the trip is made and the answer never comes), `duplicate_submit`
 * (a careless provider makes a second trip for a repeated request), `final_over` (the final fare
 * is more than the top of the range).
 */
import { z } from "zod";

export type RideFault =
  | "no_drivers"
  | "surge"
  | "fare_expired"
  | "out_of_range"
  | "driver_cancels"
  | "cancel_fee"
  | "no_cancel"
  | "lost_answer"
  | "duplicate_submit"
  | "final_over";

export type ReplicaStage =
  | "searching"
  | "assigned"
  | "en_route"
  | "arrived"
  | "started"
  | "ended"
  | "cancelled";

export interface ReplicaTrip {
  readonly id: string;
  readonly productId: string;
  readonly fareMinor: number;
  readonly currency: string;
  stage: ReplicaStage;
  cancelledBy: "rider" | "driver" | null;
  readonly riderPhoneSeen: boolean;
}

const stageOrder: readonly ReplicaStage[] = [
  "searching",
  "assigned",
  "en_route",
  "arrived",
  "started",
  "ended",
];

export class RideReplica {
  faults = new Set<RideFault>();
  readonly trips: ReplicaTrip[] = [];
  /** Every request that reached it, for a test to read the wire. */
  readonly seen: {
    method: string;
    url: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  #counter = 0;
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  #id(prefix: string) {
    this.#counter += 1;
    return `${prefix}-${String(this.#counter)}`;
  }

  /** Moves a trip on, as the driver would. */
  advance(id: string, stage: ReplicaStage) {
    const trip = this.trips.find((one) => one.id === id);
    if (!trip) throw new Error(`no trip ${id}`);
    trip.stage = stage;
    if (stage === "cancelled" && this.faults.has("driver_cancels"))
      trip.cancelledBy = "driver";
  }

  #cancelFeeMinor(trip: ReplicaTrip, cancelFee: number) {
    const at = stageOrder.indexOf(trip.stage);
    if (this.faults.has("cancel_fee") || at >= stageOrder.indexOf("en_route"))
      return cancelFee;
    return 0;
  }

  /** A fetch, so an adapter's `deps.fetch` can be this with no socket. */
  readonly fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET" || request.method === "DELETE"
        ? ""
        : await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    this.seen.push({ method: request.method, url: request.url, body, headers });
    if (url.host === "auth.uber.com") return this.#uberToken(body);
    if (url.host === "api.uber.com")
      return this.#uber(request.method, url, body, headers);
    if (url.host === "bap.replica.invalid") return this.#ondc(url, body);
    if (url.host === "devapi.olacabs.com")
      return this.#ola(request.method, url, body, headers);
    return Response.json({ error: "no such host" }, { status: 404 });
  };

  // Uber Guest Rides --------------------------------------------------------

  #uberToken(body: string) {
    const form = new URLSearchParams(body);
    if (
      form.get("grant_type") !== "client_credentials" ||
      !form.get("client_id") ||
      !form.get("client_secret")
    ) {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    if (!(form.get("scope") ?? "").split(" ").includes("guests.trips")) {
      return Response.json({ error: "invalid_scope" }, { status: 400 });
    }
    return Response.json({
      access_token: "replica-token",
      token_type: "Bearer",
      expires_in: 2_592_000,
      scope: "guests.trips",
    });
  }

  #uberError(
    status: number,
    code: string,
    metadata?: {
      fare_id: string;
      fare_display?: string;
      multiplier?: number;
      expires_at: number;
    }
  ) {
    return Response.json({ code, message: code, metadata }, { status });
  }

  #uber(
    method: string,
    url: URL,
    body: string,
    headers: Record<string, string>
  ) {
    if (headers.authorization !== "Bearer replica-token")
      return this.#uberError(401, "unauthorized");
    if (!headers["x-uber-organizationuuid"])
      return this.#uberError(403, "forbidden");
    const path = url.pathname;
    const expiresAt = Math.floor(this.#now() / 1000) + 120;
    if (method === "POST" && path === "/v1/guests/trips/estimates") {
      if (this.faults.has("out_of_range")) {
        return Response.json({
          etas_unavailable: true,
          fares_unavailable: true,
          product_estimates: [],
        });
      }
      const surge = this.faults.has("surge");
      const noCars = this.faults.has("no_drivers");
      return Response.json({
        etas_unavailable: false,
        fares_unavailable: false,
        product_estimates: [
          {
            product: {
              display_name: "UberX",
              product_id: "prod-x",
              capacity: 4,
              cancellation: {
                min_cancellation_fee: 5,
                cancellation_grace_period_threshold_sec: 120,
              },
            },
            estimate_info: {
              fare_id: "fare-x",
              pickup_estimate: noCars ? null : 4,
              no_cars_available: noCars,
              pricing_explanation: surge
                ? "Fares are higher due to increased demand"
                : undefined,
              trip: {
                distance_estimate: 5.2,
                distance_unit: "mile",
                duration_estimate: 1080,
              },
              fare: {
                fare_id: "fare-x",
                value: surge ? 35.1 : 23.4,
                currency_code: "USD",
                display: surge ? "$35.10" : "$23.40",
                expires_at: expiresAt,
                fare_breakdown: surge
                  ? [
                      { type: "base_fare", value: 23.4, name: "Base fare" },
                      { type: "surge", value: 11.7, name: "Busy-time price" },
                    ]
                  : [{ type: "base_fare", value: 23.4, name: "Base fare" }],
              },
            },
          },
          {
            product: {
              display_name: "Comfort",
              product_id: "prod-comfort",
              capacity: 4,
              cancellation: {
                min_cancellation_fee: 5,
                cancellation_grace_period_threshold_sec: 120,
              },
            },
            estimate_info: {
              fare_id: null,
              pickup_estimate: noCars ? null : 6,
              no_cars_available: noCars,
              trip: {
                distance_estimate: 5.2,
                distance_unit: "mile",
                duration_estimate: 1080,
              },
              estimate: {
                currency_code: "USD",
                display: "$28-34",
                low_estimate: 28,
                high_estimate: 34,
                surge_multiplier: surge ? 1.5 : undefined,
              },
            },
          },
        ],
      });
    }
    if (method === "POST" && path === "/v1/guests/trips") {
      const trip = z
        .object({
          product_id: z.string(),
          fare_id: z.string().optional(),
          guest: z.object({
            first_name: z.string(),
            last_name: z.string(),
            phone_number: z.string(),
          }),
          pickup: z.object({ latitude: z.number(), longitude: z.number() }),
          dropoff: z.object({ latitude: z.number(), longitude: z.number() }),
          call_enabled: z.boolean(),
        })
        .safeParse(JSON.parse(body));
      if (!trip.success) return this.#uberError(400, "validation_failed");
      if (this.faults.has("fare_expired")) {
        return this.#uberError(409, "fare_expired", {
          fare_id: "fare-new",
          fare_display: "$25.10",
          expires_at: expiresAt,
        });
      }
      if (this.faults.has("surge") && trip.data.fare_id === undefined) {
        return this.#uberError(409, "surge", {
          fare_id: "fare-surge",
          multiplier: 1.5,
          expires_at: expiresAt,
        });
      }
      const open = this.trips.find(
        (one) => one.stage !== "ended" && one.stage !== "cancelled"
      );
      if (open && !this.faults.has("duplicate_submit"))
        return this.#uberError(409, "current_trip_exists");
      const made: ReplicaTrip = {
        id: this.#id("trip"),
        productId: trip.data.product_id,
        fareMinor: this.faults.has("surge") ? 3510 : 2340,
        currency: "USD",
        stage: "searching",
        cancelledBy: null,
        riderPhoneSeen: trip.data.guest.phone_number.length > 0,
      };
      this.trips.push(made);
      if (this.faults.has("lost_answer"))
        return new Response("upstream timed out", { status: 504 });
      return Response.json({
        request_id: made.id,
        status: "processing",
        product_id: made.productId,
        surge_multiplier: 1,
      });
    }
    if (method === "GET" && path === "/v1/guests/trips") {
      const active = this.trips.filter(
        (one) => one.stage !== "ended" && one.stage !== "cancelled"
      );
      return Response.json({ trips: active.map((one) => this.#uberTrip(one)) });
    }
    const one = /^\/v1\/guests\/trips\/([^/]+)$/u.exec(path);
    const trip = one ? this.trips.find((t) => t.id === one[1]) : undefined;
    if (one && !trip) return this.#uberError(404, "not_found");
    if (method === "GET" && trip) return Response.json(this.#uberTrip(trip));
    if (method === "DELETE" && trip) {
      if (
        this.faults.has("no_cancel") ||
        trip.stage === "ended" ||
        trip.stage === "cancelled"
      ) {
        return this.#uberError(409, "trip_not_cancellable");
      }
      trip.stage = "cancelled";
      trip.cancelledBy = "rider";
      return new Response(null, { status: 204 });
    }
    return this.#uberError(404, "not_found");
  }

  #uberTrip(trip: ReplicaTrip) {
    const status: Record<ReplicaStage, string> = {
      searching: "processing",
      assigned: "accepted",
      en_route: "accepted",
      arrived: "arriving",
      started: "in_progress",
      ended: "completed",
      cancelled:
        trip.cancelledBy === "driver" ? "driver_canceled" : "rider_canceled",
    };
    const driver =
      trip.stage === "searching" ? undefined : { name: "Priya", rating: 4.9 };
    const final = this.faults.has("final_over")
      ? trip.fareMinor + 900
      : trip.fareMinor;
    return {
      request_id: trip.id,
      status:
        this.faults.has("no_drivers") && trip.stage === "searching"
          ? "no_drivers_available"
          : status[trip.stage],
      product_id: trip.productId,
      driver,
      vehicle: driver
        ? {
            make: "Toyota",
            model: "Camry",
            vehicle_color_name: "White",
            license_plate: "SMPL123",
          }
        : undefined,
      pickup: {
        latitude: 40.7,
        longitude: -74,
        eta:
          trip.stage === "assigned" || trip.stage === "en_route"
            ? 4
            : undefined,
      },
      destination: {
        latitude: 40.75,
        longitude: -73.98,
        eta: trip.stage === "started" ? 12 : undefined,
      },
      client_fare: trip.stage === "ended" ? final / 100 : undefined,
      currency_code: trip.currency,
      surge_multiplier: 1,
    };
  }

  // Ola's partner API ---------------------------------------------------------

  #ola(
    method: string,
    url: URL,
    body: string,
    headers: Record<string, string>
  ) {
    if (headers["x-app-token"] !== "replica-app")
      return Response.json(
        { status: "FAILURE", code: "INVALID_APP_TOKEN" },
        { status: 401 }
      );
    const user = headers.authorization === "Bearer replica-user";
    const path = url.pathname;
    const policy = {
      cancellation_charge: 50,
      currency: "INR",
      cancellation_charge_applies_after_time: 3,
      time_unit: "minute",
    };
    if (method === "GET" && path === "/v1/products") {
      if (this.faults.has("out_of_range"))
        return Response.json({ categories: [], ride_estimate: [] });
      const surge = this.faults.has("surge");
      return Response.json({
        categories: [
          {
            id: "auto",
            display_name: "Auto",
            currency: "INR",
            eta: this.faults.has("no_drivers") ? -1 : 3,
            cancellation_policy: policy,
            fare_breakup: [
              {
                type: "flat_rate",
                surcharge: [],
                rates_higher_than_usual: surge,
                rates_lower_than_usual: false,
              },
            ],
          },
          {
            id: "mini",
            display_name: "Mini",
            currency: "INR",
            eta: this.faults.has("no_drivers") ? -1 : 5,
            cancellation_policy: policy,
            fare_breakup: [
              {
                type: "flat_rate",
                surcharge: [],
                rates_higher_than_usual: surge,
                rates_lower_than_usual: false,
              },
            ],
          },
        ],
        ride_estimate: [
          {
            category: "auto",
            travel_time_in_minutes: 22,
            amount_min: surge ? 260 : 180,
            amount_max: surge ? 290 : 210,
            upfront: user
              ? {
                  fare: surge ? 275 : 195,
                  fare_id: "ola-fare-auto",
                  is_upfront_applicable: true,
                }
              : undefined,
          },
          {
            category: "mini",
            travel_time_in_minutes: 20,
            amount_min: 240,
            amount_max: 280,
          },
        ],
      });
    }
    if (!user)
      return Response.json(
        { status: "FAILURE", code: "INVALID_USER_TOKEN" },
        { status: 401 }
      );
    if (method === "POST" && path === "/v1.5/bookings/create") {
      const booking = z
        .object({
          category: z.string(),
          fare_id: z.string().optional(),
          merchant_txn_id: z.string().optional(),
        })
        .parse(JSON.parse(body));
      if (this.faults.has("fare_expired"))
        return Response.json(
          { status: "FAILURE", code: "FARE_EXPIRED" },
          { status: 400 }
        );
      const open = this.trips.find(
        (one) => one.stage !== "ended" && one.stage !== "cancelled"
      );
      if (open && !this.faults.has("duplicate_submit"))
        return Response.json(
          { status: "FAILURE", code: "BOOKING_ALREADY_EXISTS" },
          { status: 400 }
        );
      const made: ReplicaTrip = {
        id: this.#id("CRN"),
        productId: booking.category,
        fareMinor: booking.fare_id ? 19_500 : 21_000,
        currency: "INR",
        stage: "searching",
        cancelledBy: null,
        riderPhoneSeen: false,
      };
      this.trips.push(made);
      if (this.faults.has("lost_answer"))
        return new Response("upstream timed out", { status: 504 });
      return Response.json({
        status: "SUCCESS",
        booking_id: made.id,
        booking_timeout: 60,
        booking_timeout_unit: "second",
      });
    }
    if (method === "GET" && path === "/v1/bookings/track_ride") {
      const trip = this.trips.find(
        (one) => one.id === url.searchParams.get("booking_id")
      );
      if (!trip)
        return Response.json(
          { status: "FAILURE", code: "INVALID_BOOKING_ID" },
          { status: 400 }
        );
      const status: Record<ReplicaStage, string> = {
        searching: this.faults.has("no_drivers")
          ? "ALLOTMENT_FAILED"
          : "ALLOTMENT_PENDING",
        assigned: "CALL_DRIVER",
        en_route: "CALL_DRIVER",
        arrived: "CLIENT_LOCATED",
        started: "IN_PROGRESS",
        ended: "COMPLETED",
        cancelled: "BOOKING_CANCELLED",
      };
      const driver = ["assigned", "en_route", "arrived", "started"].includes(
        trip.stage
      );
      const final = this.faults.has("final_over")
        ? trip.fareMinor + 9000
        : trip.fareMinor;
      return Response.json({
        status: "SUCCESS",
        request_type: "TRACK_RIDE",
        booking_id: trip.id,
        booking_status: status[trip.stage],
        driver_name: driver ? "Kiran Kumar" : undefined,
        driver_number: driver ? "0000000000" : undefined,
        cab_details: driver
          ? {
              cab_number: "KA 01 SM 0002",
              car_model: "Bajaj RE",
              color: "Green",
            }
          : undefined,
        duration: driver ? { value: 4, unit: "MINUTE" } : undefined,
        otp: driver ? { start_otp: "7314" } : undefined,
        share_ride_url: driver
          ? `https://www.olacabs.com/track/${trip.id}`
          : undefined,
        trip_info:
          trip.stage === "ended"
            ? { amount: final / 100, payable_amount: final / 100 }
            : undefined,
      });
    }
    if (method === "GET" && path === "/v1/bookings/cancel/reasons") {
      return Response.json({
        cancel_reasons: { auto: ["Driver denied duty", "Changed my plans"] },
        cancellation_policies: { auto: policy },
      });
    }
    if (
      method === "POST" &&
      (path === "/v1/bookings/cancel" || path === "/v1/bookings/abort")
    ) {
      const form = z
        .object({ booking_id: z.string(), reason: z.string().optional() })
        .parse(JSON.parse(body));
      const trip = this.trips.find((one) => one.id === form.booking_id);
      if (!trip)
        return Response.json(
          { status: "FAILURE", reason: "INVALID_BOOKING_ID" },
          { status: 400 }
        );
      if (path === "/v1/bookings/abort" && trip.stage !== "searching")
        return Response.json(
          { status: "FAILURE", reason: "BOOKING_ALLOTED" },
          { status: 400 }
        );
      if (path === "/v1/bookings/cancel" && !form.reason)
        return Response.json(
          { status: "FAILURE", reason: "REASON_REQUIRED" },
          { status: 400 }
        );
      if (trip.stage === "started" || this.faults.has("no_cancel"))
        return Response.json(
          { status: "FAILURE", reason: "RIDE_IN_PROGRESS" },
          { status: 400 }
        );
      if (trip.stage === "ended")
        return Response.json(
          { status: "FAILURE", reason: "BOOKING_ALREADY_COMPLETED" },
          { status: 400 }
        );
      trip.stage = "cancelled";
      trip.cancelledBy = "rider";
      return Response.json({
        status: "SUCCESS",
        request_type: "BOOKING_CANCEL",
        header: "Booking cancelled",
        Text: "Your booking is cancelled",
      });
    }
    return Response.json(
      { status: "FAILURE", code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  // ONDC TRV10 through a buyer-app client in synchronous mode -----------------

  #ondc(url: URL, body: string) {
    const action = url.pathname.replace(/^\//u, "");
    const parsed = z
      .object({
        context: z.object({
          domain: z.literal("ONDC:TRV10"),
          action: z.string(),
          version: z.string(),
          bap_id: z.string(),
          bap_uri: z.string(),
          transaction_id: z.string(),
          message_id: z.string(),
          bpp_id: z.string().optional(),
          bpp_uri: z.string().optional(),
        }),
        message: z.json(),
      })
      .safeParse(JSON.parse(body));
    if (!parsed.success || parsed.data.context.action !== action) {
      return Response.json(
        {
          error: {
            type: "JSON-SCHEMA-ERROR",
            code: "10000",
            message: "bad request",
          },
        },
        { status: 400 }
      );
    }
    const context = {
      ...parsed.data.context,
      action: `on_${action}`,
      bpp_id: "bpp.replica.invalid",
      bpp_uri: "https://bpp.replica.invalid/beckn",
      timestamp: new Date(this.#now()).toISOString(),
    };
    // oxlint-disable-next-line anti-slop/no-object-parameters -- Each on_ message has its own TRV10 shape, written here by the replica itself.
    const reply = (message: object) =>
      Response.json({ responses: [{ context, message }] });
    const nack = (code: string, message: string) =>
      Response.json({
        responses: [
          { context, error: { type: "DOMAIN-ERROR", code, message } },
        ],
      });
    const message = parsed.data.message;
    const cancellationTerms = [
      {
        cancellation_fee: { percentage: "0" },
        fulfillment_state: { descriptor: { code: "RIDE_ASSIGNED" } },
        reason_required: true,
      },
      {
        cancellation_fee: { amount: { currency: "INR", value: "30" } },
        fulfillment_state: { descriptor: { code: "RIDE_ENROUTE_PICKUP" } },
        reason_required: true,
      },
      {
        cancellation_fee: { amount: { currency: "INR", value: "50" } },
        fulfillment_state: { descriptor: { code: "RIDE_ARRIVED_PICKUP" } },
        reason_required: true,
      },
      {
        cancellation_fee: { percentage: "100" },
        fulfillment_state: { descriptor: { code: "RIDE_STARTED" } },
        reason_required: true,
      },
    ];
    const autoPrice = this.faults.has("surge")
      ? {
          currency: "INR",
          value: "219",
          minimum_value: "204",
          maximum_value: "264",
        }
      : {
          currency: "INR",
          value: "146",
          minimum_value: "136",
          maximum_value: "176",
        };
    if (action === "search") {
      if (this.faults.has("out_of_range"))
        return nack("90201", "To & from location not serviceable");
      return reply({
        catalog: {
          descriptor: { name: "Replica Yatri" },
          providers: [
            {
              id: "P1",
              descriptor: { name: "Replica Yatri" },
              fulfillments: [
                {
                  id: "F1",
                  type: "DELIVERY",
                  vehicle: { category: "AUTO_RICKSHAW" },
                },
              ],
              items: [
                {
                  id: "I1",
                  descriptor: { code: "RIDE", name: "Auto Ride" },
                  fulfillment_ids: ["F1"],
                  price: autoPrice,
                  tags: this.faults.has("surge")
                    ? [
                        {
                          descriptor: { code: "FARE_POLICY" },
                          list: [
                            {
                              descriptor: { code: "NIGHT_CHARGE_MULTIPLIER" },
                              value: "1.5",
                            },
                          ],
                        },
                      ]
                    : [],
                  cancellation_terms: cancellationTerms,
                },
              ],
              payments: [{ collected_by: "BPP" }],
            },
          ],
        },
      });
    }
    if (action === "select" || action === "init") {
      if (this.faults.has("no_drivers"))
        return nack("90203", "Driver not assigned to the order");
      return reply({
        order: {
          provider: { id: "P1" },
          items: [
            {
              id: "I1",
              descriptor: { code: "RIDE", name: "Auto Ride" },
              price: autoPrice,
            },
          ],
          fulfillments: [
            {
              id: "F1",
              type: "DELIVERY",
              state: { descriptor: { code: "RIDE_CONFIRMED" } },
            },
          ],
          quote: {
            price: { currency: "INR", value: autoPrice.value },
            ttl: "PT2M",
          },
          cancellation_terms: cancellationTerms,
          payments: [
            {
              id: "PA1",
              collected_by: "BPP",
              type: "ON-FULFILLMENT",
              status: "NOT-PAID",
            },
          ],
        },
      });
    }
    if (action === "confirm") {
      const order = z
        .object({
          order: z.object({
            fulfillments: z.array(
              z.object({
                customer: z.object({
                  contact: z.object({ phone: z.string() }),
                  person: z.object({ name: z.string() }),
                }),
              })
            ),
          }),
        })
        .safeParse(message);
      if (!order.success) return nack("10000", "customer contact required");
      const existing = this.trips.find(
        (one) => one.productId === parsed.data.context.transaction_id
      );
      if (existing && !this.faults.has("duplicate_submit"))
        return reply(this.#ondcOrder(existing));
      const made: ReplicaTrip = {
        id: this.#id("O"),
        productId: parsed.data.context.transaction_id,
        fareMinor: Number(autoPrice.value) * 100,
        currency: "INR",
        stage: "searching",
        cancelledBy: null,
        riderPhoneSeen: true,
      };
      this.trips.push(made);
      if (this.faults.has("lost_answer"))
        return new Response("upstream timed out", { status: 504 });
      return reply(this.#ondcOrder(made));
    }
    const orderId = z.object({ order_id: z.string() }).safeParse(message);
    const trip = orderId.success
      ? this.trips.find((one) => one.id === orderId.data.order_id)
      : undefined;
    if (!trip) return nack("30004", "order not found");
    if (action === "status") return reply(this.#ondcOrder(trip));
    if (action === "track") {
      if (trip.stage === "searching")
        return nack("90203", "Driver not assigned to the order");
      return reply({
        tracking: {
          status: "active",
          url: `https://bpp.replica.invalid/track/${trip.id}`,
          location: { gps: "12.97, 77.59" },
        },
      });
    }
    if (action === "cancel") {
      const kind = z
        .object({
          descriptor: z.object({
            code: z.enum(["SOFT_CANCEL", "CONFIRM_CANCEL"]),
          }),
        })
        .safeParse(message);
      if (!kind.success) return nack("10000", "cancel kind required");
      if (
        this.faults.has("no_cancel") ||
        trip.stage === "ended" ||
        trip.stage === "cancelled"
      ) {
        return nack("30005", "cancellation not possible");
      }
      const fee = this.#cancelFeeMinor(
        trip,
        trip.stage === "arrived" ? 5000 : 3000
      );
      if (kind.data.descriptor.code === "SOFT_CANCEL") {
        return reply(
          this.#ondcOrder(trip, { status: "SOFT_CANCEL", feeMinor: fee })
        );
      }
      trip.stage = "cancelled";
      trip.cancelledBy = "rider";
      return reply(this.#ondcOrder(trip, { feeMinor: fee }));
    }
    return nack("10000", "unknown action");
  }

  #ondcOrder(
    trip: ReplicaTrip,
    extra: { status?: string; feeMinor?: number } = {}
  ) {
    const state: Record<ReplicaStage, string> = {
      searching: "RIDE_CONFIRMED",
      assigned: "RIDE_ASSIGNED",
      en_route: "RIDE_ENROUTE_PICKUP",
      arrived: "RIDE_ARRIVED_PICKUP",
      started: "RIDE_STARTED",
      ended: "RIDE_ENDED",
      cancelled: "RIDE_CANCELLED",
    };
    const assigned = trip.stage !== "searching";
    const final = this.faults.has("final_over")
      ? trip.fareMinor + 9000
      : trip.fareMinor;
    const breakup =
      extra.feeMinor !== undefined
        ? [
            {
              title: "CANCELLATION_CHARGES",
              price: { currency: "INR", value: String(extra.feeMinor / 100) },
            },
          ]
        : [
            {
              title: "BASE_FARE",
              price: {
                currency: "INR",
                value: String(
                  (trip.stage === "ended" ? final : trip.fareMinor) / 100
                ),
              },
            },
          ];
    return {
      order: {
        id: trip.id,
        status:
          extra.status ??
          (trip.stage === "ended"
            ? "COMPLETED"
            : trip.stage === "cancelled"
              ? "CANCELLED"
              : "ACTIVE"),
        provider: { id: "P1" },
        items: [{ id: "I1", descriptor: { code: "RIDE", name: "Auto Ride" } }],
        fulfillments: [
          {
            id: "F1",
            type: "DELIVERY",
            state: { descriptor: { code: state[trip.stage] } },
            agent: assigned
              ? { person: { name: "Ravi" }, contact: { phone: "0000000000" } }
              : undefined,
            vehicle: assigned
              ? {
                  category: "AUTO_RICKSHAW",
                  make: "Bajaj",
                  model: "RE",
                  registration: "KA-01-SM-0001",
                }
              : { category: "AUTO_RICKSHAW" },
            stops: [
              { type: "START", authorization: { type: "OTP", token: "4821" } },
              { type: "END" },
            ],
          },
        ],
        quote: {
          price: {
            currency: "INR",
            value: String(
              (trip.stage === "ended" ? final : trip.fareMinor) / 100
            ),
          },
          breakup,
        },
        cancellation:
          trip.stage === "cancelled"
            ? {
                cancelled_by:
                  trip.cancelledBy === "driver" ? "PROVIDER" : "CONSUMER",
              }
            : undefined,
      },
    };
  }
}
