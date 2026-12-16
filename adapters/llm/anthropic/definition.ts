import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { checkAnthropicRoute, createAnthropicPort } from "./port";
import { claudeModelPrice } from "./prices";

/**
 * Claude from Anthropic directly. Its inference geography is US or global, and its
 * workspace geography US, so this serves no in-region promise outside the US. The adapter
 * sends `inference_geo: us` on every call, at 1.1x the price, so it can state the US at
 * all, and it reads back what the vendor reports. Values from
 * the vendor's own pages. A quick decision's framing line and the
 * route's notes are the registry's, so it is built with the reader (PRG203).
 */
export const anthropicDefinition: AdapterFor<"llm", AdapterDepsWithPrompts> =
  defineAdapter({
    // `classifyFailure` (`core/ports/llm-route/model.ts`) reads a 401 or 403 as our key refused (`auth`): Anthropic's 403 is the key's permission (RAP11).
    forbiddenIsTheKey: true,
    probe: {
      kind: "status-call",
      proves: ["ANTHROPIC_API_KEY"],
      // The models list: free, and it carries nobody's words.
      request: (env) => ({
        url: "https://api.anthropic.com/v1/models",
        headers: {
          "x-api-key": env.ANTHROPIC_API_KEY ?? "",
          "anthropic-version": "2023-06-01",
        },
      }),
    },
    requiredEnv: ["ANTHROPIC_API_KEY"],
    checkRoute: checkAnthropicRoute,
    create: (deps: AdapterDepsWithPrompts) => createAnthropicPort(deps),
    // `inference_geo: us` is billed at 1.1x the list.
    pricing: (usage) => claudeModelPrice(usage, 1.1),
    handling: {
      adapterId: "anthropic",
      port: "llm",
      vendor: {
        kind: "third-party",
        name: "Anthropic",
        legalEntity: "Anthropic PBC",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "US",
        scope: "country",
        enforcement: "config-flag",
        verifiedBy: "response-field",
        note: "Holds because inference_geo: us is on every request. A workspace can also restrict this, which the code cannot see.",
      },
      atRest: {
        geo: "US",
        scope: "country",
        enforcement: "config-flag",
        verifiedBy: "console",
        note: 'Workspace geo "us" is the only one available.',
      },
      metadata: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "No location is stated for account, billing and usage data.",
      },
      tlsTermination: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "Anthropic states nothing about where TLS ends.",
      },
      humanAccess: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "No statement found on where trust and safety reviewers sit.",
        conditions: ["Content flagged by automated trust and safety systems"],
      },
      training: {
        usesContentByDefault: false,
        disabledBy: "not-applicable",
      },
      requiredAttestations: [
        {
          id: "anthropic-org-data-sharing",
          check:
            "Claude Console, organization privacy settings: no development partner program or other opt-in that shares API data for training",
          expected: "Not enrolled",
        },
        // Even under zero retention, a chat Anthropic's trust and safety systems flag may be kept
        // up to 2 years, and forgetting cannot reach that copy. An internal stack is the only place
        // this may serve, and only once the operator has signed for it (EQ12, EQ61).
        {
          id: "anthropic-flagged-retention",
          check:
            "your own signed acceptance, as this deployment's operator, that Anthropic may keep a chat its trust and safety systems flag for up to 2 years, which forgetting cannot reach (EQ12)",
          expected: "Signed by the operator",
        },
      ],
      retention: {
        defaultContentDays: 30,
        zdr: {
          available: true,
          activeForUs: false,
          carveOuts: [
            "flagged-content-up-to-2-years",
            "legal-hold",
            "covered-models-excluded",
          ],
        },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://www.anthropic.com/legal/data-processing-addendum",
        signed: false,
        transferMechanisms: [],
      },
      subProcessors: {
        // The page is a script shell that could not be read, so its contents are unreviewed.
        listUrl: "https://trust.anthropic.com/subprocessors",
        noticeDays: null,
        lastReviewed: "2026-11-04",
      },
      namedExceptions: [],
      features: {
        vision: {
          note: "Images reach the model as content. Endpoint processing such as image transcoding follows the workspace geo.",
        },
      },
      evidence: [
        {
          claim:
            'inference_geo is "us" or "global", usage.inference_geo reports where a call ran, and workspace geo "us" is the only one available',
          url: "https://platform.claude.com/docs/en/manage-claude/data-residency",
          sourceType: "FP",
          retrieved: "2026-11-04",
        },
        {
          claim:
            "ZDR is by arrangement per organization. Flagged content can be kept up to 2 years regardless. Fable and Mythos models are excluded from ZDR",
          url: "https://platform.claude.com/docs/en/manage-claude/api-and-data-retention",
          sourceType: "FP",
          retrieved: "2026-11-04",
        },
        {
          claim:
            "Commercial API data is not used for training by default, unless feedback is sent or an organization opts in",
          url: "https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training",
          sourceType: "FP",
          retrieved: "2026-11-04",
        },
        {
          claim: "Commercial data is deleted within 30 days",
          url: "https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data",
          sourceType: "FP",
          retrieved: "2026-11-04",
        },
      ],
      reviewBy: "2027-02-02",
    },
  });
