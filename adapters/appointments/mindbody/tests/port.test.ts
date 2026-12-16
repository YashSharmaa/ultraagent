/**
 * Mindbody's Public API v6 against a fake in its own shapes, the sandbox's site -99: book, move
 * and cancel through the lifecycle, each proved by Mindbody's own record. Mindbody states no
 * cancellation window, so the person is told so before the yes. Made-up studio and person.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import {
  bookAppointment,
  cancelAppointment,
  changeAppointment,
  present,
} from "@core/appointments/lifecycle";
import { createMindbodyPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const client = {
  givenName: "Asha",
  familyName: "Rao",
  email: "asha@example.com",
  phone: "+15550100",
};

function fakeMindbody(lose = false) {
  const seen: {
    path: string;
    body: JsonValue | undefined;
    site: string | null;
  }[] = [];
  const appointments = new Map<number, JsonObject>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET"
        ? undefined
        : jsonValueSchema.parse(await request.json());
    seen.push({
      path: `${url.pathname}${url.search}`,
      body,
      site: request.headers.get("siteid"),
    });
    const path = url.pathname.replace("/public/v6", "");
    if (path === "/appointment/bookableitems") {
      return Response.json({
        Availabilities: ["2026-12-03T10:00:00", "2026-12-03T14:30:00"].map(
          (start) => ({
            StartDateTime: start,
            Staff: { Id: 12 },
            SessionType: { Id: 34 },
            Location: { Id: 1 },
          })
        ),
      });
    }
    if (path === "/client/addclient")
      return Response.json({ Client: { Id: "100015" } });
    if (path === "/appointment/addappointment") {
      const sent = z
        .object({
          StartDateTime: z.string(),
          LocationId: z.number(),
          StaffId: z.number(),
          SessionTypeId: z.number(),
        })
        .parse(body);
      const id = 70001 + appointments.size;
      const made: JsonObject = { Id: id, Status: "Booked", ...sent };
      appointments.set(id, made);
      if (lose) throw new TypeError("socket hang up");
      return Response.json({ Appointment: made });
    }
    if (path === "/appointment/updateappointment") {
      const sent = z
        .object({
          AppointmentId: z.number(),
          StartDateTime: z.string().optional(),
          Execute: z.string().optional(),
        })
        .parse(body);
      const found = appointments.get(sent.AppointmentId);
      if (!found)
        return Response.json({ Error: { Code: "NotFound" } }, { status: 404 });
      const next: JsonObject = { ...found };
      if (sent.StartDateTime) next.StartDateTime = sent.StartDateTime;
      if (sent.Execute === "cancel") next.Status = "Cancelled";
      appointments.set(sent.AppointmentId, next);
      return Response.json({ Appointment: next });
    }
    if (path === "/appointment/staffappointments") {
      const id = Number(url.searchParams.get("request.appointmentIds"));
      const found = appointments.get(id);
      return Response.json({ Appointments: found ? [found] : [] });
    }
    return Response.json({}, { status: 404 });
  };
  return { fetch, seen, appointments };
}

const portOn = (fake: ReturnType<typeof fakeMindbody>) =>
  createMindbodyPort({
    env: { MINDBODY_API_KEY: "test-key", MINDBODY_USER_TOKEN: "test-token" },
    fetch: fake.fetch,
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });

const ask = (at: string) => ({
  locationId: "-99:1",
  serviceId: "34",
  staffId: "12",
  at,
  placeName: "Sample Studio",
});

describe("Mindbody through the lifecycle", () => {
  it("books, moves and cancels on the sandbox site, each proved, with the unstated policy said", async () => {
    const fake = fakeMindbody();
    const port = portOn(fake);
    const slots = await port.availability(
      {
        locationId: "-99:1",
        serviceId: "34",
        from: "2026-12-03T09:00",
        to: "2026-12-03T18:00",
      },
      ctl
    );
    const [first, second] = slots;
    if (!first || !second) throw new Error("no slots");
    expect(first).toMatchObject({
      locationId: "-99:1",
      serviceId: "34",
      staffId: "12",
      at: "2026-12-03T10:00",
    });
    const shown = present(first, "Sample Studio");
    expect(shown.lines).toContain(
      "Its cancellation policy isn't stated, so I can't promise a free cancel."
    );

    const booked = await bookAppointment(
      {
        port,
        slot: first,
        approval: shown.approval,
        ask: ask(first.at),
        category: "wellness",
        client,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(booked).toMatchObject({ kind: "done", proof: { code: "70001" } });
    if (booked.kind !== "done") throw new Error("not booked");
    expect(fake.seen.every((one) => one.site === "-99")).toBe(true);
    expect(
      fake.seen.find((one) => one.path.includes("addappointment"))?.body
    ).toMatchObject({
      ClientId: "100015",
      LocationId: 1,
      SessionTypeId: 34,
      StaffId: 12,
      StartDateTime: "2026-12-03T10:00:00",
    });

    // An unstated policy is never called free: a move or cancel asks first, then goes on a yes.
    const now = Date.parse("2026-11-20T00:00:00Z");
    const moveApproval = present(second, "Sample Studio").approval;
    expect(
      await changeAppointment(
        {
          port,
          booking: booked.booking,
          to: second,
          approval: moveApproval,
          ask: ask(second.at),
          category: "wellness",
          client,
          idempotencyKey: "k2",
          now,
        },
        ctl
      )
    ).toMatchObject({ kind: "fee_needs_yes", verdict: { kind: "unknown" } });
    const free = {
      ...booked.booking,
      policy: { cancelBy: "2026-12-02T10:00:00-05:00" },
    };
    const moved = await changeAppointment(
      {
        port,
        booking: free,
        to: second,
        approval: moveApproval,
        ask: ask(second.at),
        category: "wellness",
        client,
        idempotencyKey: "k2",
        now,
      },
      ctl
    );
    expect(moved).toMatchObject({
      kind: "done",
      booking: { at: "2026-12-03T14:30" },
    });
    const cancelled = await cancelAppointment(
      {
        port,
        booking: { ...free, at: "2026-12-03T14:30" },
        idempotencyKey: "k3",
        now,
      },
      ctl
    );
    expect(cancelled).toMatchObject({
      kind: "done",
      booking: { status: "cancelled" },
    });
    expect(fake.seen.at(-1)?.body).toEqual({
      AppointmentId: 70001,
      Execute: "cancel",
      SendEmail: true,
    });
  });

  it("never re-sends a booking whose answer was lost, since Mindbody keeps no key: it is unclear", async () => {
    const fake = fakeMindbody(true);
    const port = portOn(fake);
    const [slot] = await port.availability(
      { locationId: "-99:1", from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
      ctl
    );
    if (!slot) throw new Error("no slot");
    const outcome = await bookAppointment(
      {
        port,
        slot,
        approval: present(slot, "Sample Studio").approval,
        ask: ask(slot.at),
        category: "wellness",
        client,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(outcome).toEqual({ kind: "unclear", reason: "answer_lost" });
    expect(
      fake.seen.filter((one) => one.path.includes("addappointment"))
    ).toHaveLength(1);
  });
});
