/**
 * The data-handling declaration for the page reader on OpenAI vision (decision LO5), and
 * `definition.ts`'s `handling`. Every figure is the one the direct OpenAI adapter already states
 * (`adapters/llm/openai/definition.ts`, from the vendor's own pages),
 * for the same endpoint, `/v1/responses`, with `store: false`, plus what is particular to a page:
 * it is a picture, and OpenAI scans pictures and keeps a flagged one for review.
 *
 * - Processing: OpenAI, global. The page leaves this deployment, before the card guard has looked
 *   at it: a bill, a statement or a card photo goes to OpenAI as it was sent.
 * - Retention: with `store: false`, abuse logs up to 30 days; a flagged picture is kept for
 *   review even under zero retention.
 * - Training: OpenAI does not train on API content by default.
 */
import type { DataHandlingInput } from "@core/control-plane/types";

export const openaiOcrHandling = {
  adapterId: "openai-ocr",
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
    note: "With store: false, the page and its reading can still sit in abuse logs for up to 30 days, and a flagged picture is kept for review. No location is stated for the default host.",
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
      "A flagged picture is kept for review",
      "Sub-processor list names moderation vendors in the Philippines, the US and Canada",
    ],
  },
  training: { usesContentByDefault: false, disabledBy: "not-applicable" },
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
      carveOuts: ["csam-image-review", "flagged-content", "legal-hold"],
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
      note: "The page can sit in abuse logs for up to 30 days until retention approval is live.",
    },
  ],
  features: {},
  evidence: [
    {
      claim:
        "Abuse logs, ZDR carve-outs including image review, and no training on API content by default",
      url: "https://developers.openai.com/api/docs/guides/your-data",
      sourceType: "FP",
      retrieved: "2026-11-04",
    },
    {
      claim:
        "Image input with detail original keeps a picture's own size; past 30,000 patches a picture is refused",
      url: "https://developers.openai.com/api/docs/guides/images-vision",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
    {
      claim:
        "gpt-6.1-terra $1 and gpt-6.1-sol $2 a million input tokens; $5 and $10 output",
      url: "https://developers.openai.com/api/docs/pricing",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
    {
      // Not yet read on OpenAI's own page (ruling L12 asks the landing stage to confirm it there).
      claim:
        "gpt-6.2-sol $2 and gpt-6.2-astra $8 a million input tokens; $10 and $40 output, as OpenRouter lists OpenAI's own models",
      url: "https://openrouter.ai/api/v1/models",
      sourceType: "W",
      retrieved: "2026-11-20",
    },
  ],
  reviewBy: "2027-02-02",
} as const satisfies Omit<DataHandlingInput, "port">;
