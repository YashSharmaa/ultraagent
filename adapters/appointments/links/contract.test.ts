import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeAppointmentContract } from "@tests/helpers/appointment-contract";
import type {
  AppointmentQuery,
  AppointmentsPort,
} from "@core/ports/booking/appointments";
import { appointmentLinkDefinitions } from "./definition";

const query: AppointmentQuery = {
  category: "beauty",
  service: "Women's haircut",
  near: "Surry Hills",
  window: { from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
  forWhom: { relation: "self", count: 1 },
  maxResults: 3,
};

for (const definition of appointmentLinkDefinitions()) {
  describeAppointmentContract(definition.id, definition, {
    env: {},
    respond: () => new Response(null, { status: 500 }),
    exercise: (port, ctl) => port.search(query, ctl),
  });
}

/** The ids below, in the order `vendors.ts` lists them, so each call names its own. */
const order = [
  "zocdoc-link",
  "hotdoc-link",
  "healthengine-link",
  "practo-link",
  "apollo247-link",
  "fresha-link",
  "booksy-link",
  "vagaro-link",
  "mindbody-link",
  "square-appointments-link",
  "timely-link",
  "urban-company-link",
  "airtasker-link",
  "hipages-link",
  "thumbtack-link",
  "taskrabbit-link",
  "angi-link",
  "reserve-with-google-link",
];

/** The shared contract's options for the nth link, checked against `order` below. */
function at(index: number) {
  const definition = appointmentLinkDefinitions()[index];
  if (definition === undefined || definition.id !== order[index]) {
    throw new Error(`No appointment link at ${String(index)}`);
  }
  return {
    definition,
    env: {},
    noVendor: "It builds a link for the person's own phone and makes no call.",
    respond: () => new Response(null, { status: 500 }),
    exercise: (port: AppointmentsPort, ctl: Ctl) => port.search(query, ctl),
  };
}

describeAdapterContract("zocdoc-link", at(0));
describeAdapterContract("hotdoc-link", at(1));
describeAdapterContract("healthengine-link", at(2));
describeAdapterContract("practo-link", at(3));
describeAdapterContract("apollo247-link", at(4));
describeAdapterContract("fresha-link", at(5));
describeAdapterContract("booksy-link", at(6));
describeAdapterContract("vagaro-link", at(7));
describeAdapterContract("mindbody-link", at(8));
describeAdapterContract("square-appointments-link", at(9));
describeAdapterContract("timely-link", at(10));
describeAdapterContract("urban-company-link", at(11));
describeAdapterContract("airtasker-link", at(12));
describeAdapterContract("hipages-link", at(13));
describeAdapterContract("thumbtack-link", at(14));
describeAdapterContract("taskrabbit-link", at(15));
describeAdapterContract("angi-link", at(16));
describeAdapterContract("reserve-with-google-link", at(17));

describe("the shared contract's names", () => {
  it("name every link, in order", () => {
    expect(appointmentLinkDefinitions().map((one) => one.id)).toEqual(order);
  });
});

describe("appointment links", () => {
  it("gives every provider a link to its own site that books nothing", async () => {
    const ctl = { market: "au" as const, signal: new AbortController().signal };
    const ports = appointmentLinkDefinitions().map((definition) =>
      definition.create({
        env: {},
        fetch,
        now: () => 0,
        routeFor: () => ({ model: "unused" }),
      })
    );
    const found = await Promise.all(
      ports.map((port) => port.search(query, ctl))
    );
    for (const list of found) {
      expect(new URL(list.offers[0]?.link ?? "").protocol).toBe("https:");
      expect(list.offers[0]).toMatchObject({ completion: "link" });
    }
    expect(ports.filter((port) => port.books)).toEqual([]);
    const request = {
      offerId: "x",
      travellers: [],
      approved: { amountMinor: 0, currency: "USD" },
      idempotencyKey: "k",
      payFromBalance: false,
    };
    const refused = await Promise.allSettled(
      ports.map((port) => port.book(request, ctl))
    );
    expect(refused.every((one) => one.status === "rejected")).toBe(true);
    expect(appointmentLinkDefinitions()).toHaveLength(18);
  });
});
