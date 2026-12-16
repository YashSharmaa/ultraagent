import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenaiWebSearchPort, openaiWebSearchPrice } from "./port";

/**
 * OpenAI's hosted web search, the fallback after Brave. Pages are fetched live. Every search is
 * told the registry's words, so it is built with the reader (PRG203).
 */
export const openaiWebSearchDefinition: AdapterFor<
  "search",
  AdapterDepsWithPrompts
> = defineAdapter({
  probe: { kind: "same-as", adapter: "openai" },
  requiredEnv: ["OPENAI_API_KEY"],
  create: (deps: AdapterDepsWithPrompts) =>
    createOpenaiWebSearchPort(openaiWebSearchDefinition.handling, deps),
  routesFrom: "openai",
  pricing: openaiWebSearchPrice,
  handling: {
    adapterId: "openai-web-search",
    port: "search",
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
    },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Abuse logs persist up to 30 days. No location is stated for the default host.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
      {
        id: "public-web",
        covers: [],
        note: "Pages fetched live go to third-party sites.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Built-in web search fetches live pages, which residency excludes",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
