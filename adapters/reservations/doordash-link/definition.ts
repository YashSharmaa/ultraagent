import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDoordashLinkPort } from "./port";

/**
 * DoorDash's own search, opened on the person's phone, for its reservations (Going Out, powered by SevenRooms since DoorDash bought it), live in major US cities and in Sydney and Melbourne.
 */
export const doordashLinkDefinition: AdapterFor<"reservations"> = defineAdapter(
  {
    create: createDoordashLinkPort,
    handling: {
      adapterId: "doordash-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "DoorDash",
        legalEntity: "DoorDash, Inc.",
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
        note: "Nothing is sent from here. The person's own phone opens the link.",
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
          note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["US", "AU"],
        source: "Where DoorDash takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim:
            "DoorDash added restaurant reservations to its app, through SevenRooms",
          url: "https://www.businesswire.com/news/home/20250930891127/en/DoorDash-Launches-Going-Out-Adding-Reservations-and-In-Store-Rewards-to-the-App",
          sourceType: "P",
          retrieved: "2026-11-14",
        },
        {
          claim: "DoorDash reservations launched in Sydney and Melbourne",
          url: "https://sitchu.com.au/restaurants/doordash-reservations-booking-feature",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }
);
