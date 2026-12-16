import type { DataHandlingInput } from "@core/control-plane/types";
import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { bedrockUplift, claudeModelPrice } from "./prices";
import {
  anyOffering,
  auOffering,
  euOffering,
  regionUsable,
  ukOffering,
} from "./offerings";
import { checkBedrockRoute, createBedrockAnthropicPort } from "./port";

const requiredEnv = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_REGION",
] as const;

const amazon = {
  kind: "third-party",
  name: "Amazon Web Services",
  legalEntity: "Amazon Web Services, Inc.",
  parentJurisdiction: "US",
} as const;

const anywhere = {
  geo: "GLOBAL",
  scope: "global",
  enforcement: "none",
} as const;

const metadata = {
  ...anywhere,
  note: "Billing and diagnostic logs, including resource names. No location is stated for them.",
} as const;

const tlsTermination = {
  ...anywhere,
  note: "The hostname is regional, and AWS states nothing about where TLS ends.",
} as const;

const humanAccess: Readonly<DataHandlingInput["humanAccess"]> = {
  ...anywhere,
  note: "Zero operator access, apart from the two conditions below, and no location is stated for those.",
  conditions: [
    "Apparent CSAM in image inputs or outputs may be stored and reviewed",
    "Models that require aws_review, which the retention check refuses",
  ],
};

const training = {
  usesContentByDefault: false,
  disabledBy: "not-applicable",
} as const;

const retention: Readonly<DataHandlingInput["retention"]> = {
  // Refused unless the account's mode is none, and a model that needs more returns an error.
  defaultContentDays: 0,
  zdr: {
    available: true,
    activeForUs: false,
    carveOuts: ["csam-image-review"],
  },
  metadataDays: "unknown",
};

const dpa: Readonly<DataHandlingInput["dpa"]> = {
  url: "https://aws.amazon.com/compliance/gdpr-center/",
  signed: false,
  transferMechanisms: [],
};

const subProcessors = {
  listUrl: "https://aws.amazon.com/compliance/sub-processors/",
  noticeDays: 30,
  lastReviewed: "2026-11-04",
} as const;

const features: Readonly<DataHandlingInput["features"]> = {
  vision: {
    note: "Image inputs are scanned for apparent CSAM.",
    namedExceptions: [
      {
        id: "abuse-carveout",
        covers: [],
        note: "Apparent CSAM may be stored and reviewed. No location is stated for that.",
      },
    ],
  },
};

const requiredAttestations = [
  {
    id: "bedrock-invocation-logging",
    check:
      "AWS console, Amazon Bedrock settings, in this deployment's Region: model invocation logging, which would write every prompt to the account's own logs",
    expected: "Disabled",
  },
] as const;

const retentionEvidence = {
  claim:
    'Retention is a setting per Region. Under "none" nothing is written to durable storage or shared with the provider, and a model that requires retention returns an error',
  url: "https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

const operatorEvidence = {
  claim:
    "Zero operator access, subject to model-specific abuse detection and CSAM detection. Fable is the only Claude model listed as retaining traffic",
  url: "https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

const providerEvidence = {
  claim:
    "Model providers do not have access to customer prompts and completions",
  url: "https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

const evidence = [
  retentionEvidence,
  operatorEvidence,
  providerEvidence,
] as const;

/**
 * Claude on Bedrock with no promise about place, such as a `global.` profile, which
 * routes anywhere. It is for a market that allows that outright. A quick decision's framing line
 * and the route's notes are the registry's, so each of these is built with the reader (PRG203).
 */
export const bedrockAnthropicDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): AWS answers a bad or unpermitted key with 403 (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.signed,
  requiredEnv,
  usableEnv: { AWS_REGION: (value) => regionUsable(anyOffering, value) },
  checkRoute: (spec) => checkBedrockRoute(anyOffering, spec),
  create: (deps: AdapterDepsWithPrompts) =>
    createBedrockAnthropicPort(deps, anyOffering),
  // A `global.` profile at the list, and a `us.` one at 10% more (EQ61).
  pricing: (usage) => claudeModelPrice(usage, bedrockUplift(usage.model)),
  handling: {
    adapterId: "bedrock-anthropic",
    port: "llm",
    vendor: amazon,
    processing: {
      ...anywhere,
      verifiedBy: "cloudtrail",
      note: "Whatever the route's model id and AWS_REGION make it. This declaration does not narrow it.",
    },
    atRest: {
      ...anywhere,
      note: "Nothing is kept under mode none. A carve-out is stored in the destination Region, whichever that is.",
    },
    metadata,
    tlsTermination,
    humanAccess,
    training,
    requiredAttestations: [...requiredAttestations],
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    evidence: [...evidence],
    reviewBy: "2027-02-02",
  },
});

/** The `eu.` profile from an EU Region, which routes between EU Regions only. */
export const bedrockAnthropicEuDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): AWS answers a bad or unpermitted key with 403 (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.signed,
  requiredEnv,
  usableEnv: { AWS_REGION: (value) => regionUsable(euOffering, value) },
  family: "bedrock-anthropic",
  checkRoute: (spec) => checkBedrockRoute(euOffering, spec),
  create: (deps: AdapterDepsWithPrompts) =>
    createBedrockAnthropicPort(deps, euOffering),
  // Bedrock's regional endpoints are 10% over the list.
  pricing: (usage) => claudeModelPrice(usage, 1.1),
  handling: {
    adapterId: "bedrock-anthropic-eu",
    port: "llm",
    vendor: amazon,
    processing: {
      geo: "EU",
      scope: "bloc",
      enforcement: "endpoint-bound",
      verifiedBy: "cloudtrail",
      note: "Frankfurt, Stockholm, Milan, Spain, Ireland and Paris. Any other source Region, London and Zurich included, is refused.",
    },
    atRest: {
      geo: "EU",
      scope: "bloc",
      enforcement: "endpoint-bound",
      note: "Nothing is kept under mode none. A carve-out is stored in the destination Region.",
    },
    metadata,
    tlsTermination,
    humanAccess,
    training,
    requiredAttestations: [...requiredAttestations],
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    evidence: [
      ...evidence,
      {
        claim:
          "eu. from an EU source routes between EU Regions. From London it adds London, and from Zurich it adds Zurich",
        url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-5.html",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});

/** The bare Opus 5.5 id in London, the only model that stays in the UK. */
export const bedrockAnthropicUkDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): AWS answers a bad or unpermitted key with 403 (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.signed,
  requiredEnv,
  usableEnv: { AWS_REGION: (value) => regionUsable(ukOffering, value) },
  family: "bedrock-anthropic",
  checkRoute: (spec) => checkBedrockRoute(ukOffering, spec),
  create: (deps: AdapterDepsWithPrompts) =>
    createBedrockAnthropicPort(deps, ukOffering),
  // Bedrock's regional endpoints are 10% over the list.
  pricing: (usage) => claudeModelPrice(usage, 1.1),
  handling: {
    adapterId: "bedrock-anthropic-uk",
    port: "llm",
    vendor: amazon,
    processing: {
      geo: "country:GB",
      scope: "country",
      enforcement: "endpoint-bound",
      verifiedBy: "cloudtrail",
      note: "In-Region in London. The eu. profile from London leaves the UK, so it is refused here.",
    },
    atRest: {
      geo: "country:GB",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Nothing is kept under mode none. A carve-out is stored in the destination Region.",
    },
    metadata,
    tlsTermination,
    humanAccess,
    training,
    requiredAttestations: [...requiredAttestations],
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    evidence: [
      ...evidence,
      {
        claim:
          "In-Region inference with the bare model ID is available in eu-west-2 (London) only",
        url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-opus-5-5.html",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});

/** The `au.` profile from Sydney or Melbourne, which routes between those two only. */
export const bedrockAnthropicAuDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): AWS answers a bad or unpermitted key with 403 (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.signed,
  requiredEnv,
  usableEnv: { AWS_REGION: (value) => regionUsable(auOffering, value) },
  family: "bedrock-anthropic",
  checkRoute: (spec) => checkBedrockRoute(auOffering, spec),
  create: (deps: AdapterDepsWithPrompts) =>
    createBedrockAnthropicPort(deps, auOffering),
  // Bedrock's regional endpoints are 10% over the list.
  pricing: (usage) => claudeModelPrice(usage, 1.1),
  handling: {
    adapterId: "bedrock-anthropic-au",
    port: "llm",
    vendor: amazon,
    processing: {
      geo: "country:AU",
      scope: "country",
      enforcement: "endpoint-bound",
      verifiedBy: "cloudtrail",
      note: "Sydney and Melbourne only.",
    },
    atRest: {
      geo: "country:AU",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Nothing is kept under mode none. A carve-out is stored in the destination Region.",
    },
    metadata,
    tlsTermination,
    humanAccess,
    training,
    requiredAttestations: [...requiredAttestations],
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    evidence: [
      ...evidence,
      {
        claim: "au. routes between Sydney and Melbourne only",
        url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-5.html",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
