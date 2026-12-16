import { noFreeProbe, withProbe } from "@core/ports/common";
import {
  appointmentPartnerSeat,
  defineAppointmentAdapter,
} from "@core/ports/booking/appointments";
import { createMindbodyPort } from "./port";

/**
 * Mindbody's Public API v6, for a studio, spa or salon whose owner activated our source. What goes
 * is the slot and the client details the business's booking needs, into that business's own
 * Mindbody site. OFF until a key and a user token are added (decision APT2). Read on 2026-11-14.
 */
export function mindbodyDefinition() {
  return withProbe(
    defineAppointmentAdapter({
      requiredEnv: ["MINDBODY_API_KEY", "MINDBODY_USER_TOKEN"],
      create: (deps) => appointmentPartnerSeat(createMindbodyPort(deps)),
      handling: {
        adapterId: "mindbody",
        port: "appointments",
        vendor: {
          kind: "third-party",
          name: "Mindbody",
          legalEntity: "Mindbody, Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The business's own Mindbody site; region not stated per call.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The appointment and client record are the business's, kept by Mindbody under its terms.",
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
            note: "What goes is what the person approved for this business's booking, to the business they chose.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "The Appointment service books (AddAppointment) and updates (UpdateAppointment) appointments",
            url: "https://developers.mindbodyonline.com/Resources/Endpoints",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "UpdateAppointment's Execute takes confirm, unconfirm, arrive, unarrive, cancel, latecancel or complete",
            url: "https://apis.io/json-structure/mindbody/public-api-v6-update-appointment-request-structure/",
            sourceType: "W",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Requests carry an Api-Key and a SiteId header; the sandbox is site -99 and resets nightly",
            url: "https://www.mindbodyonline.com/es-es/node/4140",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
