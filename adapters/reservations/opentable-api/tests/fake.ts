/**
 * A fake of OpenTable's partner booking interface, as its reference describes it: a token, the
 * availability, a slot lock, and the reservation made, read, moved and cancelled by its number.
 * It keeps its own book, so a test counts exactly what was made, and takes faults: a slot taken
 * between the lock and the reservation, a deposit, and an answer lost after the booking was made.
 */
import type { JsonValue } from "@core/control-plane/types";
import { z } from "zod";

const bodySchema = z.looseObject({
  date_time: z.string().optional(),
  party_size: z.number().optional(),
  reservation_token: z.string().optional(),
  first_name: z.string().optional(),
});

const json = (body: JsonValue, status = 200) => Response.json(body, { status });
export interface FakeTable {
  confirmation: string;
  rid: string;
  at: string;
  party: number;
  status: "Confirmed" | "Cancelled";
  first: string;
}

export function fakeOpenTable(
  options: {
    readonly open: readonly string[];
    readonly deposit?: number;
    readonly faults?: Set<string>;
  } = { open: [] }
) {
  const tables: FakeTable[] = [];
  const locks = new Map<string, { at: string; party: number; rid: string }>();
  const faults = options.faults ?? new Set<string>();
  let serial = 0;
  const seen: { method: string; path: string }[] = [];

  const taken = (rid: string, at: string) =>
    tables.some(
      (one) => one.rid === rid && one.at === at && one.status === "Confirmed"
    );

  async function handle(request: Request): Promise<Response> {
    const address = new URL(request.url);
    const method = request.method;
    const text = await request.text();
    seen.push({ method, path: address.pathname });
    if (address.host === "oauth.opentable.com") {
      if (!(request.headers.get("authorization") ?? "").startsWith("Basic "))
        return json({ error: "unauthorized" }, 401);
      return json({
        access_token: "fake-bearer",
        expires_in: 3600,
        token_type: "bearer",
      });
    }
    if (request.headers.get("authorization") !== "Bearer fake-bearer")
      return json({ error: "unauthorized" }, 401);
    const body = bodySchema.parse(text === "" ? {} : JSON.parse(text));
    let match = /^\/v2\/availability\/([^/]+)$/u.exec(address.pathname);
    if (match && method === "GET") {
      const rid = match[1] ?? "";
      const start = address.searchParams.get("start_date_time") ?? "";
      const party = Number(address.searchParams.get("party_size"));
      const day = start.slice(0, 10);
      return json({
        rid,
        times_available: options.open
          .map((clock) => `${day}T${clock}`)
          .filter((at) => !taken(rid, at))
          .map((at) => ({
            date_time: at,
            party_size: party,
            deposit:
              options.deposit === undefined
                ? null
                : { amount: options.deposit, currency: "USD" },
            cancellation_cutoff: `${day}T12:00:00-05:00`,
          })),
      });
    }
    match = /^\/v2\/booking\/([^/]+)\/slot_locks$/u.exec(address.pathname);
    if (match && method === "POST") {
      const rid = match[1] ?? "";
      const at = String(body.date_time);
      if (taken(rid, at)) return json({ error: "slot unavailable" }, 409);
      const token = `lock-${String(locks.size + 1)}`;
      locks.set(token, { at, party: Number(body.party_size), rid });
      return json({
        reservation_token: token,
        expires_at: "2026-11-20T00:05:00Z",
      });
    }
    match = /^\/v2\/booking\/([^/]+)\/reservations$/u.exec(address.pathname);
    if (match && method === "POST") {
      const lock = locks.get(String(body.reservation_token));
      if (!lock) return json({ error: "no lock" }, 422);
      if (faults.delete("taken_after_lock") || taken(lock.rid, lock.at))
        return json({ error: "slot unavailable" }, 409);
      serial += 1;
      const table: FakeTable = {
        confirmation: String(2_000_000 + serial),
        rid: lock.rid,
        at: lock.at,
        party: lock.party,
        status: "Confirmed",
        first: String(body.first_name),
      };
      tables.push(table);
      if (faults.delete("answer_lost")) throw new TypeError("fetch failed");
      return json(view(table), 201);
    }
    match = /^\/v2\/booking\/([^/]+)\/reservations\/([^/]+)$/u.exec(
      address.pathname
    );
    if (match) {
      const table = tables.find((one) => one.confirmation === match[2]);
      if (!table) return json({ error: "not found" }, 404);
      if (method === "GET") return json(view(table));
      if (method === "DELETE") {
        if (table.status === "Cancelled")
          return json({ error: "already cancelled" }, 409);
        table.status = "Cancelled";
        return json(view(table));
      }
      if (method === "PUT") {
        const lock = locks.get(String(body.reservation_token));
        if (!lock) return json({ error: "no lock" }, 422);
        table.at = lock.at;
        table.party = lock.party;
        return json(view(table));
      }
    }
    return json({ error: "no such route" }, 404);
  }

  function view(table: FakeTable) {
    return {
      confirmation_number: table.confirmation,
      rid: table.rid,
      date_time: table.at,
      party_size: table.party,
      status: table.status,
      manage_reservation_url: `https://www.opentable.com/book/view?confnumber=${table.confirmation}`,
      deposit:
        options.deposit === undefined
          ? null
          : { amount: options.deposit, currency: "USD" },
    };
  }

  const fakeFetch: typeof fetch = (input, init) =>
    handle(new Request(input, init));
  return {
    tables,
    seen,
    fetch: fakeFetch,
  };
}
