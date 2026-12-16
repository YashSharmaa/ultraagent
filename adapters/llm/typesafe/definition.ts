import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTypesafePort } from "./port";

/**
 * $0.042 per million input tokens, and output is free. Read from its models page, 2026-11-06, and
 * checked again 2026-11-10 with Jev 1.14 (observability plan 3.3.3): the table's date (OV7).
 */
const microsPerInputToken = 0.042;
export const typesafePriceBook = {
  readOn: "2026-11-10",
  validUntil: {},
} as const;

/**
 * TypeSafe's decision model, for quick questions and nothing else: it cannot write. Every value
 * here is what the evidence says and no more. The standard terms set no limit on how long content
 * is kept. TypeSafe offers zero retention to enterprise customers: a deployment that has it in
 * writing sets `activeForUs` to true and records its reference in `contractRef`, and drops the
 * `open-retention` exception. Until then policy keeps a person's words off this adapter outside a
 * market at status `internal`.
 */
export const typesafeDefinition: AdapterFor<"llm"> = defineAdapter({
  // Its own mapper (`port.ts`) reads a 401 or 403 as our key refused (`auth`) (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["TYPESAFE_API_KEY"],
  decideOnly: true,
  // Both ends of an idle connection, measured 2026-11-06: Cloudflare closes at 400 s.
  keepsIdleConnection: { origin: "https://api.typesafe.ai", ms: 350_000 },
  create: (deps) => createTypesafePort(typesafeDefinition.handling, deps),
  pricing: (usage) =>
    usage.kind === "model" &&
    usage.state === "finished" &&
    usage.inputTokens !== undefined
      ? Math.ceil(usage.inputTokens * microsPerInputToken)
      : undefined,
  handling: {
    adapterId: "typesafe",
    port: "llm",
    vendor: {
      kind: "third-party",
      name: "TypeSafe",
      legalEntity: "TypeSafe AI, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      verifiedBy: "none",
      note: "Its privacy policy says the services are hosted in the United States. Nothing binds a request to a place.",
    },
    atRest: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      note: "Taken from the same sentence about hosting. Where its backups and sub-processors sit is not stated.",
    },
    metadata: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      note: "Taken from the same sentence about hosting.",
    },
    tlsTermination: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Cloudflare answers at the edge nearest the caller, seen in Delhi on 2026-11-06.",
    },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing we read says who can see content, or from where.",
      conditions: [
        "Monitoring for fraud and abuse, which the master agreement lets it do with customer data in perpetuity",
      ],
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      // "As long as necessary", in the data processing addendum. No period is named anywhere.
      defaultContentDays: "no-fixed-limit",
      zdr: {
        available: true,
        // Offered to enterprise customers. A deployment that has it in writing sets this true,
        // records its reference in `contractRef` and drops the `open-retention` exception.
        activeForUs: false,
        carveOuts: [
          "customer data its master agreement lets it use in perpetuity for telemetry, abuse monitoring and legal compliance",
        ],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://typesafe.ai/legal/data-processing",
      signed: false,
      transferMechanisms: ["SCC", "UK-Addendum"],
    },
    subProcessors: {
      listUrl: "https://trust.typesafe.ai/subprocessors",
      noticeDays: null,
      lastReviewed: "2026-11-06",
    },
    namedExceptions: [
      {
        id: "open-retention",
        covers: ["retention"],
        note: "TypeSafe's standard terms keep content as long as necessary, with no fixed period, and its zero retention is not active until a deployment records an agreement for it here. A person's words go there at status internal only.",
      },
    ],
    features: {
      vision: {
        note: "PNG and JPEG, with both sides at least 280 px in our probes. TypeSafe says images are not ready for production, and one refused image fails the whole request.",
      },
    },
    evidence: [
      {
        claim:
          "No training or fine-tuning on Input, and the services are hosted in the United States",
        url: "https://typesafe.ai/legal/privacy-policy",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "Customer data is left out of any training dataset without consent, and may be used in perpetuity for telemetry, abuse monitoring and legal compliance (section 4.1)",
        url: "https://typesafe.ai/legal/mca",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "Personal data is retained for as long as necessary, with no fixed period (Annex, duration of processing)",
        url: "https://typesafe.ai/legal/data-processing",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim: "Zero data retention is offered to enterprise customers",
        url: "https://docs.typesafe.ai/legal.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "The same weights serve every account, and it is not trained on customer requests",
        url: "https://docs.typesafe.ai/models.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
