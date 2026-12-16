/**
 * Open-Meteo's data-handling declaration (F16), as its terms and pricing pages state it, read on
 * 2026-11-14. What goes is a place's name or its coordinates and nothing of the person; the paid
 * API keeps IP addresses and URLs for usage and removes each log file after 90 days. It is the
 * body of `definition.ts`'s `handling`, which `defineAdapter` checks against the schema (KH6).
 */
import type { DataHandlingInput } from "@core/control-plane/types";

export const openMeteoHandling = Object.freeze({
  adapterId: "open-meteo",
  port: "weather",
  vendor: {
    kind: "third-party",
    name: "Open-Meteo",
    legalEntity: "OpenMeteo GmbH",
    parentJurisdiction: "CH",
  },
  processing: {
    geo: "UNKNOWN",
    scope: "global",
    enforcement: "none",
    note: "Its pricing page says servers are in Europe and North America; a call does not say which.",
  },
  atRest: {
    geo: "UNKNOWN",
    scope: "global",
    enforcement: "none",
    note: "Request logs, which may hold coordinates, are removed after 90 days.",
  },
  metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
  tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
  humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
  training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
  retention: {
    defaultContentDays: 90,
    zdr: { available: false, activeForUs: false, carveOuts: [] },
    metadataDays: 90,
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
      note: "What goes is a place's name or its coordinates, with nothing of the person in it.",
    },
  ],
  features: {},
  evidence: [
    {
      claim:
        "Operated by OpenMeteo GmbH, Switzerland; the free API is for non-commercial use only; data under CC BY 4.0; paid API logs (IP addresses and URLs) removed after 90 days",
      url: "https://open-meteo.com/en/terms",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim:
        "The paid API is the same requests on customer-api.open-meteo.com with an apikey; servers in Europe and North America",
      url: "https://open-meteo.com/en/pricing",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
  ],
  reviewBy: "2027-02-12",
} satisfies DataHandlingInput & { readonly port: "weather" });
