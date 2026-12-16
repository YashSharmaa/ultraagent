/**
 * A call that acts for a person whose answer was lost reads as one that may have gone (ONP9), for
 * every adapter, from one place: the composition's only factory of adapters (`AdapterInstances`
 * in `compose/gate.ts`) hands each its way out through `notedFetch` and `notedEgress` and wraps
 * what it made in `actingMarked`, so no adapter can forget. After the vendor answered, a failure is
 * read by its closed code, so every code an acting port's adapter gives an answer it could not
 * take is on `answerUnreadCodes`: a new one fails here until it is listed, or named below as a
 * check of our own made before anything is sent. A travel partner's order interface behind a
 * flights or stays adapter has calls that act beyond the port's `book`, each marked too (ONP11).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mindbodyDefinition } from "@adapters/appointments/mindbody/definition";
import { squareAppointmentsDefinition } from "@adapters/appointments/square/definition";
import { zocdocDefinition } from "@adapters/appointments/zocdoc/definition";
import { amadeusDefinition } from "@adapters/flights/amadeus/definition";
import { opentableApiDefinition } from "@adapters/reservations/opentable-api/definition";
import { reserveWithGoogleDefinition } from "@adapters/reservations/reserve-with-google/definition";
import { resyApiDefinition } from "@adapters/reservations/resy-api/definition";
import { sevenroomsApiDefinition } from "@adapters/reservations/sevenrooms-api/definition";
import { theforkApiDefinition } from "@adapters/reservations/thefork-api/definition";
import { tockApiDefinition } from "@adapters/reservations/tock-api/definition";
import { duffelOrdersDefinition } from "@adapters/flights/duffel-orders/definition";
import { bookingDemandDefinition } from "@adapters/stays/booking-demand/definition";
import { expediaRapidDefinition } from "@adapters/stays/expedia-rapid/definition";
import { actingMarked, actingMarks } from "@compose/acting-calls";
import { vendorCalls } from "@config/settings";
import { answerUnreadCodes } from "@core/ports/acting";
import type { AppointmentPartnerPort } from "@core/ports/booking/appointments";
import type { BookingPort } from "@core/ports/booking/offers";
import type { BookingPartnerPort } from "@core/ports/booking-partner";
import { isTravelPartner } from "@core/ports/travel-partner";
import { treeFiles } from "./tree-files";

/** Codes of that family that are a check of our own before anything is sent, never an answer. */
const ownChecks: ReadonlyMap<string, string> = new Map([
  // A file too big to send or to read, refused before the request, or an attachment's read.
  ["mail.too_large", "checked before sending, or a read"],
]);

const family =
  /"([a-z_]+\.(?:[a-z_]*_)?(?:unreadable|unreachable|too_large|bad_answer|malformed|no_answer))"/gu;

function actingPortFolders() {
  const ports = Object.entries(actingMarks).flatMap(([port, mark]) =>
    mark === "acts for nobody" ? [] : [port]
  );
  // The relay an account the connection service holds takes (OLK3) carries our own Outlook's sends.
  return [
    ...ports.map((port) => `adapters/${port}/`),
    "adapters/apps/composio/relay/",
  ];
}

/** The calls of an adapter that marking changed: each of its own entries no longer the made one's. */
function markedCalls<Q>(made: BookingPort<Q>, marked: BookingPort<Q>) {
  const before = new Map(Object.entries(made));
  return Object.entries(marked)
    .filter(([name, value]) => before.get(name) !== value)
    .map(([name]) => name)
    .toSorted();
}

/** The calls of a partner's own interface that marking changed. */
function partnerCallsMarked<
  P extends BookingPartnerPort | AppointmentPartnerPort,
>(made: P, marked: P) {
  const before = new Map(Object.entries(made));
  return Object.entries(marked)
    .filter(([name, value]) => before.get(name) !== value)
    .map(([name]) => name)
    .toSorted();
}

describe("every call that acts for a person reads a lost answer as may-have-gone (ONP9)", () => {
  it("the composition's one adapter factory notes every way out and wraps every adapter", () => {
    const gate = readFileSync("compose/gate.ts", "utf8");
    const factory = gate.slice(
      gate.indexOf("  instance<P extends PortId>("),
      gate.indexOf("  #definition<P extends PortId>(")
    );
    expect(factory).toContain("fetch: notedFetch(");
    expect(factory).toContain("pinnedEgress: notedEgress(");
    expect(factory).toContain("const marked = actingMarked(port, created);");
    expect(factory).toContain("instances.set(adapter, marked);");
    expect(factory).toContain("return marked;");
  });

  it("every other adapter the composition makes is marked, or is of a port that acts for nobody", () => {
    const made = treeFiles("compose")
      .filter((file) => file.endsWith(".ts") && !file.includes("/tests/"))
      .flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/(\w+)\.create\(/gu)]
          .map(([, maker]) => `${file} ${maker ?? ""}`)
          // An adapter's own `create` (a file, an issue, a browser session) makes no adapter.
          .filter((entry) => !/ (Object|crypto|port)$/u.test(entry))
      );
    expect(made.toSorted()).toEqual(
      [
        // The gate's one factory, marked above.
        "compose/gate.ts definition",
        // Marked where made: a call desk's line and agent, a store's after-sale, a mandate rail.
        "compose/calls.ts telephony",
        "compose/calls.ts agent",
        "compose/after-sale.ts definition",
        "compose/mandate-rails.ts definition",
        "compose/pay-mandates.ts definition",
        // Acting for nobody outside: a voice, parcels read, sound, our machines and browsers.
        "compose/calls.ts elevenlabsVoiceDefinition",
        "compose/after-sale.ts definition",
        "compose/sound.ts elevenlabsSoundDefinition",
        "compose/production.ts browserPodDefinition",
        "compose/production.ts computePodDefinition",
        "compose/compute-service.ts s3CompatibleDefinition",
        "compose/compute-service.ts computePodDefinition",
        "compose/browser-service.ts browserPodDefinition",
        "compose/browser-service.ts localChromiumDefinition",
        // A spending credential's issue: the desk reads its unclear answer itself (`unknown`).
        "compose/pay-mandates.ts stripeSharedTokensDefinition",
      ].toSorted()
    );
    for (const [file, port] of [
      ["compose/calls.ts", "telephony"],
      ["compose/calls.ts", "call-agent"],
      ["compose/after-sale.ts", "store-orders"],
      ["compose/mandate-rails.ts", "mandate-payments"],
      ["compose/pay-mandates.ts", "mandate-payments"],
    ] as const) {
      const text = readFileSync(file, "utf8");
      expect(text).toMatch(new RegExp(`actingMarked\\(\\s*"${port}",`, "u"));
      expect(text).toContain("actingDeps(");
    }
  });

  it("a travel partner's order interface behind a flights or stays adapter has its calls that act marked (ONP11)", () => {
    const deps = {
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.reject(new TypeError("not reached")),
      vendorCalls,
    };
    const flights = [
      duffelOrdersDefinition.create(deps),
      amadeusDefinition.create(deps),
    ];
    const stays = [
      expediaRapidDefinition.create(deps),
      bookingDemandDefinition.create(deps),
    ];
    const marked = [
      ...flights.map((made) =>
        markedCalls(made, actingMarked("flights", made))
      ),
      ...stays.map((made) => markedCalls(made, actingMarked("stays", made))),
    ];
    // Marked, each is still a partner's order interface to the desk.
    expect([
      ...flights.map((made) => isTravelPartner(actingMarked("flights", made))),
      ...stays.map((made) => isTravelPartner(actingMarked("stays", made))),
    ]).toEqual([true, true, true, true]);
    // A hold or a booking placed, a hold paid, a change and a cancel confirmed, and the port's own
    // `book`: each is marked, and its reads (search, quote, retrieve, the change and cancel
    // quotes) stay its own.
    expect(marked).toEqual(
      Array.from({ length: 4 }, () =>
        [
          "book",
          "confirmCancel",
          "confirmChange",
          "payHold",
          "place",
        ].toSorted()
      )
    );
  });

  it("a restaurant partner's and an appointment provider's own interface has its book, change and cancel marked (LAH3)", () => {
    const deps = {
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.reject(new TypeError("not reached")),
      vendorCalls,
    };
    const tables = [
      reserveWithGoogleDefinition,
      opentableApiDefinition,
      resyApiDefinition,
      sevenroomsApiDefinition,
      theforkApiDefinition,
      tockApiDefinition,
    ].map((definition) => {
      const made = definition.create(deps);
      return { made, marked: actingMarked("reservations", made) };
    });
    const providers = [
      squareAppointmentsDefinition(),
      mindbodyDefinition(),
      zocdocDefinition(),
    ].map((definition) => {
      const made = definition.create(deps);
      return { made, marked: actingMarked("appointments", made) };
    });
    const partners = [...tables, ...providers].flatMap(({ made, marked }) =>
      made.partner === undefined || marked.partner === undefined
        ? []
        : [partnerCallsMarked(made.partner, marked.partner)]
    );
    expect(partners.length).toBe(tables.length + providers.length);
    expect(partners).toEqual(partners.map(() => ["book", "cancel", "change"]));
  });

  it("every code an acting port's adapter gives an answer it could not take is listed", () => {
    const folders = actingPortFolders();
    const missing = new Set<string>();
    for (const file of treeFiles("adapters")) {
      if (
        !file.endsWith(".ts") ||
        file.endsWith(".test.ts") ||
        file.includes("/tests/") ||
        !folders.some((folder) => file.startsWith(folder))
      ) {
        continue;
      }
      for (const [, code] of readFileSync(file, "utf8").matchAll(family)) {
        if (
          code !== undefined &&
          !answerUnreadCodes.has(code) &&
          !ownChecks.has(code)
        ) {
          missing.add(`${file}: ${code}`);
        }
      }
    }
    expect([...missing]).toEqual([]);
  });
});
