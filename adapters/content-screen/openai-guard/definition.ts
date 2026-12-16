/**
 * The content screen on OpenAI (round l12, rulings L1 and L2, decision LG1): OpenAI's small model,
 * called directly as the product's own model adapter calls it, unstored, given our guard policy.
 * What it reads goes to OpenAI: open-web pages, pages from a person's own signed-in browser, their
 * mail and connector documents, files handed to the code machine, and one person's words to another
 * (people messaging). Most of it reaches OpenAI anyway as the turn's tool results; a relayed
 * message and some background reads did not before. Every value below is the one the product's
 * `openai` adapter states, from the vendor's own pages.
 */
import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import {
  createOpenaiGuardPort,
  openaiGuardModels,
  openaiGuardPrice,
} from "./port";

/** A port the composition gave no tuning: it reads nothing, so nothing is ever clean (AF6). */
function refuseUntuned() {
  return Promise.reject(
    new ScreenUnavailableError("The screen was given no tuning.")
  );
}

/** Every screen reads its policy from the registry, so it is built with the reader (PRG203). */
export const openaiGuardDefinition: AdapterFor<
  "content-screen",
  AdapterDepsWithPrompts
> = defineAdapter({
  probe: { kind: "same-as", adapter: "openai" },
  requiredEnv: ["OPENAI_API_KEY"],
  // Its model is the settings file's (`contentScreenConfig.model`), one this adapter can price.
  usageModels: openaiGuardModels,
  pricing: openaiGuardPrice,
  create: (deps: AdapterDepsWithPrompts) => {
    const tuning = deps.contentScreen;
    if (tuning === undefined) {
      return { screen: refuseUntuned, maxChars: Number.MAX_SAFE_INTEGER };
    }
    return createOpenaiGuardPort(openaiGuardDefinition.handling, deps, tuning);
  },
  handling: {
    adapterId: "openai-guard",
    port: "content-screen",
    vendor: {
      kind: "third-party",
      name: "OpenAI",
      legalEntity: "OpenAI OpCo, LLC",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      verifiedBy: "none",
      note: "The default host has no processing constraint.",
    },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      verifiedBy: "none",
      note: "With store: false, abuse logs still persist up to 30 days. No location is stated for the default host.",
    },
    metadata: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Account data, billing and usage are system data and can sit anywhere.",
    },
    tlsTermination: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Cloudflare terminates at the data center closest to the caller.",
    },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Whether residual manual review reaches staff outside a region is unverified.",
      conditions: [
        "Abuse review",
        "Sub-processor list names moderation vendors in the Philippines, the US and Canada",
      ],
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    requiredAttestations: [
      {
        id: "openai-org-data-sharing",
        check:
          'OpenAI dashboard, organization data controls: "Share inputs and outputs with OpenAI", for all projects',
        expected: "Disabled",
      },
    ],
    retention: {
      defaultContentDays: 30,
      zdr: {
        available: true,
        activeForUs: false,
        requiredParams: { store: false },
        carveOuts: ["flagged-content", "legal-hold"],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://openai.com/policies/data-processing-addendum/",
      signed: false,
      transferMechanisms: ["SCC", "UK-Addendum"],
    },
    subProcessors: {
      listUrl: "https://openai.com/policies/sub-processor-list/",
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "abuse-carveout",
        covers: ["atRest"],
        note: "Content can sit in abuse logs for up to 30 days until retention approval is live.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Regional processing table, abuse logs, ZDR carve-outs, no training by default",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Moderation sub-processors and TLS termination at the nearest data center",
        url: "https://openai.com/policies/sub-processor-list/",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
