import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenrouterPort } from "./port";
import { openrouterModelPrice } from "./prices";
import { checkOpenrouterRoute } from "./tiers";

/**
 * Many vendors' models through one key, for measuring them against each other (decisions ORA1 to
 * ORA9), and since ORV11 for the founders' routes at `internal`, behind OpenAI direct with OpenAI's
 * own models, on the stack `openrouter-fallback` (BM1's `openrouter-best` stays built and unassigned).
 * Values read from OpenRouter's own pages
 * on 2026-11-13. OpenRouter picks the endpoint for each call inside the model's pin, so processing
 * is GLOBAL and nothing here claims a region. A quick decision's framing line and the route's notes
 * are the registry's, so it is built with the reader (PRG203).
 */
export const openrouterDefinition: AdapterFor<"llm", AdapterDepsWithPrompts> =
  defineAdapter({
    probe: {
      kind: "status-call",
      proves: ["OPENROUTER_API_KEY"],
      // The key's own record (its limit and use): free, and about nobody.
      request: (env) => ({
        url: "https://openrouter.ai/api/v1/key",
        headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY ?? ""}` },
      }),
    },
    requiredEnv: ["OPENROUTER_API_KEY"],
    create: (deps: AdapterDepsWithPrompts) =>
      createOpenrouterPort(openrouterDefinition.handling, deps),
    pricing: openrouterModelPrice,
    checkRoute: checkOpenrouterRoute,
    handling: {
      adapterId: "openrouter",
      port: "llm",
      vendor: {
        kind: "third-party",
        name: "OpenRouter",
        legalEntity: "OpenRouter, Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        verifiedBy: "none",
        note: "Each call goes to one of the model's zero-retention endpoints, wherever its host runs it: Google Vertex (global, us, europe), Amazon Bedrock, Azure, or an open model's host. No region is claimed.",
      },
      atRest: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "config-flag",
        note: "Nothing is kept routinely: zero-retention endpoints only, on every request, and an account set to ZDR only with logging off. Content flagged as possible child sexual abuse material may be kept for review, with no place stated.",
      },
      metadata: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "OpenRouter keeps each request's metadata (token counts, latency, model, cost) and states no place or period for it.",
      },
      tlsTermination: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "Cloudflare serves the API, at the data center nearest the caller.",
      },
      humanAccess: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "No statement found on where reviewers sit.",
        conditions: [
          "From 2026-10-27 every request, zero-retention ones included, is screened for child sexual abuse material, and flagged content may be kept for human review and reporting",
          "Safety Retention endpoints may keep any prompt for abuse checks, unless the account is set to ZDR only, which an attestation holds",
        ],
      },
      training: {
        // OpenRouter itself never does, and by default it may route to providers that do.
        usesContentByDefault: true,
        disabledBy: "request-param",
        // OpenRouter's provider preferences, on every request (ORA2): zero-retention endpoints only,
        // and no endpoint that collects what it is sent. The wire guard writes them on the body and
        // proves them, and refuses a request that already carried preferences of its own.
        requiredParams: { provider: { zdr: true, data_collection: "deny" } },
      },
      requiredAttestations: [
        {
          id: "openrouter-zdr-only",
          check:
            "OpenRouter settings, Privacy (openrouter.ai/settings/privacy): zero data retention enforced for every model group (Anthropic, OpenAI, Google, SpaceXAI (formerly xAI) and all other models), and Safety Retention set to ZDR only, for Google and for all other models",
          expected: "ZDR only, everywhere",
        },
        {
          id: "openrouter-no-training",
          check:
            "OpenRouter settings, Privacy: every endpoint that may train on inputs or publish prompts, paid and free, and OpenRouter's own use of inputs and outputs",
          expected: "Off",
        },
        {
          id: "openrouter-no-logging",
          check:
            "OpenRouter settings, Observability: Private Input & Output Logging, and any broadcast destination that would receive traces",
          expected: "Off",
        },
      ],
      retention: {
        // The wire guard sends nothing without zero retention.
        defaultContentDays: 0,
        zdr: {
          available: true,
          activeForUs: true,
          requiredParams: { provider: { zdr: true, data_collection: "deny" } },
          carveOuts: [
            "csam-flagged-content",
            "safety-retention-unless-zdr-only",
            "in-memory-prompt-cache",
          ],
        },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://openrouter.ai/data-processing-agreement",
        signed: false,
        transferMechanisms: ["SCC", "UK-Addendum"],
      },
      subProcessors: {
        // Names only; model providers are not on it, and a new one gets no notice.
        listUrl: "https://trust.openrouter.ai/",
        noticeDays: 30,
        lastReviewed: "2026-11-13",
      },
      namedExceptions: [
        {
          id: "abuse-carveout",
          covers: ["atRest"],
          note: "Content flagged as possible child sexual abuse material may be kept for review and reporting.",
        },
      ],
      features: {
        vision: {
          note: "Images reach the model's endpoint as content, and are screened like any other input.",
        },
      },
      evidence: [
        {
          claim:
            "provider.zdr routes a request only to zero-retention endpoints; Safety Retention endpoints stay eligible unless the account or a guardrail is set to ZDR only; in-memory prompt caching is not counted as retention; from 2026-10-27 every request is screened for CSAM and flagged content may be kept",
          url: "https://openrouter.ai/docs/guides/privacy/zdr",
          sourceType: "FP",
          retrieved: "2026-11-13",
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
            "No prompt or response is stored unless Private Input & Output Logging is on; request metadata such as token counts and latency is stored; OpenRouter's own use of inputs and outputs is an opt-in",
          url: "https://openrouter.ai/docs/guides/privacy/data-collection",
          sourceType: "FP",
          retrieved: "2026-11-13",
        },
        {
          claim:
            "OpenRouter, Inc., under New York law, does not use inputs or outputs for training, while some model providers may; transfers rest on standard contractual clauses",
          url: "https://openrouter.ai/privacy",
          sourceType: "FP",
          retrieved: "2026-11-13",
        },
        {
          claim:
            "SCC module 2 and the UK Addendum; 30 days' notice of a new sub-processor, model providers excepted; no persistent storage of API payloads after the request",
          url: "https://openrouter.ai/data-processing-agreement",
          sourceType: "FP",
          retrieved: "2026-11-13",
        },
        {
          claim:
            "Sub-processors Customer.io, Coinbase, Cloudflare, ClickHouse and Clerk, with Cloudflare serving the website and API",
          url: "https://trust.openrouter.ai/",
          sourceType: "FP",
          retrieved: "2026-11-13",
        },
        {
          claim:
            "Which endpoints of each model are zero retention, and which of those are Safety Retention",
          url: "https://openrouter.ai/api/v1/endpoints/zdr",
          sourceType: "FP",
          retrieved: "2026-11-13",
        },
      ],
      reviewBy: "2027-02-11",
    },
  });
