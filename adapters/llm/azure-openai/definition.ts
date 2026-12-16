import type { DataHandlingInput } from "@core/control-plane/types";
import { defineAdapter } from "@core/ports/common";
import type {
  AdapterDepsWithPrompts,
  CredentialProbe,
} from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { azureAuModelPrice } from "./prices";
import {
  anyOffering,
  auOffering,
  endpointOrigin,
  euOffering,
} from "./offerings";
import { checkAzureRoute, createAzureOpenaiPort } from "./port";

const requiredEnv = ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"] as const;
const usableEnv = {
  AZURE_OPENAI_ENDPOINT: (value: string) => endpointOrigin(value) !== undefined,
} as const;

/**
 * The resource's models list on the v1 API, which the port's own `${origin}/openai` base reaches:
 * free, and it carries nobody's words (decision GDB3). One read proves the key against its endpoint.
 */
const azureProbe = {
  kind: "status-call",
  proves: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"],
  request: (env) => {
    const origin = endpointOrigin(env.AZURE_OPENAI_ENDPOINT ?? "");
    if (origin === undefined) {
      throw new Error("AZURE_OPENAI_ENDPOINT is not an Azure endpoint.");
    }
    return {
      url: `${origin}/openai/v1/models`,
      headers: { "api-key": env.AZURE_OPENAI_API_KEY ?? "" },
    };
  },
} as const satisfies CredentialProbe;

const microsoft = {
  kind: "third-party",
  name: "Microsoft",
  legalEntity: "Microsoft Corporation",
  parentJurisdiction: "US",
} as const;

const anywhere = {
  geo: "GLOBAL",
  scope: "global",
  enforcement: "none",
} as const;

const metadata = {
  ...anywhere,
  note: "Billing, usage and resource configuration. No location is stated for them.",
} as const;

const tlsTermination = {
  ...anywhere,
  note: "Microsoft states nothing about where TLS ends for a resource's hostname.",
} as const;

const training = {
  usesContentByDefault: false,
  disabledBy: "not-applicable",
} as const;

const retention: Readonly<DataHandlingInput["retention"]> = {
  // The abuse store's duration is stated nowhere on the pages read.
  defaultContentDays: "unknown",
  zdr: {
    available: true,
    activeForUs: false,
    requiredParams: { store: false },
    carveOuts: [
      "modified-abuse-monitoring-is-limited-access",
      "automated-review-remains",
    ],
  },
  metadataDays: "unknown",
};

const dpa: Readonly<DataHandlingInput["dpa"]> = {
  url: "https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA",
  signed: false,
  transferMechanisms: [],
};

const subProcessors = {
  listUrl: "https://go.microsoft.com/fwlink/?linkid=2096306",
  // "at least six months in advance", on the page that links this list.
  noticeDays: 180,
  lastReviewed: "2026-11-04",
} as const;

const features: Readonly<DataHandlingInput["features"]> = {
  vision: {
    note: "Prompts and completions are evaluated in real time for harmful content.",
  },
  background: {
    breaksZdr: true,
    note: "Not used. Stateful features keep message history in the resource.",
  },
  bing_grounding: {
    forbiddenIn: ["GLOBAL"],
    note: "Bing grounding and web search leave the DPA and the geo boundary.",
  },
};

const noTrainingEvidence = {
  claim:
    'Prompts and completions are "NOT available to OpenAI", not used for training, and the models are stateless',
  url: "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

const statefulEvidence = {
  claim:
    "The Responses API stores message history unless told not to, so store: false is on every call",
  url: "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

const abuseEvidence = {
  claim:
    "Abuse monitoring stores flagged prompts in the resource's geography for human review. Modified abuse monitoring is limited access. The duration is not stated",
  url: "https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/abuse-monitoring",
  sourceType: "FP",
  retrieved: "2026-11-04",
} as const;

/**
 * Any Azure deployment, Global included, which "may be processed in any Azure region".
 * It promises nothing about place, so it is only for a market that allows that outright. A quick
 * decision's framing line and the route's notes are the registry's, so each of these is built with
 * the reader (PRG203).
 */
export const azureOpenaiDefinition: AdapterFor<"llm", AdapterDepsWithPrompts> =
  defineAdapter({
    // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): Azure's 403 is the resource's own access (RAP11).
    forbiddenIsTheKey: true,
    probe: azureProbe,
    requiredEnv,
    usableEnv,
    checkRoute: (spec) => checkAzureRoute(anyOffering, spec),
    create: (deps: AdapterDepsWithPrompts) =>
      createAzureOpenaiPort(azureOpenaiDefinition.handling, deps, anyOffering),
    handling: {
      adapterId: "azure-openai",
      port: "llm",
      vendor: microsoft,
      processing: {
        ...anywhere,
        note: "A Global deployment may run in any Azure region. Nothing here narrows that.",
      },
      atRest: {
        ...anywhere,
        note: "The geography of whichever resource the endpoint names, which this declaration cannot know.",
      },
      metadata,
      tlsTermination,
      humanAccess: {
        ...anywhere,
        note: "Reviewers are stated to be in the EEA for EEA deployments only.",
        conditions: ["Flagged prompts and completions, by Microsoft employees"],
      },
      training,
      retention,
      dpa,
      subProcessors,
      namedExceptions: [],
      features,
      evidence: [
        noTrainingEvidence,
        statefulEvidence,
        abuseEvidence,
        {
          claim:
            'For a Global deployment, prompts and responses "may be processed in any geography"',
          url: "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy",
          sourceType: "FP",
          retrieved: "2026-11-04",
        },
      ],
      reviewBy: "2027-02-02",
    },
  });

/**
 * A Data Zone deployment in an EU resource. The seed registry calls this `contract`, which
 * means a signed term exists. None does, so this says `config-flag`, and it never passes a
 * market that asks for endpoint-bound. The zone is stated as EEA+CH because one Microsoft
 * page lets it include Norway and Switzerland and add regions without notice.
 */
export const azureOpenaiEuDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): Azure's 403 is the resource's own access (RAP11).
  forbiddenIsTheKey: true,
  probe: azureProbe,
  requiredEnv,
  usableEnv,
  family: "azure-openai",
  checkRoute: (spec) => checkAzureRoute(euOffering, spec),
  create: (deps: AdapterDepsWithPrompts) =>
    createAzureOpenaiPort(azureOpenaiEuDefinition.handling, deps, euOffering),
  handling: {
    adapterId: "azure-openai-eu",
    port: "llm",
    vendor: microsoft,
    processing: {
      geo: "EEA+CH",
      scope: "bloc",
      enforcement: "config-flag",
      verifiedBy: "none",
      note: "True only for a Data Zone deployment, a setting the data plane cannot see. The zone may change without notice.",
    },
    atRest: {
      geo: "EEA+CH",
      scope: "bloc",
      enforcement: "config-flag",
      verifiedBy: "none",
      note: "The resource's geography. Microsoft's pages conflict on what \"geography\" means, so the attestation below records its written answer.",
    },
    metadata,
    tlsTermination,
    humanAccess: {
      geo: "EEA+CH",
      scope: "bloc",
      enforcement: "none",
      note: "Microsoft says reviewers are in the EEA for EEA deployments. A resource must be in the EEA for this to hold.",
      conditions: ["Flagged prompts and completions, by Microsoft employees"],
    },
    training,
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    requiredAttestations: [
      {
        id: "azure-eu-data-zone",
        check:
          "Azure portal: every deployment this stack names is Data Zone Standard or Provisioned, in a resource in an EEA region, named after its model. And Microsoft's written answer on what geography means for that resource",
        expected: "Confirmed",
      },
    ],
    evidence: [
      noTrainingEvidence,
      statefulEvidence,
      abuseEvidence,
      {
        claim:
          "A DataZone deployment in an EU resource may process in any EU member nation, and data at rest stays in the customer-designated geography",
        url: "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          'The EU Data Zone "can include... Norway and Switzerland", and regions can be added "without prior notice"',
        url: "https://learn.microsoft.com/en-us/azure/ai-foundry/foundry-models/concepts/deployment-types",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});

/**
 * A Standard or Regional Provisioned deployment in Australia East. The seed registry says
 * to keep this ineligible until one real deployment works, because the pay-per-token cell
 * has no price and no meter. The attestation is how it stays ineligible until then.
 */
export const azureOpenaiAuDefinition: AdapterFor<
  "llm",
  AdapterDepsWithPrompts
> = defineAdapter({
  // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): Azure's 403 is the resource's own access (RAP11).
  forbiddenIsTheKey: true,
  probe: azureProbe,
  requiredEnv,
  usableEnv,
  family: "azure-openai",
  checkRoute: (spec) => checkAzureRoute(auOffering, spec),
  // Australia East's Global Standard meter for gpt-5.6-sol.
  pricing: azureAuModelPrice,
  create: (deps: AdapterDepsWithPrompts) =>
    createAzureOpenaiPort(azureOpenaiAuDefinition.handling, deps, auOffering),
  handling: {
    adapterId: "azure-openai-au",
    port: "llm",
    vendor: microsoft,
    processing: {
      geo: "country:AU",
      scope: "country",
      enforcement: "endpoint-bound",
      verifiedBy: "none",
      note: "Within the resource's geography, between regions in it. Holds only for a Regional deployment type, as attested below.",
    },
    atRest: {
      geo: "country:AU",
      scope: "country",
      enforcement: "endpoint-bound",
      verifiedBy: "none",
      note: "One Microsoft page lists Australia East's geography as Australia, and another defines geographies far wider. The attestation records the written answer.",
    },
    metadata,
    tlsTermination,
    humanAccess: {
      ...anywhere,
      note: "Reviewers are stated to be in the EEA for EEA deployments only. Nothing is stated for Australia.",
      conditions: ["Flagged prompts and completions, by Microsoft employees"],
    },
    training,
    retention,
    dpa,
    subProcessors,
    namedExceptions: [],
    features,
    requiredAttestations: [
      {
        id: "azure-au-regional",
        check:
          "Azure portal: every deployment this stack names is Standard or Regional Provisioned in Australia East, named after its model, and one real call has succeeded on it. And Microsoft's written answer on what geography means for that resource",
        expected: "Confirmed",
      },
    ],
    evidence: [
      noTrainingEvidence,
      statefulEvidence,
      abuseEvidence,
      {
        claim:
          "Standard and Regional Provisioned stay in the customer-specified geography. gpt-5.6-sol is listed as Standard in Australia East",
        url: "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "No per-token Regional meter for gpt-5.6-sol in Australia East, so the offer may not be purchasable until one deployment proves it",
        url: "https://prices.azure.com/api/retail/prices",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
