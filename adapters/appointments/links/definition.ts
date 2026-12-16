import { defineAppointmentAdapter } from "@core/ports/booking/appointments";
import { createAppointmentLinkPort } from "./port";
import { linkVendors } from "./vendors";

/**
 * One link adapter per appointment provider, each with its own declaration (decision APT11).
 * Nothing is sent from here: the person's own phone opens the link.
 */
export function appointmentLinkDefinitions() {
  return linkVendors.map((vendor) =>
    defineAppointmentAdapter({
      family: "links",
      create: () => createAppointmentLinkPort(vendor),
      handling: {
        adapterId: vendor.id,
        port: "appointments",
        vendor: {
          kind: "third-party",
          name: vendor.name,
          legalEntity: vendor.legalEntity,
          parentJurisdiction: vendor.jurisdiction,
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
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
        },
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
        features: {},
        evidence: [
          {
            claim:
              "The provider's own booking pages, opened read-only on 2026-11-14",
            url: vendor.evidence,
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    })
  );
}
