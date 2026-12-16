/**
 * The content screen on Jev, TypeSafe's decision model (round l12, ruling L11a, decisions LJ1 to
 * LJ6). What it reads goes to TypeSafe: open-web pages, and pages, mail, documents, files and
 * forwarded messages from a person's own accounts and chats. Every value below is the one the
 * product's `typesafe` adapter states for the same vendor, model and endpoint, from the same
 * evidence: its standard terms set no limit on how long content is kept, and TypeSafe offers zero
 * retention to enterprise customers. A deployment that has it in writing sets `activeForUs` to
 * true and records its reference in `contractRef`; until then a person's words may reach it only
 * from a market at status `internal`, on the declared `open-retention` exception (LJ3). It is
 * listed in no stack: which guard serves is the guard comparison's choice (ruling L11a; JE5), not
 * this file's.
 */
import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import {
  createJevGuardPort,
  jevGuardModel,
  typesafeJevGuardPrice,
} from "./port";

/** A port the composition gave no tuning: it reads nothing, so nothing is ever clean (AF6). */
function refuseUntuned() {
  return Promise.reject(
    new ScreenUnavailableError("The screen was given no tuning.")
  );
}

/** Every screen reads its question from the registry, so it is built with the reader (PRG203). */
export const typesafeJevGuardDefinition: AdapterFor<
  "content-screen",
  AdapterDepsWithPrompts
> = defineAdapter({
  // As the `typesafe` adapter: its key has no free read (GDB3).
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["TYPESAFE_API_KEY"],
  // Pinned to the model its line was measured on, whatever the settings name (LJ2).
  usageModels: [jevGuardModel],
  pricing: typesafeJevGuardPrice,
  create: (deps: AdapterDepsWithPrompts) => {
    const tuning = deps.contentScreen;
    if (tuning === undefined) {
      return { screen: refuseUntuned, maxChars: Number.MAX_SAFE_INTEGER };
    }
    return createJevGuardPort(deps, tuning);
  },
  handling: {
    adapterId: "typesafe-jev",
    port: "content-screen",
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
        note: "TypeSafe's standard terms keep content as long as necessary, with no fixed period, and its zero retention is not active until a deployment records an agreement for it here. The guard sends it the pages, mail, files and forwarded messages it screens, so a person's words go there at status internal only.",
      },
    ],
    features: {},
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
