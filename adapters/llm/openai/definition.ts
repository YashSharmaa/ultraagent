import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { checkOpenaiRoute } from "./efforts";
import { createOpenaiPort } from "./port";
import { openaiModelPrice } from "./prices";

/**
 * Direct OpenAI, the launch LLM. Every value comes from
 * the vendor's own pages. Processing is GLOBAL:
 * this adapter makes no in-region claim, and a market has to allow that outright. A quick
 * decision's framing line and the route's notes are the registry's, so it is built with the reader
 * (PRG203).
 */
export const openaiDefinition: AdapterFor<"llm", AdapterDepsWithPrompts> =
  defineAdapter({
    // Its own mapper (`port.ts`, and `classifyFailure` in `core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`), and no 403 of OpenAI's is about a person (RAP11).
    forbiddenIsTheKey: true,
    probe: {
      kind: "status-call",
      proves: ["OPENAI_API_KEY"],
      // The models list: free, and it carries nobody's words.
      request: (env) => ({
        url: "https://api.openai.com/v1/models",
        headers: { authorization: `Bearer ${env.OPENAI_API_KEY ?? ""}` },
      }),
    },
    requiredEnv: ["OPENAI_API_KEY"],
    // Its edge closed an idle connection at 400 s, measured from one laptop on 2026-11-06.
    keepsIdleConnection: { origin: "https://api.openai.com", ms: 350_000 },
    create: (deps: AdapterDepsWithPrompts) =>
      createOpenaiPort(openaiDefinition.handling, deps),
    pricing: openaiModelPrice,
    checkRoute: checkOpenaiRoute,
    handling: {
      adapterId: "openai",
      port: "llm",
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
        note: "Schemas, account data, billing and usage are system data and can sit anywhere.",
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
          note: "Content can sit in abuse logs for up to 30 days until retention approval is live.",
        },
      ],
      features: {
        decisions: {
          note: "POST /v1/decisions keeps no application state and rejects the store parameter with a 400 (ran 2026-11-04). Abuse logs follow the default retention.",
        },
        vision: {
          note: "Image and file inputs are scanned for CSAM. Flagged images are retained for review even under ZDR.",
        },
        background: {
          breaksZdr: true,
          note: "Response data sits on disk about 10 minutes even with store: false.",
        },
        web_search: {
          namedExceptions: [
            {
              id: "public-web",
              covers: [],
              note: "Pages fetched live go to third-party sites.",
            },
          ],
        },
        computer_use: {
          breaksZdr: true,
          note: "Screenshots are image input, and flagged items are retained for manual review.",
        },
      },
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
