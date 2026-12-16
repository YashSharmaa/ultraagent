/**
 * The data-handling declaration for memory search on hosted models (ruling L1 of round l12), read
 * 2026-11-20, and `definition.ts`'s `handling`. One adapter, two vendors, so each claim is the
 * weaker of the two:
 *
 * - OpenAI gets each line of a person's memory document when it is first embedded, and the
 *   person's message on each turn as the question. `/v1/embeddings` trains on nothing, keeps
 *   inputs in abuse logs for 30 days and keeps no application state; zero retention is available
 *   but not active for us (its data controls page).
 * - OpenRouter, only where the reranker is switched on (it is off by default, ruling L11b), gets
 *   the message and up to 10 of their lines on each turn, and routes them only to the two
 *   zero-retention endpoints of the Qwen3 8B reranker (PrimeIntellect, Fireworks), with `zdr` and
 *   `data_collection: "deny"` on every request (ORA2), under the account settings the LLM adapter
 *   already attests.
 * - Vectors are kept by us, in the cell's database, as the person's own data, and go when their
 *   line goes, for every model (MX7, MX8).
 */
import type { DataHandlingInput } from "@core/control-plane/types";

export const hostedMemorySearchHandling = {
  adapterId: "openai-openrouter-memory",
  port: "memory-search",
  vendor: {
    kind: "third-party",
    name: "OpenAI, and OpenRouter for ordering",
    legalEntity: "OpenAI OpCo, LLC; OpenRouter, Inc.",
    parentJurisdiction: "US",
  },
  processing: {
    geo: "GLOBAL",
    scope: "global",
    enforcement: "none",
    verifiedBy: "none",
    note: "OpenAI's default host states no processing place; OpenRouter, where the reranker is on, sends each rerank to one of its two zero-retention endpoints (PrimeIntellect, Fireworks), which state no region. No region is claimed.",
  },
  atRest: {
    geo: "GLOBAL",
    scope: "global",
    enforcement: "none",
    verifiedBy: "none",
    note: "OpenAI keeps embeddings inputs in abuse logs for up to 30 days, at no stated place. OpenRouter's rerank endpoints keep nothing, flagged content aside. The vectors we keep are the person's own data, removed with their line.",
  },
  metadata: {
    geo: "GLOBAL",
    scope: "global",
    enforcement: "none",
    note: "Both keep each request's metadata (tokens, cost, latency) and state no place or period for it.",
  },
  tlsTermination: {
    geo: "GLOBAL",
    scope: "global",
    enforcement: "none",
    note: "Cloudflare terminates both APIs at the data center nearest the caller.",
  },
  humanAccess: {
    geo: "UNKNOWN",
    scope: "global",
    enforcement: "none",
    note: "Neither says where reviewers sit.",
    conditions: [
      "OpenAI abuse review of what its abuse logs keep",
      "OpenRouter screens every request for child sexual abuse material, and flagged content may be kept for review and reporting",
    ],
  },
  training: {
    // OpenAI never trains on API data by default; OpenRouter may route to providers that do unless
    // a request says otherwise, and every rerank says so.
    usesContentByDefault: true,
    disabledBy: "request-param",
    requiredParams: { provider: { zdr: true, data_collection: "deny" } },
  },
  requiredAttestations: [
    {
      id: "openai-org-data-sharing",
      check:
        'OpenAI dashboard, organization data controls: "Share inputs and outputs with OpenAI", for all projects',
      expected: "Disabled",
    },
    {
      id: "openrouter-zdr-only",
      check:
        "OpenRouter settings, Privacy (openrouter.ai/settings/privacy): zero data retention enforced for every model group, and Safety Retention set to ZDR only, for Google and for all other models",
      expected: "ZDR only, everywhere",
    },
    {
      id: "openrouter-no-logging",
      check:
        "OpenRouter settings, Observability: Private Input & Output Logging, and any broadcast destination that would receive traces",
      expected: "Off",
    },
  ],
  retention: {
    defaultContentDays: 30,
    zdr: {
      available: true,
      activeForUs: false,
      carveOuts: ["abuse-logs-30-days", "csam-flagged-content"],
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
    lastReviewed: "2026-11-20",
  },
  namedExceptions: [
    {
      id: "abuse-carveout",
      covers: ["atRest"],
      note: "OpenAI keeps embeddings inputs in abuse logs for up to 30 days until zero retention is active for the deployment's account.",
    },
  ],
  features: {},
  evidence: [
    {
      claim:
        "/v1/embeddings: not used for training, abuse monitoring retention 30 days, no application state, zero-retention eligible",
      url: "https://developers.openai.com/api/docs/guides/your-data",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
    {
      claim: "text-embedding-3-large costs $0.13 per million tokens",
      url: "https://developers.openai.com/api/docs/models/text-embedding-3-large",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
    {
      claim:
        "qwen/qwen3-reranker-8b has zero-retention endpoints at PrimeIntellect (bf16) and Fireworks, and no other endpoint",
      url: "https://openrouter.ai/api/v1/endpoints/zdr",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
    {
      claim:
        'provider.data_collection "deny" uses only providers that do not collect user data, and provider.zdr restricts routing to zero-retention endpoints',
      url: "https://openrouter.ai/docs/guides/routing/provider-selection",
      sourceType: "FP",
      retrieved: "2026-11-13",
    },
    {
      claim:
        "OpenRouter's rerank endpoint takes model, query, documents, top_n and provider, and answers with results, the provider and usage including cost",
      url: "https://openrouter.ai/openapi.yaml",
      sourceType: "FP",
      retrieved: "2026-11-20",
    },
  ],
  reviewBy: "2027-02-20",
} as const satisfies DataHandlingInput;
