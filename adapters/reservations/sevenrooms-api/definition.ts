import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSevenRoomsPort } from "./port";

/**
 * SevenRooms' partner interface, OFF until the founders sign SevenRooms' partner agreement and add
 * its two keys (decision BKR1). Its reference is behind partner accounts, so the shape here is
 * confirmed at onboarding. A booking carries the guest's name, email and phone the person approved
 * for this restaurant, under the chosen-seller exception. No region, retention or training
 * position for partner traffic is published that we can cite.
 */
export const sevenroomsApiDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    probe: noFreeProbe.unconfirmed,
    requiredEnv: ["SEVENROOMS_CLIENT_ID", "SEVENROOMS_CLIENT_SECRET"],
    create: createSevenRoomsPort,
    handling: {
      adapterId: "sevenrooms-api",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "SevenRooms",
        legalEntity: "SevenRooms, Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Region is not stated for partner traffic.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "The venue keeps the booking as its own record.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: {
        usesContentByDefault: "unknown",
        disabledBy: "not-applicable",
      },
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
          note: "A search carries no one's details. A booking carries the guest's name, email and phone, which the person approved for this venue.",
        },
      ],
      features: {},
      evidence: [
        {
          claim:
            "SevenRooms' developer reference is gated to approved venue operators and integration partners; new integrators apply through its partnerships form",
          url: "https://providers.apievangelist.com/providers/sevenrooms/",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Integrators describe a REST surface at api.sevenrooms.com with versioned paths and client credentials, supporting availability search and booking",
          url: "https://ainora.lt/blog/restaurant-booking-api-for-ai-agents-2026",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
