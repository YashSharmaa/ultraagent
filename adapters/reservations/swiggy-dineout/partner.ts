/**
 * Swiggy's own Dineout MCP server (decision RSV4), from Swiggy's builder reference
 * (mcp.swiggy.com/builders, read 2026-11-14): slots, a free booking in one step, and a booking's
 * status, all as the person themselves through their own Swiggy sign-in (OAuth 2.1 with PKCE).
 * The token is theirs and comes from the connector for each call, never from the environment.
 *
 * What Swiggy does not offer, this does not pretend to: a paid prebook deal goes through a cart
 * and UPI, which is the payments builder's rail, so it is refused here and the person finishes it
 * in the Swiggy app; there is no change tool and no cancel tool for us, so both are refused with
 * the app as the way, which the lifecycle tells them.
 *
 * A venue id is Swiggy's restaurant id with the person's point after `@`, as `rest_42@12.97,77.59`,
 * since every Dineout tool asks for a latitude and a longitude. Slot times are India's clock.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  PartnerRefusedError,
  type BookingPartnerPort,
  type PartnerBooking,
  type PartnerBookingStatus,
  type PartnerSlot,
} from "@core/ports/booking-partner";

const endpoint = "https://mcp.swiggy.com/dineout";
const protocolVersion = "2025-06-18";
const limitMs = 10_000;
/** India's clock, which has no daylight saving. */
const istMs = (5 * 60 + 30) * 60 * 1000;
export const swiggyAppLink = "https://www.swiggy.com/dineout";

export interface SwiggyDineoutDeps {
  readonly fetch: typeof fetch;
  /** The person's own Swiggy access token, from the connector. Throws when they have none. */
  readonly token: (ctl: Ctl) => Promise<string>;
}

const slotsSchema = z.looseObject({
  slots: z.array(
    z.looseObject({
      slotId: z.number(),
      reservationTime: z.number(),
      availableInventory: z.number().optional(),
      deals: z
        .array(
          z.looseObject({
            itemId: z.string(),
            soldOut: z.boolean().optional(),
            isFree: z.boolean().optional(),
            bookingPrice: z.number().optional(),
            title: z.string().optional(),
          })
        )
        .optional(),
    })
  ),
});

const bookedSchema = z.looseObject({
  orderId: z.union([z.string(), z.number()]).transform(String),
  status: z.string().optional(),
  reservationDate: z.string().optional(),
  // An epoch is read on India's clock; words are read by `clockOf`.
  reservationTime: z
    .union([
      z.number().transform((epoch) => istLocal(epoch).slice(11, 16)),
      z.string(),
    ])
    .optional(),
  guestCount: z.number().optional(),
});

const rpcSchema = z.looseObject({
  result: z
    .looseObject({
      isError: z.boolean().optional(),
      structuredContent: z.looseObject({ data: z.unknown() }).optional(),
      content: z
        .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
        .optional(),
    })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
});

/** Local YYYY-MM-DDTHH:MM on India's clock, from epoch seconds or milliseconds. */
export function istLocal(epoch: number) {
  const ms = epoch < 1e12 ? epoch * 1000 : epoch;
  return new Date(ms + istMs).toISOString().slice(0, 16);
}

const minutesOf = (local: string) =>
  Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

/** "7:30 PM" or "19:30", as Swiggy may write a reservation's time. */
function clockOf(value: string | undefined) {
  if (value === undefined) return undefined;
  const twelve = /^(\d{1,2}):(\d{2})\s*([AP]M)$/iu.exec(value.trim());
  if (twelve?.[1] && twelve[2] && twelve[3]) {
    const hour =
      (Number(twelve[1]) % 12) + (twelve[3].toUpperCase() === "PM" ? 12 : 0);
    return `${String(hour).padStart(2, "0")}:${twelve[2]}`;
  }
  const plain = /^(\d{2}):(\d{2})/u.exec(value.trim());
  return plain ? `${plain[1] ?? ""}:${plain[2] ?? ""}` : undefined;
}

function statusOf(words: string | undefined): PartnerBookingStatus {
  const said = (words ?? "").toLowerCase();
  if (/cancel/u.test(said)) return "cancelled";
  if (/fail|reject|declin/u.test(said)) return "refused";
  if (/confirm|complete|booked|success/u.test(said)) return "confirmed";
  return "pending";
}

function venueOf(venueId: string) {
  const match = /^([^@]+)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/u.exec(venueId);
  if (!match?.[1]) {
    throw new PartnerRefusedError(
      "not_found",
      "A Dineout place needs its id and a point."
    );
  }
  return {
    restaurantId: match[1],
    latitude: Number(match[2]),
    longitude: Number(match[3]),
  };
}

/** A slot's token: what `book_table` needs, copied exactly from the slot and its deal. */
const slotTokenSchema = z.strictObject({
  slotId: z.number(),
  itemId: z.string(),
  reservationTime: z.number(),
});
type SlotToken = z.infer<typeof slotTokenSchema>;

/** One JSON-RPC message we send: a request with an id, or a notification without one. */
interface RpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: number;
  readonly method: string;
  readonly params?:
    | {
        readonly protocolVersion: string;
        readonly capabilities: Readonly<Record<string, never>>;
        readonly clientInfo: {
          readonly name: string;
          readonly version: string;
        };
      }
    | { readonly name: string; readonly arguments: ToolArgs };
}

/** The arguments a Dineout tool takes. */
type ToolArgs = Readonly<Record<string, string | number>>;

function slotTokenOf(token: string | undefined) {
  try {
    return slotTokenSchema.parse(JSON.parse(token ?? ""));
  } catch {
    throw new PartnerRefusedError(
      "slot_gone",
      "That Dineout slot has no token."
    );
  }
}

function bookingOf(
  read: z.infer<typeof bookedSchema>,
  venueId: string,
  fallback: { readonly at: string; readonly partySize: number }
): PartnerBooking {
  const day = /^\d{4}-\d{2}-\d{2}$/u.test(read.reservationDate ?? "")
    ? read.reservationDate
    : undefined;
  const clock = clockOf(read.reservationTime);
  return {
    bookingId: read.orderId,
    confirmationCode: read.orderId,
    venueId,
    at: day && clock ? `${day}T${clock}` : fallback.at,
    partySize: read.guestCount ?? fallback.partySize,
    status: statusOf(read.status),
    policy: {},
    manageLink: swiggyAppLink,
  };
}

export function createSwiggyDineoutPartner(
  deps: SwiggyDineoutDeps
): BookingPartnerPort {
  async function post(
    body: RpcMessage,
    headers: Readonly<Record<string, string>>,
    ctl: Ctl
  ) {
    return deps
      .fetch(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-protocol-version": protocolVersion,
          ...headers,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "reservations.unreachable",
          "Swiggy did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
  }

  /** One JSON-RPC answer, from a JSON body or the last data line of an event stream. */
  async function answerOf(response: Response) {
    const text = await response.text();
    const type = response.headers.get("content-type") ?? "";
    const json = type.includes("text/event-stream")
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .at(-1)
      : text;
    try {
      return rpcSchema.parse(JSON.parse(json ?? ""));
    } catch {
      throw new PortError(
        "reservations.unreadable",
        "Swiggy's answer was unreadable."
      );
    }
  }

  /** A session per call: initialize, say so, then one tool. Nothing is kept between calls. */
  /** One tool, its answer read at the boundary by the schema the caller expects. */
  async function tool<T>(
    name: string,
    args: ToolArgs,
    ctl: Ctl,
    schema: z.ZodType<T>
  ) {
    const token = await deps.token(ctl);
    const auth = { authorization: `Bearer ${token}` };
    const opened = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "agent", version: "1" },
        },
      },
      auth,
      ctl
    );
    if (opened.status === 401 || opened.status === 403) {
      throw new PortError(
        "reservations.signed_out",
        "Their Swiggy sign-in has lapsed.",
        {
          retryable: false,
        }
      );
    }
    if (!opened.ok) {
      throw new PortError(
        "reservations.status",
        `Swiggy answered ${String(opened.status)}.`,
        {
          retryable: opened.status >= 500,
        }
      );
    }
    await answerOf(opened);
    const session = opened.headers.get("mcp-session-id");
    const withSession = session ? { ...auth, "mcp-session-id": session } : auth;
    await post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      withSession,
      ctl
    );
    const called = await post(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name, arguments: args },
      },
      withSession,
      ctl
    );
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    if (!called.ok) {
      throw new PortError(
        "reservations.status",
        `Swiggy answered ${String(called.status)}.`,
        {
          retryable: called.status >= 500,
        }
      );
    }
    const answer = await answerOf(called);
    if (answer.error) {
      throw new PortError(
        "reservations.tool_error",
        "Swiggy refused the call."
      );
    }
    const words = (answer.result?.content ?? [])
      .map((part) => part.text ?? "")
      .join(" ");
    if (answer.result?.isError) {
      if (
        /sold out|not available|unavailable|no longer|slot.*(?:full|gone)/iu.test(
          words
        )
      ) {
        throw new PartnerRefusedError(
          "slot_gone",
          "Swiggy says that slot is gone."
        );
      }
      throw new PortError("reservations.tool_error", "Swiggy's tool said no.");
    }
    const read = schema.safeParse(answer.result?.structuredContent?.data);
    if (!read.success) {
      throw new PortError(
        "reservations.unreadable",
        "Swiggy's answer was unreadable."
      );
    }
    return read.data;
  }

  return {
    partner: "swiggy-dineout",
    supplier: "Swiggy Dineout",
    can: {
      availability: true,
      book: true,
      change: false,
      cancel: false,
      lookup: true,
      idempotentBook: false,
    },

    async availability(query, ctl) {
      const venue = venueOf(query.venueId);
      const read = await tool(
        "get_available_slots",
        {
          restaurantId: venue.restaurantId,
          date: query.at.slice(0, 10),
          latitude: venue.latitude,
          longitude: venue.longitude,
        },
        ctl,
        slotsSchema
      );
      const wanted = minutesOf(query.at);
      return read.slots.flatMap((slot) => {
        const at = istLocal(slot.reservationTime);
        if (
          at.slice(0, 10) !== query.at.slice(0, 10) ||
          Math.abs(minutesOf(at) - wanted) > query.windowMinutes ||
          slot.availableInventory === 0
        ) {
          return [];
        }
        return (slot.deals ?? []).flatMap((deal): PartnerSlot[] => {
          if (deal.soldOut) return [];
          const price = deal.bookingPrice ?? 0;
          const paid = price > 0 || deal.isFree === false;
          const token: SlotToken = {
            slotId: slot.slotId,
            itemId: deal.itemId,
            reservationTime: slot.reservationTime,
          };
          return [
            {
              venueId: query.venueId,
              at,
              partySize: query.partySize,
              token: JSON.stringify(token),
              kind: deal.title,
              policy: paid
                ? {
                    deposit: {
                      amountMinor: Math.round(price * 100),
                      currency: "INR",
                    },
                    terms: "a paid prebook deal, paid by UPI in the Swiggy app",
                  }
                : {},
            },
          ];
        });
      });
    },

    async book(request, ctl) {
      const { slot } = request;
      if (slot.policy.deposit) {
        throw new PartnerRefusedError(
          "not_allowed",
          "A paid Dineout deal is paid in the Swiggy app."
        );
      }
      const token = slotTokenOf(slot.token);
      if (istLocal(token.reservationTime) !== slot.at) {
        throw new PartnerRefusedError(
          "slot_gone",
          "That Dineout slot is for another time."
        );
      }
      const venue = venueOf(slot.venueId);
      const data = await tool(
        "book_table",
        {
          restaurantId: venue.restaurantId,
          slotId: token.slotId,
          itemId: token.itemId,
          reservationTime: token.reservationTime,
          guestCount: slot.partySize,
          latitude: venue.latitude,
          longitude: venue.longitude,
          paymentMethod: "Cash",
        },
        ctl,
        bookedSchema
      );
      return bookingOf(data, slot.venueId, slot);
    },

    async lookup(bookingId, venueId, ctl) {
      const data = await tool(
        "get_booking_status",
        { orderId: bookingId },
        ctl,
        bookedSchema.optional()
      );
      return data === undefined
        ? null
        : bookingOf(data, venueId, { at: "", partySize: 0 });
    },

    change() {
      return Promise.reject(
        new PartnerRefusedError(
          "not_allowed",
          "Swiggy moves a Dineout booking only in its app."
        )
      );
    },

    cancel() {
      return Promise.reject(
        new PartnerRefusedError(
          "not_allowed",
          "Swiggy cancels a Dineout booking only in its app."
        )
      );
    },
  };
}
