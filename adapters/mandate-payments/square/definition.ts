import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createSquarePort } from "./port";
import type { SquarePort } from "./port";

/**
 * Square: cards on file, charged under a mandate. US, Australia, Canada, the UK, Ireland, France,
 * Spain and Japan, by Square's own country list. Off until the founders open a Square developer
 * account, put its sandbox token in `SQUARE_ACCESS_TOKEN`, and then a live one with the live switch.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const squareRail: MandateRail = Object.freeze<MandateRail>({
  id: "square",
  adapterId: "square-mandates",
  countries: ["US", "AU", "CA", "GB", "IE", "FR", "ES", "JP"],
  rails: ["card"],
  liveSwitch: "PAY_MANDATES_SQUARE_LIVE",
  liveEnv: [],
  founders:
    "Open a Square developer account (free), put the sandbox access token in SQUARE_ACCESS_TOKEN, and add our card page's domain to the application's Web Payments SDK settings. For live: a Square seller account in each country, the production token, and the live switch.",
});

export const squareDefinition: AdapterDefinition<
  "mandate-payments",
  SquarePort
> = defineAdapter<"mandate-payments", SquarePort>({
  family: "square",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["SQUARE_ACCESS_TOKEN"],
  // No webhook is read yet, so no signature key is declared (finding 180).
  optionalEnv: ["PAY_MANDATES_SQUARE_LIVE"],
  create: createSquarePort,
  handling: {
    adapterId: "square-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Square",
      legalEntity:
        "Block, Inc. (Square), with a local Square entity per country",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Square does not state a processing region per seller country.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Square keeps card data in its own PCI DSS Level 1 vault; region is not stated.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: "unknown",
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "no-fixed-limit",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://squareup.com/us/en/legal/general/dpa",
      signed: false,
      transferMechanisms: [],
    },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is a customer label, the amount, our reference and a line of purpose. The card is typed into Square's own fields.",
      },
    ],
    policyGated: {
      allowedCountries: ["US", "AU", "CA", "GB", "IE", "FR", "ES", "JP"],
      source: "Where Square serves sellers, by its own country list",
    },
    features: {},
    evidence: [
      {
        claim:
          "Only credit and debit cards can be saved on file; cards paid with Apple Pay, Google Pay, Square Pay or Cash App Pay cannot",
        url: "https://developer.squareup.com/docs/cards-api/overview",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A card on file is created from a Web Payments SDK token (source_id), with a customer_id and an optional reference_id",
        url: "https://developer.squareup.com/docs/cards-api/overview",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Charging a stored card needs the buyer's verification token where SCA applies",
        url: "https://developer.squareup.com/docs/web-payments/sca-charge-card-on-file",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
