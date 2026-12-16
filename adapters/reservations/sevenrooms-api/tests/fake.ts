/**
 * A fake of SevenRooms' partner interface as integrators describe its 2_4 version: a token, a
 * venue's availability by shift, a booking against an access rule, and the reservation read,
 * moved and cancelled by its id.
 */
import type { JsonValue } from "@core/control-plane/types";
/** A reservation as SevenRooms' answer carries it. */
const view = (one: FakeSevenRoomsReservation): JsonValue => ({
  id: one.id,
  reference_code: one.reference_code,
  venue_id: one.venue_id,
  date: one.date,
  arrival_time: one.arrival_time,
  max_guests: one.max_guests,
  status: one.status,
});

const json = (body: JsonValue, status = 200) => Response.json(body, { status });
interface FakeSevenRoomsReservation {
  id: string;
  reference_code: string;
  venue_id: string;
  date: string;
  arrival_time: string;
  max_guests: number;
  status: "CONFIRMED" | "CANCELED";
}

export function fakeSevenRooms(options: {
  readonly open: readonly string[];
  readonly faults?: Set<string>;
  readonly cost?: number;
}) {
  const reservations: FakeSevenRoomsReservation[] = [];
  const faults = options.faults ?? new Set<string>();
  let serial = 0;
  const taken = (venue: string, date: string, time: string) =>
    reservations.some(
      (one) =>
        one.venue_id === venue &&
        one.date === date &&
        one.arrival_time === time &&
        one.status === "CONFIRMED"
    );

  async function handle(request: Request): Promise<Response> {
    const address = new URL(request.url);
    const method = request.method;
    const text = await request.text();
    const path = address.pathname.replace(/^\/2_4/u, "");
    const form = new URLSearchParams(text);
    if (path === "/auth")
      return form.get("client_id")
        ? json({ status: 200, data: { token: "seven-token" } })
        : json({}, 401);
    if (request.headers.get("authorization") !== "seven-token")
      return json({}, 401);
    let match = /^\/venues\/([^/]+)\/availability$/u.exec(path);
    if (match && method === "GET") {
      const venue = match[1] ?? "";
      const date = address.searchParams.get("date") ?? "";
      return json({
        status: 200,
        data: {
          availability: [
            {
              shift_persistent_id: "dinner",
              times: options.open
                .filter((clock) => !taken(venue, date, clock))
                .map((clock) => ({
                  time_iso: `${date} ${clock}:00`,
                  access_persistent_id: `access-${clock}`,
                  type: "book",
                  cost: options.cost ?? null,
                  currency_code: "USD",
                })),
            },
          ],
        },
      });
    }
    match = /^\/venues\/([^/]+)\/book$/u.exec(path);
    if (match && method === "PUT") {
      const venue = match[1] ?? "";
      const date = form.get("date") ?? "";
      const time = form.get("time") ?? "";
      if (!form.get("access_persistent_id"))
        return json({ msg: "access rule required" }, 400);
      if (faults.delete("taken_after_lock") || taken(venue, date, time))
        return json({ msg: "time no longer available" }, 400);
      serial += 1;
      const made: FakeSevenRoomsReservation = {
        id: `sr${String(500 + serial)}`,
        reference_code: `SR-${String(77_000 + serial)}`,
        venue_id: venue,
        date,
        arrival_time: time,
        max_guests: Number(form.get("party_size")),
        status: "CONFIRMED",
      };
      reservations.push(made);
      if (faults.delete("answer_lost")) throw new TypeError("fetch failed");
      return json({ status: 200, data: view(made) });
    }
    match = /^\/reservations\/([^/]+)(\/cancel)?$/u.exec(path);
    if (match) {
      const one = reservations.find(
        (reservation) => reservation.id === match[1]
      );
      if (!one) return json({}, 404);
      if (match[2]) {
        if (one.status === "CANCELED")
          return json({ msg: "already cancelled" }, 400);
        one.status = "CANCELED";
        return json({ status: 200, data: view(one) });
      }
      if (method === "GET") return json({ status: 200, data: view(one) });
      if (method === "PUT") {
        const date = form.get("date") ?? one.date;
        const time = form.get("arrival_time") ?? one.arrival_time;
        if (taken(one.venue_id, date, time))
          return json({ msg: "time no longer available" }, 400);
        one.date = date;
        one.arrival_time = time;
        one.max_guests = Number(form.get("party_size") ?? one.max_guests);
        return json({ status: 200, data: view(one) });
      }
    }
    return json({}, 404);
  }

  const fakeFetch: typeof fetch = (input, init) =>
    handle(new Request(input, init));
  return {
    reservations,
    fetch: fakeFetch,
  };
}
