/**
 * A fake of the Resy paths a partner key reaches: find, details, book, cancel and the account's
 * reservations. A cancel marks the booking cancelled, as Resy's own clients show it.
 */
import type { JsonValue } from "@core/control-plane/types";
const json = (body: JsonValue, status = 200) => Response.json(body, { status });
interface FakeResy {
  resy_token: string;
  reservation_id: number;
  venue: string;
  day: string;
  time_slot: string;
  num_seats: number;
  cancelled: boolean;
}

export function fakeResy(options: {
  readonly open: readonly string[];
  readonly faults?: Set<string>;
  readonly deposit?: number;
}) {
  const held: FakeResy[] = [];
  const faults = options.faults ?? new Set<string>();
  const tokens = new Map<
    string,
    { venue: string; day: string; time: string; party: number }
  >();
  let serial = 0;
  const taken = (venue: string, day: string, time: string) =>
    held.some(
      (one) =>
        one.venue === venue &&
        one.day === day &&
        one.time_slot.startsWith(time) &&
        !one.cancelled
    );

  async function handle(request: Request): Promise<Response> {
    const address = new URL(request.url);
    const text = await request.text();
    const head = request.headers;
    if (
      !/^ResyAPI api_key="[^"]+"$/u.test(head.get("authorization") ?? "") ||
      !head.get("x-resy-auth-token")
    )
      return json({}, 419);
    const form = new URLSearchParams(text);
    switch (address.pathname) {
      case "/4/find": {
        const venue = address.searchParams.get("venue_id") ?? "";
        const day = address.searchParams.get("day") ?? "";
        const party = address.searchParams.get("party_size") ?? "";
        const slots = options.open
          .filter((time) => !taken(venue, day, time))
          .map((time) => {
            const token = `rgs://resy/${venue}/${day}/${time}/${party}`;
            tokens.set(token, { venue, day, time, party: Number(party) });
            return {
              config: { token, type: "Dining Room" },
              date: { start: `${day} ${time}:00` },
            };
          });
        return json({ results: { venues: [{ slots }] } });
      }
      case "/3/details": {
        const slot = tokens.get(address.searchParams.get("config_id") ?? "");
        if (!slot) return json({}, 404);
        return json({
          book_token: {
            value: `book:${address.searchParams.get("config_id") ?? ""}`,
          },
          payment: { deposit_fee: options.deposit ?? null },
        });
      }
      case "/3/book": {
        const slot = tokens.get(
          (form.get("book_token") ?? "").replace(/^book:/u, "")
        );
        if (!slot) return json({}, 412);
        if (
          faults.delete("taken_after_lock") ||
          taken(slot.venue, slot.day, slot.time)
        )
          return json({ message: "no longer available" }, 412);
        serial += 1;
        const made: FakeResy = {
          resy_token: `rt-${String(serial)}`,
          reservation_id: 880_000 + serial,
          venue: slot.venue,
          day: slot.day,
          time_slot: `${slot.time}:00`,
          num_seats: slot.party,
          cancelled: false,
        };
        held.push(made);
        if (faults.delete("answer_lost")) throw new TypeError("fetch failed");
        return json({
          resy_token: made.resy_token,
          reservation_id: made.reservation_id,
        });
      }
      case "/3/cancel": {
        const one = held.find(
          (reservation) => reservation.resy_token === form.get("resy_token")
        );
        if (!one) return json({}, 404);
        one.cancelled = true;
        return json({ payment: { transaction: { refund: 1 } } });
      }
      case "/3/user/reservations": {
        const token = address.searchParams.get("resy_token");
        return json({
          reservations: held
            .filter((one) => token === null || one.resy_token === token)
            .map((one) => ({
              resy_token: one.resy_token,
              reservation_id: one.reservation_id,
              day: one.day,
              time_slot: one.time_slot,
              num_seats: one.num_seats,
              cancelled: one.cancelled,
              venue: { id: one.venue },
              cancellation: {
                date_refund_cut_off: `${one.day}T12:00:00Z`,
                fee: null,
              },
            })),
        });
      }
      default:
        return json({}, 404);
    }
  }

  const fakeFetch: typeof fetch = (input, init) =>
    handle(new Request(input, init));
  return {
    held,
    fetch: fakeFetch,
  };
}
