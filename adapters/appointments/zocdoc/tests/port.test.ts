/**
 * Zocdoc for Developers against a fake in its documented shapes: a sandbox booking, a reschedule
 * and a cancel, each read back and proved. Health data: only the fields Zocdoc's form requires go,
 * a visit reason by Zocdoc's own id, and never a note. Made-up practice and patient.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import { clientFor, reasonFor } from "@core/appointments/client";
import {
  bookAppointment,
  cancelAppointment,
  changeAppointment,
  present,
} from "@core/appointments/lifecycle";
import { createZocdocPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const given = {
  givenName: "Asha",
  familyName: "Rao",
  email: "asha@example.com",
  phone: "+1 (555) 201-0100",
  bornOn: "1990-01-01",
  sexAtBirth: "female" as const,
  address: {
    line1: "1 Sample Street",
    city: "Austin",
    region: "TX",
    postcode: "78701",
  },
  insurance: { memberId: "M-000" },
};
const location = "pr_abc|lo_def";

function fakeZocdoc() {
  const seen: {
    method: string;
    path: string;
    body: JsonValue | undefined;
    host: string;
  }[] = [];
  const appointments = new Map<string, JsonObject>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET"
        ? undefined
        : jsonValueSchema.parse(await request.json());
    seen.push({
      method: request.method,
      path: url.pathname,
      body,
      host: url.host,
    });
    if (url.pathname === "/v1/provider_locations/availability") {
      return Response.json({
        data: [
          {
            provider_location_id: location,
            availability: [
              { start_time: "2026-12-03T10:00:00-06:00" },
              { start_time: "2026-12-03T14:30:00-06:00" },
              { start_time: "2026-12-09T09:00:00-06:00" },
            ],
          },
        ],
      });
    }
    if (url.pathname === "/v1/appointments" && request.method === "POST") {
      const sent = z
        .object({
          data: z.object({
            start_time: z.string(),
            visit_reason_id: z.string(),
            provider_location_id: z.string(),
          }),
        })
        .parse(body);
      const id = `apt_${String(9001 + appointments.size)}`;
      appointments.set(id, {
        appointment_id: id,
        appointment_status: "confirmed",
        start_time: sent.data.start_time,
        provider_location_id: sent.data.provider_location_id,
        visit_reason_id: sent.data.visit_reason_id,
      });
      return Response.json({ data: { appointment_id: id } }, { status: 201 });
    }
    if (url.pathname === "/v1/appointments/reschedule") {
      const sent = z
        .object({ appointment_id: z.string(), start_time: z.string() })
        .parse(body);
      const found = appointments.get(sent.appointment_id);
      if (!found) return Response.json({}, { status: 404 });
      appointments.set(sent.appointment_id, {
        ...found,
        start_time: sent.start_time,
        appointment_status: "rescheduled",
      });
      return Response.json({ data: { appointment_id: sent.appointment_id } });
    }
    if (url.pathname === "/v1/appointments/cancel") {
      const sent = z.object({ appointment_id: z.string() }).parse(body);
      const found = appointments.get(sent.appointment_id);
      if (!found) return Response.json({}, { status: 404 });
      appointments.set(sent.appointment_id, {
        ...found,
        appointment_status: "cancelled",
      });
      return Response.json({ data: { appointment_id: sent.appointment_id } });
    }
    const one = /^\/v1\/appointments\/([^/]+)$/u.exec(url.pathname)?.[1];
    if (one) {
      const found = appointments.get(one);
      return found
        ? Response.json({ data: found })
        : Response.json({}, { status: 404 });
    }
    return Response.json({}, { status: 404 });
  };
  return { fetch, seen };
}

const ask = (at: string) => ({
  locationId: location,
  serviceId: "vr_75",
  at,
  placeName: "Sample Family Practice",
});

describe("Zocdoc through the lifecycle", () => {
  it("books in the sandbox with only what Zocdoc requires, moves and cancels, each read back and proved", async () => {
    const fake = fakeZocdoc();
    const port = createZocdocPort({
      env: { ZOCDOC_ACCESS_TOKEN: "test-token" },
      fetch: fake.fetch,
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    const slots = await port.availability(
      {
        locationId: location,
        serviceId: "vr_75",
        from: "2026-12-03T08:00",
        to: "2026-12-03T18:00",
      },
      ctl
    );
    expect(slots.map((slot) => slot.at)).toEqual([
      "2026-12-03T10:00",
      "2026-12-03T14:30",
    ]);
    const [first, second] = slots;
    if (!first || !second) throw new Error("no slots");

    const picked = clientFor(
      {
        required: ["email", "phone", "bornOn", "sexAtBirth", "address"],
        optional: ["insurance"],
      },
      given
    );
    if (picked.kind !== "ready") throw new Error("not ready");
    expect(picked.client.insurance).toBeUndefined();
    const reason = reasonFor(
      "health",
      ["vr_75", "vr_76"],
      "vr_75",
      "I have a sore throat"
    );
    expect(reason).toEqual({ kind: "ok", reasonId: "vr_75" });

    const shown = present(first, "Sample Family Practice");
    const booked = await bookAppointment(
      {
        port,
        slot: first,
        approval: shown.approval,
        ask: ask(first.at),
        category: "health",
        client: picked.client,
        reasonId: "vr_75",
        note: "I have a sore throat",
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(booked).toMatchObject({ kind: "done", proof: { code: "apt_9001" } });
    if (booked.kind !== "done") throw new Error("not booked");
    const sent = fake.seen.find(
      (one) => one.path === "/v1/appointments" && one.method === "POST"
    );
    expect(sent?.host).toBe("api-developer-sandbox.zocdoc.com");
    expect(sent?.body).toEqual({
      appointment_type: "providers",
      data: {
        start_time: "2026-12-03T10:00:00-06:00",
        visit_reason_id: "vr_75",
        provider_location_id: location,
        patient_type: "new",
        patient: {
          first_name: "Asha",
          last_name: "Rao",
          date_of_birth: "1990-01-01",
          sex_at_birth: "female",
          phone_number: "5552010100",
          email_address: "asha@example.com",
          patient_address: {
            address1: "1 Sample Street",
            city: "Austin",
            state: "TX",
            zip_code: "78701",
          },
        },
      },
    });
    expect(JSON.stringify(sent?.body)).not.toContain("throat");

    const now = Date.parse("2026-11-20T00:00:00Z");
    const free = {
      ...booked.booking,
      policy: { cancelBy: "2026-12-02T10:00:00-06:00" },
    };
    const moved = await changeAppointment(
      {
        port,
        booking: free,
        to: second,
        approval: present(second, "Sample Family Practice").approval,
        ask: ask(second.at),
        category: "health",
        client: picked.client,
        reasonId: "vr_75",
        idempotencyKey: "k2",
        now,
      },
      ctl
    );
    expect(moved).toMatchObject({
      kind: "done",
      booking: { at: "2026-12-03T14:30" },
      proof: { code: "apt_9001" },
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
  });

  it("refuses a health reason that is not on the provider's list, and a form with a detail missing", () => {
    expect(reasonFor("health", ["vr_75"], "chest pain", undefined)).toEqual({
      kind: "refused",
      why: "reason_not_listed",
    });
    expect(
      clientFor({ required: ["bornOn"] }, { givenName: "A", familyName: "B" })
    ).toEqual({ kind: "ask", missing: ["bornOn"] });
  });
});
