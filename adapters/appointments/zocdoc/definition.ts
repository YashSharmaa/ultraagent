import { noFreeProbe, withProbe } from "@core/ports/common";
import {
  appointmentPartnerSeat,
  defineAppointmentAdapter,
} from "@core/ports/booking/appointments";
import { createZocdocPort } from "./port";

/**
 * Zocdoc for Developers, a partner API that welcomes agents. Health data: what goes is only what
 * Zocdoc's booking form requires, and a visit reason by Zocdoc's own id; never a note (APT4).
 * Zocdoc's agent terms forbid training on, reselling or republishing what it returns. OFF until
 * the founders are a Zocdoc Developer Partner and add a token (decision APT3). Read on 2026-11-14.
 */
export function zocdocDefinition() {
  return withProbe(
    defineAppointmentAdapter({
      requiredEnv: ["ZOCDOC_ACCESS_TOKEN"],
      optionalEnv: ["ZOCDOC_ENVIRONMENT"],
      create: (deps) => appointmentPartnerSeat(createZocdocPort(deps)),
      handling: {
        adapterId: "zocdoc",
        port: "appointments",
        vendor: {
          kind: "third-party",
          name: "Zocdoc",
          legalEntity: "Zocdoc, Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "US",
          scope: "global",
          enforcement: "none",
          note: "Zocdoc serves US providers only; its own region is not stated in the agent docs.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The booking is the patient's at Zocdoc and the practice, under Zocdoc's privacy policy.",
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
            note: "What goes is what the patient approved for this booking, to the practice they chose.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "Zocdoc offers agents an MCP server, a REST API and a deep-link handoff; explicit consent before booking, changing or cancelling",
            url: "https://www.zocdoc.com/business/welcome-agents.md",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "GET /v1/provider_locations/availability and POST /v1/appointments with the patient's required fields; sandbox host api-developer-sandbox.zocdoc.com",
            url: "https://api-docs.zocdoc.com/guides/patient/book-appointments.md",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "GET /v1/appointments/{id}, POST /v1/appointments/cancel and POST /v1/appointments/reschedule",
            url: "https://api-docs.zocdoc.com/apis/appointments",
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
