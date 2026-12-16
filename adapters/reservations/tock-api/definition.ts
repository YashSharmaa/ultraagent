import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTockPort } from "./port";

/**
 * Tock: a link to Tock's own page for the place, which sends nothing from here (decision BKR1).
 * `TOCK_WEBHOOK_SECRET` is read by nothing yet: the route that reads Tock's webhook is not built
 * (R2X10; cold audit 23). Tock's partner interface cannot book, change or cancel.
 */
export const tockApiDefinition: AdapterFor<"reservations"> = defineAdapter({
  create: createTockPort,
  optionalEnv: ["TOCK_WEBHOOK_SECRET"],
  handling: {
    adapterId: "tock-api",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "Tock",
      legalEntity: "Tock, Inc. (a Squarespace company)",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. A webhook's reservation is the person's own booking, kept in their record.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "unknown",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Nothing leaves from here. A link carries what it names to Tock when the person taps it.",
      },
    ],
    policyGated: {
      allowedCountries: ["US", "CA", "GB", "AU", "MX", "SG", "HK", "JP"],
      source: "Where Tock serves this, by its own site",
    },
    features: {},
    evidence: [
      {
        claim:
          "Tock publishes its Reservation model (id, confirmationCode, dateTime, partySize, isCancelled, partyState, business with its time zone)",
        url: "https://api.exploretock.com/docs/latest/reservation.html",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Tock's API and webhooks come with its Premium plans; reservations cannot be created, changed or cancelled through it",
        url: "https://supergood.ai/docs/tock-api",
        sourceType: "W",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
