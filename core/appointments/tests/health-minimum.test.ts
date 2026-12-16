/**
 * Decision MKV2, found by the market-coverage verifier: the appointment lifecycle forwarded every
 * field of the client it was given, and a free-text note, to any provider whatever the booking was
 * for. `clientFor` and `reasonFor` existed and nothing on the booking path called them, so a health
 * booking on Square or Mindbody (a physio, a clinic) sent the person's symptoms as a note, and a date
 * of birth or an insurance number given for another booking went with it. The lifecycle now sends
 * only what the provider's own form takes, and on a health booking only the required fields, the
 * ones the person chose to give, and no note. Made-up person and place.
 */
import { describe, expect, it } from "vitest";
import type {
  AppointmentBookRequest,
  AppointmentClient,
  AppointmentPartnerPort,
  AppointmentSlot,
  ClientNeeds,
} from "@core/ports/booking/appointments";
import type { Ctl } from "@core/ports/common";
import { bookAppointment, changeAppointment, present } from "../lifecycle";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const given: AppointmentClient = {
  givenName: "Asha",
  familyName: "Rao",
  email: "asha@example.com",
  phone: "+15550100",
  bornOn: "1990-01-01",
  sexAtBirth: "female",
  address: {
    line1: "1 Sample Street",
    city: "Austin",
    region: "TX",
    postcode: "78701",
  },
  insurance: { planId: "plan-1", memberId: "MEMBER-777" },
};

const slot = (at: string): AppointmentSlot => ({
  locationId: "L1",
  serviceId: "S1",
  at,
  policy: {},
});

function fakePort(needs: ClientNeeds, canChange = true) {
  const sent: AppointmentBookRequest[] = [];
  const port: AppointmentPartnerPort = {
    partner: "fake",
    supplier: "Fake",
    can: {
      availability: true,
      book: true,
      change: canChange,
      cancel: true,
      lookup: false,
      idempotentBook: false,
    },
    needs,
    availability: () => Promise.resolve([]),
    book: (request) => {
      sent.push(request);
      return Promise.resolve({
        bookingId: `b${String(sent.length)}`,
        confirmationCode: `CODE${String(sent.length)}1`,
        locationId: request.slot.locationId,
        serviceId: request.slot.serviceId,
        at: request.slot.at,
        status: "confirmed",
        policy: { cancelBy: "2026-12-01T00:00:00Z" },
      });
    },
    lookup: () => Promise.resolve(null),
    change: () => Promise.reject(new Error("not here")),
    cancel: (request) =>
      Promise.resolve({ ...request.booking, status: "cancelled" }),
  };
  return { port, sent };
}

const ask = (at: string) => ({
  locationId: "L1",
  serviceId: "S1",
  at,
  placeName: "Sample Physio",
});

function book(
  port: AppointmentPartnerPort,
  category: "health" | "beauty",
  extra: {
    chosen?: ("insurance" | "phone" | "email")[];
    client?: AppointmentClient;
  } = {}
) {
  const at = "2026-12-03T10:00";
  return bookAppointment(
    {
      port,
      slot: slot(at),
      approval: present(slot(at), "Sample Physio").approval,
      ask: ask(at),
      category,
      client: extra.client ?? given,
      chosen: extra.chosen,
      note: "My lower back pain is back since the fall",
      idempotencyKey: "k1",
    },
    ctl
  );
}

describe("MKV2: a booking sends only what the provider's form takes", () => {
  it("a health booking on a name-only provider sends no note, no birth date, no insurance, and no contact unless chosen", async () => {
    const { port, sent } = fakePort({
      required: [],
      optional: ["email", "phone"],
    });
    expect(await book(port, "health", { chosen: ["phone"] })).toMatchObject({
      kind: "done",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.client).toEqual({
      givenName: "Asha",
      familyName: "Rao",
      phone: "+15550100",
    });
    expect(sent[0]?.note).toBeUndefined();
    const wire = JSON.stringify(sent);
    for (const kept of [
      "back pain",
      "1990-01-01",
      "MEMBER-777",
      "asha@example.com",
      "Sample Street",
    ]) {
      expect(wire).not.toContain(kept);
    }
  });

  it("a health provider's required fields go, and insurance only when the person chose to give it", async () => {
    const needs: ClientNeeds = {
      required: ["bornOn", "sexAtBirth", "phone", "email", "address"],
      optional: ["insurance"],
    };
    const first = fakePort(needs);
    await book(first.port, "health");
    expect(first.sent[0]?.client.bornOn).toBe("1990-01-01");
    expect(first.sent[0]?.client.insurance).toBeUndefined();
    expect(first.sent[0]?.note).toBeUndefined();
    const second = fakePort(needs);
    await book(second.port, "health", { chosen: ["insurance"] });
    expect(second.sent[0]?.client.insurance).toEqual(given.insurance);
  });

  it("a missing required field asks for that field only, and sends nothing", async () => {
    const { port, sent } = fakePort({ required: ["bornOn", "phone"] });
    const { bornOn: _dropped, ...noBirthDate } = given;
    expect(await book(port, "health", { client: noBirthDate })).toEqual({
      kind: "needs_details",
      missing: ["bornOn"],
    });
    expect(sent).toHaveLength(0);
  });

  it("a move booked anew carries the same minimum", async () => {
    const { port, sent } = fakePort(
      { required: [], optional: ["email", "phone"] },
      false
    );
    const booked = await book(port, "health");
    if (booked.kind !== "done") throw new Error("not booked");
    const to = slot("2026-12-04T10:00");
    await changeAppointment(
      {
        port,
        booking: booked.booking,
        to,
        approval: present(to, "Sample Physio").approval,
        ask: ask(to.at),
        category: "health",
        client: given,
        idempotencyKey: "k2",
        now: Date.parse("2026-11-20T00:00:00Z"),
      },
      ctl
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]?.client).toEqual({ givenName: "Asha", familyName: "Rao" });
  });

  it("another kind of booking keeps the person's note, bounded, and their contact where the form takes it", async () => {
    const { port, sent } = fakePort({
      required: [],
      optional: ["email", "phone"],
    });
    await book(port, "beauty");
    expect(sent[0]?.note).toBe("My lower back pain is back since the fall");
    expect(sent[0]?.client).toEqual({
      givenName: "Asha",
      familyName: "Rao",
      email: "asha@example.com",
      phone: "+15550100",
    });
  });
});
