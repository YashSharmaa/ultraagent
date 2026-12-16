/**
 * The one source of truth for control-plane and data-handling types. Types are
 * derived from these schemas so config, adapters and decisions cannot disagree.
 * Adapters may import this file; they may not import the decision functions.
 */
import { z } from "zod";
import { auditTierMonths, telemetryRetention } from "../audit/retention";
import { formats } from "../ports/formats";
import {
  ladderRegimeSchema,
  regimeIdSchema,
  unreviewedRegimeId,
} from "../compliance/regime";
import {
  ageCopy,
  crisisCopy,
  crisisProtocolPage,
  healthCopy,
  healthPolicyPage,
  proactiveCopy,
  termsPage,
} from "./copy-defaults";
import { domainKeySchema, domainPolicySchema } from "../browser/domains";
import { rightsCopySchema } from "../rights/copy";
import { appCopySchema } from "../app/copy";
import { helpCopySchema } from "../proactive/help";
import { monitorCopySchema } from "../monitors/model";
import { automationCopySchema } from "../automations/copy";
import { boardCopySchema, touchesCopySchema } from "../living/copy";
import { errandCopySchema } from "../errands/copy";
import { channelsCopySchema } from "../identity/copy";
import { presenceCopySchema } from "../presence/parking";
import { groupCopySchema } from "../groups/copy";
import { circleCopySchema } from "../circles/copy";
import { peopleCopySchema } from "../circles/people-copy";
import { introCopySchema } from "../turn/intro";
import { betaCopySchema, usageCountsNeedNotice } from "../beta/copy";
import { portalCopySchema } from "../portal/copy";
import {
  statusBoardCopySchema,
  statusComponentNamesSchema,
} from "../status/copy";
import { guideCopySchema } from "../turn/abilities";
import { eqCopySchema } from "../turn/eq/copy";
import { greetingCopySchema } from "../turn/greetings";
import { claimsToBeHuman } from "../turn/output-guard";

/** Ports wired so far. Adding a port here makes it nameable in config and rules. */
export const portIdSchema = z.enum([
  "llm",
  "channel",
  "voice",
  "search",
  "page-read",
  "browser",
  "mail",
  "calendar",
  "contacts",
  "connector",
  // A connected Slack's channels and direct messages, and a Notion's shared pages (wave 4, B).
  "team-chat",
  "notes",
  // A CRM the person connected, HubSpot first (wave 7, 7G): records read, notes and changes asked.
  "crm",
  // A marketing tool on the same sign-in, HubSpot's first (B2HSM1): lists, emails, campaigns and
  // forms read, and an email draft after a yes on its exact words, never sent.
  "marketing",
  // A person's other apps through a connection service's catalogue (the apps plan, CMB3): reads
  // when asked, every change asked first, nothing kept here. Founders only at `internal` (CMB5).
  "apps",
  // A social network's official API, LinkedIn first (wave 8, 8G): who they are, and a post after
  // a yes on its exact words. Off at every status until the founders confirm N21.
  "social",
  // Wave 9 (9E, WA1 to WA9): Google Docs, Sheets and Slides through `drive.file`; Google Tasks;
  // Granola's meeting notes, Linear's issues and GitHub's, each by a key on our own page.
  "files",
  "tasks",
  "meeting-notes",
  "issues",
  "code-host",
  // A payments processor's payouts to their bank, read only (9B, MO13): Stripe first.
  "payouts",
  // A video shared as a link, read from its own page, YouTube first (wave 8, 8C; decision AC4).
  "video-links",
  "payments",
  "media",
  "blob",
  "telemetry",
  "anchor",
  "age",
  // Making a file someone asked for, and a picture where a market allows it.
  "document",
  "image",
  // Booking: each vertical is a chain of its own, direct API first and a deep link last.
  "flights",
  "stays",
  "reservations",
  "places",
  // Today's and tomorrow's weather from a forecast API, ahead of the web (decision KH6).
  "weather",
  // Reaction GIFs from a GIF library, by the vendor's own address (decision MCH6).
  "gifs",
  // Made sound and cleaned recordings (B5, MNS4).
  "sound",
  "rides",
  "tickets",
  // The agent's own email address: forwarded mail in, and mail it sends with a yes (wave 4, C).
  "agent-mail",
  // A machine for a code job, on a gVisor runner in the cell, behind `features.codeExecution`
  // (workspace round, decision HX30). Only the code agent's sandbox opens one.
  "compute",
  // Round two (R2X). A phone call's carrier (Twilio, Plivo, Exotel, Telnyx, any SIP trunk) and
  // the voice on the call, ElevenLabs' agents first (VOX6, VOX7). Off until keys and a number exist.
  "telephony",
  "call-agent",
  // A processor that charges a token the person saved on its own page, under their mandate (PM7).
  // Behind `features.paymentRails`, off everywhere.
  "mandate-payments",
  // Screens untrusted text for orders aimed at an assistant (GU1; on OpenAI since round l12, LG1).
  "content-screen",
  // Memory search's embedder and reranker, and scanned pages read (MX1, MX13; on OpenAI since round
  // l12, LM1 and LO1; the local adapters stay selectable, L4).
  "memory-search",
  "ocr",
  // Round 2b (decision MKI1): an order placed on demand, one chain per vertical (food delivery,
  // groceries and quick commerce, a ride requested through a partner), an appointment, a
  // parcel's tracking and a store order's after-sale steps. Every chain ships empty or off.
  "food",
  "groceries",
  "ride-orders",
  "appointments",
  "parcels",
  "store-orders",
  // Other agents over A2A (agent protocols, P4 and P5; AGP5, AGP6): a card read and verified at the
  // domain a person names, a message after their yes, and an inbound caller's origin proved.
  "agent-peers",
  // A six-digit code by text message to a number typed on the sign-up page, proving it before any
  // chat link is shown (the founder, 2026-11-26; SMS2). Off until a verification service's keys.
  "sms-code",
]);
export type PortId = z.infer<typeof portIdSchema>;

export const channelIdSchema = z.enum([
  "telegram",
  "imessage",
  "whatsapp",
  "simulator",
  // The framework's own channel, in an evaluation on a development server. It has no adapter
  // behind the channel port, only a toggle, and no person reaches it.
  "web",
]);
export type ChannelId = z.infer<typeof channelIdSchema>;

/** Channels that are toggled per market but carried by no adapter on the channel port. */
export const adapterlessChannels: ReadonlySet<ChannelId> = new Set(["web"]);

const effectClassSchema = z.enum(["read", "reversible", "irreversible"]);
export type EffectClass = z.infer<typeof effectClassSchema>;

export const llmRouteSchema = z.enum([
  "triage",
  "reply",
  "coordinator",
  "deep",
  "browserWorker",
  "vision",
  "transcribe",
  "compaction",
  "memory",
  // Asks whether what a worker says stands up, and nothing else: it only ever gets `decide`.
  "judge",
]);
export type LlmRoute = z.infer<typeof llmRouteSchema>;

/**
 * The families of quick questions, each with its own chain per market. `message` is the one
 * bundle every message gets, `picture` a look at a picture in a request of its own, because one
 * refused image fails everything in a request, `safety` the danger and age questions asked on
 * their own, and `second_reading` the narrower question a plain statement of age takes.
 */
export const decideFamilySchema = z.enum([
  "message",
  "picture",
  "safety",
  "second_reading",
  // What a worker claims against what the system saw, and what a reply says against what was said.
  "judge",
]);
export type DecideFamily = z.infer<typeof decideFamilySchema>;

const identifierSchema = z.string().regex(/^[a-z0-9][a-zA-Z0-9_-]*$/u);
/**
 * What a market is called: a country or a group in lower case, a sub-national key such as
 * `us-ny`, or one of the three tables a country inherits from. A plain string on purpose:
 * a market is whatever the config lists, and a lookup that finds nothing denies.
 */
const marketIdSchema = z
  .string()
  .regex(/^(?:[a-z][a-z0-9-]*|__default__|__held__|__deny__)$/u);
export type MarketId = z.infer<typeof marketIdSchema>;
const adapterIdSchema = identifierSchema;

const countryCodeSchema = z.string().regex(/^[A-Z]{2}$/u);

export const jsonValueSchema = z.json();
export type JsonValue = z.infer<typeof jsonValueSchema>;
export const jsonObjectSchema = z.record(z.string(), jsonValueSchema);
export type JsonObject = z.infer<typeof jsonObjectSchema>;

// Geography -----------------------------------------------------------------

/** A location a market can allow. UNKNOWN is deliberately not part of this. */
const allowableGeoSchema = z.union([
  z.enum(["EU", "EEA+CH", "UK", "AU", "US", "APAC", "GLOBAL"]),
  z.templateLiteral(["country:", countryCodeSchema]),
]);
export type AllowableGeo = z.infer<typeof allowableGeoSchema>;

/**
 * A location an adapter can claim.
 * - UNKNOWN always fails a location check. Nobody can allow it.
 * - CELL means "wherever this deployment runs", valid for first-party code only.
 * - NONE means nothing is kept, valid for an at-rest claim only.
 */
const geoSchema = z.union([
  allowableGeoSchema,
  z.enum(["UNKNOWN", "CELL", "NONE"]),
]);
export type Geo = z.infer<typeof geoSchema>;

const enforcementSchema = z.enum([
  "endpoint-bound", // the vendor documents the hostname as the boundary, and it fails instead of falling back
  "contract", // a signed term exists and is referenced
  "config-flag", // true only if a flag or setting is applied
  "best-effort", // the vendor says hint or latency only
  "none",
]);
export type Enforcement = z.infer<typeof enforcementSchema>;

const locationClaimSchema = z.strictObject({
  geo: geoSchema,
  scope: z.enum(["country", "bloc", "global"]),
  enforcement: enforcementSchema,
  verifiedBy: z
    .enum(["response-field", "cloudtrail", "console", "none"])
    .optional(),
  note: z.string().optional(),
});
export type LocationClaim = z.infer<typeof locationClaimSchema>;

const namedExceptionIdSchema = z.enum([
  "channel-platform",
  "public-web",
  "user-connector",
  "abuse-carveout",
  "open-retention",
  // A seller, booking service or directory someone is dealing with gets a query with nothing of
  // theirs in it, or the details they approved for that seller.
  "chosen-seller",
  // A service that states no storage region, for the founders' own testing: the engine applies
  // it only at status `internal`, whatever a market lists (the apps round, CMB1a, decision CML10).
  "founders-test",
]);
export type NamedExceptionId = z.infer<typeof namedExceptionIdSchema>;

/** Claims a named exception may waive, when the market lists that exception. */
const waivableClaimSchema = z.enum([
  "processing",
  "atRest",
  "metadata",
  "training",
  "retention",
]);
export type WaivableClaim = z.infer<typeof waivableClaimSchema>;

/**
 * "This data path leaves our control for a named reason." The market must list
 * the exception. Each use writes a decision row, and `covers` says exactly which
 * claims it asks to waive. An empty `covers` waives nothing and still needs the
 * listing. What each id can waive at all is fixed in the engine, not here.
 */
const namedExceptionUseSchema = z.strictObject({
  id: namedExceptionIdSchema,
  covers: z.array(waivableClaimSchema),
  note: z.string().min(1),
});
export type NamedExceptionDeclaration = z.infer<typeof namedExceptionUseSchema>;

const policyGatedSchema = z.strictObject({
  allowedCountries: z.array(countryCodeSchema),
  source: z.string().min(1),
});

const featureHandlingSchema = z.strictObject({
  processing: locationClaimSchema.optional(),
  atRest: locationClaimSchema.optional(),
  metadata: locationClaimSchema.optional(),
  breaksZdr: z.boolean().optional(),
  forbiddenIn: z.array(allowableGeoSchema).optional(),
  policyGated: policyGatedSchema.optional(),
  namedExceptions: z.array(namedExceptionUseSchema).optional(),
  note: z.string().optional(),
});

const requiredParamsSchema = jsonObjectSchema.optional();

/**
 * The data-handling declaration. Never collapse these claims into one region
 * field, and never state anything stronger than the evidence.
 */
/**
 * What a slot's declaration gives as its vendor's legal entity while no vendor is chosen. Nobody's
 * data can have gone to one, so no receipt or reply ever names it (decision Y2).
 */
export const vendorNotChosen = "Not chosen";

/** Whether a declaration names a vendor someone actually chose, rather than an empty slot. */
export function vendorIsChosen(vendor: { readonly legalEntity: string }) {
  return vendor.legalEntity !== vendorNotChosen;
}

export const dataHandlingSchema = z
  .strictObject({
    adapterId: adapterIdSchema,
    port: portIdSchema,
    vendor: z.strictObject({
      kind: z.enum(["third-party", "first-party"]),
      /**
       * Set up by this deployment, in an account its operator holds with whichever provider it
       * chose. No vendor is named in the code, and one still sees what it handles, so the public
       * record lists it among vendors. `self` says an operator runs it on their own machines.
       */
      hostedIn: z.enum(["operator-account", "self"]).optional(),
      name: z.string().min(1),
      legalEntity: z.string().min(1),
      parentJurisdiction: z.string().min(1),
    }),
    processing: locationClaimSchema,
    atRest: locationClaimSchema,
    metadata: locationClaimSchema,
    tlsTermination: locationClaimSchema,
    humanAccess: z.strictObject({
      ...locationClaimSchema.shape,
      conditions: z.array(z.string()).optional(),
    }),
    training: z.strictObject({
      usesContentByDefault: z.union([z.boolean(), z.literal("unknown")]),
      disabledBy: z.enum([
        "not-applicable",
        "request-param",
        "account-setting",
        "contract",
        "impossible",
      ]),
      requiredParams: requiredParamsSchema,
      contractRef: z.string().optional(),
    }),
    retention: z.strictObject({
      defaultContentDays: z.union([
        z.number().nonnegative(),
        // `no-fixed-limit`: its terms say for as long as it needs, and name no period.
        z.enum(["until-deleted", "unknown", "no-fixed-limit"]),
      ]),
      zdr: z.strictObject({
        available: z.boolean(),
        activeForUs: z.boolean(),
        requiredParams: requiredParamsSchema,
        carveOuts: z.array(z.string()),
        contractRef: z.string().optional(),
      }),
      metadataDays: z.union([z.number().nonnegative(), z.literal("unknown")]),
    }),
    dpa: z.strictObject({
      url: z.string().nullable(),
      signed: z.boolean(),
      transferMechanisms: z.array(
        z.enum(["SCC", "UK-Addendum", "IDTA", "DPF", "adequacy"])
      ),
    }),
    subProcessors: z.strictObject({
      listUrl: z.string().nullable(),
      noticeDays: z.number().nonnegative().nullable(),
      lastReviewed: formats.isoDate(),
    }),
    namedExceptions: z.array(namedExceptionUseSchema),
    // Guarantees that rest on an account setting the code cannot see.
    requiredAttestations: z
      .array(
        z.strictObject({
          id: identifierSchema,
          check: z.string().min(1),
          expected: z.string().min(1),
        })
      )
      .default([]),
    policyGated: policyGatedSchema.optional(),
    features: z.record(z.string(), featureHandlingSchema),
    evidence: z.array(
      z.strictObject({
        claim: z.string().min(1),
        url: z.string().min(1),
        sourceType: z.enum(["FP", "P", "U", "W"]),
        retrieved: formats.isoDate(),
      })
    ),
    reviewBy: formats.isoDate(),
  })
  .superRefine((handling, context) => {
    const claims = [
      ["processing", handling.processing],
      ["atRest", handling.atRest],
      ["metadata", handling.metadata],
      ["tlsTermination", handling.tlsTermination],
      ["humanAccess", handling.humanAccess],
    ] as const;
    for (const [name, claim] of claims) {
      if (claim.geo === "NONE" && name !== "atRest") {
        context.addIssue({
          code: "custom",
          path: [name, "geo"],
          message: "NONE is valid for an at-rest claim only.",
        });
      }
      if (claim.geo === "CELL" && handling.vendor.kind !== "first-party") {
        context.addIssue({
          code: "custom",
          path: [name, "geo"],
          message: "Only first-party code can claim to run in the cell.",
        });
      }
    }
    // A feature's override replaces the base claim, so it answers to the same limits.
    for (const [feature, override] of Object.entries(handling.features)) {
      for (const name of ["processing", "atRest", "metadata"] as const) {
        const claim = override[name];
        if (claim?.geo === "NONE" && name !== "atRest") {
          context.addIssue({
            code: "custom",
            path: ["features", feature, name, "geo"],
            message: "NONE is valid for an at-rest claim only.",
          });
        }
        if (claim?.geo === "CELL" && handling.vendor.kind !== "first-party") {
          context.addIssue({
            code: "custom",
            path: ["features", feature, name, "geo"],
            message: "Only first-party code can claim to run in the cell.",
          });
        }
      }
    }
    if (
      handling.vendor.kind === "third-party" &&
      handling.evidence.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidence"],
        message: "A third-party declaration needs evidence for its claims.",
      });
    }
  });
export type DataHandling = z.infer<typeof dataHandlingSchema>;
export type DataHandlingInput = z.input<typeof dataHandlingSchema>;

// Market data policy --------------------------------------------------------

const dataPolicySchema = z.strictObject({
  allowProcessingIn: z.array(allowableGeoSchema),
  allowAtRestIn: z.array(allowableGeoSchema),
  allowMetadataIn: z.array(allowableGeoSchema),
  // Optional tightening. Omitted means the claim is declared and shown, not gated.
  allowTlsTerminationIn: z.array(allowableGeoSchema).optional(),
  allowHumanAccessIn: z.array(allowableGeoSchema).optional(),
  requireNoTraining: z.boolean(),
  requireZdrFor: z.array(portIdSchema),
  minEnforcement: enforcementSchema,
  namedExceptions: z.array(namedExceptionIdSchema),
});
export type DataPolicy = z.infer<typeof dataPolicySchema>;

// Rules ---------------------------------------------------------------------

function oneOrMany<T extends z.ZodType<string>>(item: T) {
  return z.union([item, z.array(item).min(1)]).optional();
}

/** Strict, so a typo like `chanel` fails validation instead of matching everything. */
const actionSelectorSchema = z
  .strictObject({
    market: oneOrMany(marketIdSchema),
    notMarket: oneOrMany(marketIdSchema),
    channel: oneOrMany(channelIdSchema),
    port: oneOrMany(portIdSchema),
    adapter: oneOrMany(adapterIdSchema),
    feature: oneOrMany(z.string().min(1)),
    tool: oneOrMany(z.string().min(1)),
    effectClass: oneOrMany(effectClassSchema),
  })
  // A key holding undefined names nothing, and would otherwise match everything.
  .refine((selector) => JSON.stringify(selector) !== "{}", {
    message: "A selector must name at least one field.",
  });
export type ActionSelector = z.infer<typeof actionSelectorSchema>;

const ruleSchema = z.strictObject({
  id: identifierSchema,
  when: actionSelectorSchema,
  effect: z.enum(["allow", "deny", "require_approval"]),
  reason: z.string().min(1).optional(),
  enabled: z.boolean().default(true),
});

// Stacks --------------------------------------------------------------------

export const llmRouteSpecSchema = z.strictObject({
  model: z.string().min(1),
  reasoning: z
    .enum(["none", "low", "medium", "high", "xhigh", "max"])
    .optional(),
  verbosity: z.enum(["low", "medium", "high"]).optional(),
  serviceTier: z.enum(["standard", "flex", "fast", "ultrafast"]).optional(),
  toolChoice: z.enum(["auto", "none"]).optional(),
  /**
   * False on a route with its tools off: no tool list goes on the wire either, because a list it
   * cannot call costs every call about 9 ms per 1,000 characters of schema (decision IC1).
   */
  listTools: z.boolean().optional(),
  contextWindowTokens: z.number().int().positive().optional(),
  escalateTo: z.string().min(1).optional(),
  // Tried in order when `model` cannot answer, before any output has been produced.
  fallbacks: z.array(z.string().min(1)).optional(),
  // Wall-clock budget for one model call, across every retry and fallback.
  budgetMs: z.number().int().positive().optional(),
  // The budget instead, when another adapter stands behind this one on the route: it gives up
  // sooner, so the one behind answers inside the caller's wait. Alone, `budgetMs` holds (MFV2).
  budgetWithOneBehindMs: z.number().int().positive().optional(),
  // How long one attempt may stay silent before the next one is tried.
  firstOutputMs: z.number().int().positive().optional(),
  // Once output has started, how long it may go with no new part before it is ended. With it, the
  // budget bounds only an attempt with no output yet, and a stream still writing runs to its end or
  // to `maxOutputTokens` (EVA3).
  stallMs: z.number().int().positive().optional(),
  // With `stallMs`, the longest a started attempt may run from its start, however steadily it
  // trickles, before it ends as a stall does (EVA8). Without it, only the output cap bounds it.
  ceilingMs: z.number().int().positive().optional(),
  // How long a call may go with no first byte before a second try runs beside it.
  hedgeAfterMs: z.number().int().positive().optional(),
  // The most one call may write, reasoning included, so "write 50 pages" cannot run up a bill.
  // A caller may ask for less, never more. A reply cut here says there is more (decision AB4).
  maxOutputTokens: z.number().int().positive().optional(),
});
export type LlmRouteSpec = z.infer<typeof llmRouteSpecSchema>;

const llmRouteTableSchema = z.strictObject({
  triage: llmRouteSpecSchema,
  reply: llmRouteSpecSchema,
  coordinator: llmRouteSpecSchema,
  deep: llmRouteSpecSchema,
  browserWorker: llmRouteSpecSchema,
  vision: llmRouteSpecSchema,
  transcribe: llmRouteSpecSchema,
  compaction: llmRouteSpecSchema,
  memory: llmRouteSpecSchema,
  judge: llmRouteSpecSchema,
});
export type LlmRouteTable = z.infer<typeof llmRouteTableSchema>;

const adapterListSchema = z.array(adapterIdSchema);

const stackSchema = z.strictObject({
  /**
   * This stack may only ever be a market's `internalStack`, never its `stack`, so it can serve the
   * founders at `internal` and nobody else (EQ12, EQ61).
   */
  internalOnly: z.boolean().default(false),
  llm: z.strictObject({
    adapters: adapterListSchema.min(1),
    routes: z.record(adapterIdSchema, llmRouteTableSchema),
    /**
     * Who answers each family of quick questions, in order. A family not listed goes to
     * `adapters`. Each adapter here still has to pass policy on every call, so a chain only
     * ever gets shorter at run time, and a market cannot reach what it may not use.
     */
    decide: z.partialRecord(decideFamilySchema, adapterListSchema).optional(),
    /** The model of an adapter that answers quick questions and nothing else. */
    decideModels: z.record(adapterIdSchema, llmRouteSpecSchema).optional(),
    /**
     * Who answers a route, in order, where it is not `adapters`: the founders' best-model stacks
     * put `reply` alone on Claude and leave every other route as it was (EQ12, EQ61). Each
     * adapter here needs a route table on this stack, and any check of where words go reads the
     * union with `adapters`. A market's own `overrides.llm.adapters` still wins.
     */
    routeAdapters: z
      .partialRecord(llmRouteSchema, adapterListSchema)
      .optional(),
  }),
  channel: z.partialRecord(channelIdSchema, adapterListSchema),
  voice: adapterListSchema.default([]),
  search: adapterListSchema.default([]),
  "page-read": adapterListSchema.default([]),
  browser: adapterListSchema.default([]),
  mail: adapterListSchema.default([]),
  calendar: adapterListSchema.default([]),
  contacts: adapterListSchema.default([]),
  connector: adapterListSchema.default([]),
  "team-chat": adapterListSchema.default([]),
  notes: adapterListSchema.default([]),
  crm: adapterListSchema.default([]),
  marketing: adapterListSchema.default([]),
  apps: adapterListSchema.default([]),
  social: adapterListSchema.default([]),
  files: adapterListSchema.default([]),
  tasks: adapterListSchema.default([]),
  "meeting-notes": adapterListSchema.default([]),
  issues: adapterListSchema.default([]),
  "code-host": adapterListSchema.default([]),
  payouts: adapterListSchema.default([]),
  "video-links": adapterListSchema.default([]),
  payments: adapterListSchema.default([]),
  media: adapterListSchema.default([]),
  blob: adapterListSchema.default([]),
  telemetry: adapterListSchema.default([]),
  anchor: adapterListSchema.default([]),
  age: adapterListSchema.default([]),
  document: adapterListSchema.default([]),
  image: adapterListSchema.default([]),
  flights: adapterListSchema.default([]),
  stays: adapterListSchema.default([]),
  reservations: adapterListSchema.default([]),
  places: adapterListSchema.default([]),
  weather: adapterListSchema.default([]),
  gifs: adapterListSchema.default([]),
  sound: adapterListSchema.default([]),
  rides: adapterListSchema.default([]),
  tickets: adapterListSchema.default([]),
  "agent-mail": adapterListSchema.default([]),
  compute: adapterListSchema.default([]),
  telephony: adapterListSchema.default([]),
  "call-agent": adapterListSchema.default([]),
  "mandate-payments": adapterListSchema.default([]),
  "content-screen": adapterListSchema.default([]),
  "memory-search": adapterListSchema.default([]),
  ocr: adapterListSchema.default([]),
  food: adapterListSchema.default([]),
  groceries: adapterListSchema.default([]),
  "ride-orders": adapterListSchema.default([]),
  appointments: adapterListSchema.default([]),
  parcels: adapterListSchema.default([]),
  "store-orders": adapterListSchema.default([]),
  "agent-peers": adapterListSchema.default([]),
  "sms-code": adapterListSchema.default([]),
});

/** Any port, ordered. `llm` takes partial routes so one model can change on one line. */
const marketOverridesSchema = z.strictObject({
  llm: z
    .strictObject({
      adapters: adapterListSchema.min(1).optional(),
      routes: z
        .record(
          adapterIdSchema,
          z.partialRecord(llmRouteSchema, llmRouteSpecSchema.partial())
        )
        .optional(),
      decide: z.partialRecord(decideFamilySchema, adapterListSchema).optional(),
    })
    .optional(),
  channel: z.partialRecord(channelIdSchema, adapterListSchema).optional(),
  voice: adapterListSchema.optional(),
  search: adapterListSchema.optional(),
  "page-read": adapterListSchema.optional(),
  browser: adapterListSchema.optional(),
  mail: adapterListSchema.optional(),
  calendar: adapterListSchema.optional(),
  contacts: adapterListSchema.optional(),
  connector: adapterListSchema.optional(),
  "team-chat": adapterListSchema.optional(),
  notes: adapterListSchema.optional(),
  crm: adapterListSchema.optional(),
  marketing: adapterListSchema.optional(),
  apps: adapterListSchema.optional(),
  social: adapterListSchema.optional(),
  files: adapterListSchema.optional(),
  tasks: adapterListSchema.optional(),
  "meeting-notes": adapterListSchema.optional(),
  issues: adapterListSchema.optional(),
  "code-host": adapterListSchema.optional(),
  payouts: adapterListSchema.optional(),
  "video-links": adapterListSchema.optional(),
  payments: adapterListSchema.optional(),
  media: adapterListSchema.optional(),
  blob: adapterListSchema.optional(),
  telemetry: adapterListSchema.optional(),
  anchor: adapterListSchema.optional(),
  age: adapterListSchema.optional(),
  document: adapterListSchema.optional(),
  image: adapterListSchema.optional(),
  flights: adapterListSchema.optional(),
  stays: adapterListSchema.optional(),
  reservations: adapterListSchema.optional(),
  places: adapterListSchema.optional(),
  weather: adapterListSchema.optional(),
  gifs: adapterListSchema.optional(),
  sound: adapterListSchema.optional(),
  rides: adapterListSchema.optional(),
  tickets: adapterListSchema.optional(),
  "agent-mail": adapterListSchema.optional(),
  compute: adapterListSchema.optional(),
  telephony: adapterListSchema.optional(),
  "call-agent": adapterListSchema.optional(),
  "mandate-payments": adapterListSchema.optional(),
  "content-screen": adapterListSchema.optional(),
  "memory-search": adapterListSchema.optional(),
  ocr: adapterListSchema.optional(),
  food: adapterListSchema.optional(),
  groceries: adapterListSchema.optional(),
  "ride-orders": adapterListSchema.optional(),
  appointments: adapterListSchema.optional(),
  parcels: adapterListSchema.optional(),
  "store-orders": adapterListSchema.optional(),
  "agent-peers": adapterListSchema.optional(),
  "sms-code": adapterListSchema.optional(),
});

// Markets -------------------------------------------------------------------

/**
 * Who a market serves. `live` is the public, `beta` its allowlist, and `internal` only
 * the operators a deployment lists in INTERNAL_SUBJECTS, for our own testing, with the closed-beta
 * testers the founders accepted from the waitlist (FD2, CBT1): a tester is on the market's
 * `beta.allowlist`, which opens `internal` as well as `beta`, so they stand where the founders
 * stand and get what the founders get. INTERNAL_SUBJECTS opens `internal` only. `waitlist`, `off`,
 * `hold` and `deny` serve nobody, and
 * differ in what someone is told and what is kept. The compliance ladder in
 * `core/compliance/ladder.ts` can hold a market below what it says here.
 */
const marketStatusSchema = z.enum([
  "live",
  "beta",
  "internal",
  "waitlist",
  "off",
  "hold",
  "deny",
]);
export type MarketStatus = z.infer<typeof marketStatusSchema>;

const toggleSchema = z.strictObject({ enabled: z.boolean() });

/**
 * What one channel identity can cost in a market (linked channels each have their own window).
 * Near the ceiling a turn moves to a cheaper route,
 * and at it they get one honest line and no more model calls until the window turns over.
 */
const spendSchema = z.strictObject({
  /** In millionths of a dollar, in one window. */
  ceilingMicros: z.number().int().positive(),
  /** Calendar days and months in UTC. */
  window: z.enum(["day", "month"]),
  /** The share of the ceiling past which a turn moves to a cheaper route. */
  degradeAt: z.number().gt(0).lt(1),
  /** Where each route moves to. A route not listed stays as it is. */
  degradeRoutes: z.partialRecord(llmRouteSchema, llmRouteSchema),
  /**
   * What a call of unknown cost counts as against the ceiling, because unknown is not zero
   * and a vendor that reports nothing must not be a way to spend without limit.
   */
  unknownCallMicros: z.number().int().positive(),
  /**
   * The ceiling while the market stands at `internal`, where it serves the founders alone, who
   * test everything every day (decision SC7, after FD1). Never below `ceilingMicros`, applied by
   * the founders' overlay, and raised only by a deploy, as the ceiling is.
   */
  internalCeilingMicros: z.number().int().positive().optional(),
});
export type SpendConfig = z.infer<typeof spendSchema>;

const channelToggleSchema = z.strictObject({
  enabled: z.boolean(),
  /**
   * Whether a sender on RCS counts as proven here. Off unless it says so, because RCS on
   * a provider's line has not been assessed. Only iMessage's provider carries it.
   */
  rcs: z.boolean().optional(),
});

const clockTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

/**
 * A decline states a fact and asks nothing, because "reply YES" is itself marketing in some
 * places (decision 24). So wording that asks is refused here, whoever edits it.
 */
const declineTextSchema = z
  .string()
  .min(1)
  .refine((text) => !text.includes("?") && !/\breply\b/iu.test(text), {
    message: "A decline states a fact. It asks nothing in the thread.",
  });

/**
 * What tells someone what this is. It has to say it is an AI and cannot say it is a person,
 * whichever source wrote it, because the behaviour stays whatever the words. Other languages can
 * say it their own way, though only English is read for a claim to be human, which is a limit.
 */
const saysItIsAnAi =
  /\b(?:AI|IA|KI|A\.I\.)(?![a-z])|artificial intelligence|인공지능|人工智能/iu;

/** "We use no AI here" has the word in it and says the opposite. */
const deniesItIsAnAi =
  /\b(?:no|not|never|without|isn't|is not|aren't|are not|n't)\s+(?:\w+\s+){0,2}(?:AI|A\.I\.|artificial intelligence)(?![a-z])/iu;

const identityTextSchema = z
  .string()
  .min(1)
  .refine((text) => saysItIsAnAi.test(text) && !deniesItIsAnAi.test(text), {
    message: "This tells someone what this is, so it has to say it is an AI.",
  })
  .refine((text) => !claimsToBeHuman(text), {
    message:
      "This tells someone what this is, and it cannot claim to be a person.",
  });

/**
 * Standing reasons a market stays where it is, whatever its obligations say. `deny` is a
 * vendor's or a sanction's, and nothing opens it, `internal` included. `waitlist` keeps it
 * out of `beta` and `live`. Lifting either takes a reviewed change to the file.
 */
const marketHoldSchema = z.strictObject({
  id: identifierSchema,
  ceiling: z.enum(["deny", "waitlist"]),
  reason: z.string().min(1),
  source: z.string().min(1).optional(),
});

/**
 * How money can move for someone, per market. Each payment rail is one adapter that declares one
 * of these, and a market lists the ones it allows, so a rail no market lists runs nowhere.
 * `link_card` and `stored_card` put a card number in our runtime, and stay off until a QSA's
 * written view is on record (decision 21).
 */
const paymentModeSchema = z.enum([
  "partner",
  "handoff",
  "link_token",
  "link_card",
  "upi_link",
  "network_token",
  "machine_payment",
  "stored_card",
]);
export type PaymentMode = z.infer<typeof paymentModeSchema>;

/**
 * The modes where the person pays on their own device, so no money moves through us or any
 * processor of ours: the store's own checkout, and a UPI link their own app opens. Every other
 * mode is a payment rail, behind `features.paymentRails` (decision BK13).
 */
export const handoffPaymentModes: readonly PaymentMode[] = [
  "handoff",
  "upi_link",
];

const accountAutomationSchema = z.enum([
  "off",
  "official_rails_only",
  "user_approved_per_site",
  "allowed_with_signoff",
]);

const ageBlockSchema = z.strictObject({
  legal: z.number().int().min(13).max(21),
  assurance: z.enum(["neutral_self_declare", "estimate", "verify_two_methods"]),
  /** When the method above starts to bind. Left out, it binds now. */
  effectiveFrom: formats.isoDate().optional(),
  /** What someone gets until their age is established. */
  unverifiedMode: z.enum(["full", "no_personal_memory_no_persona", "blocked"]),
  /**
   * Someone who says they are younger than this opens a case for an operator, who decides whether
   * their data goes. A sentence alone deletes nobody, because a reading can be wrong.
   */
  deleteBelow: z.number().int().min(13).max(21).default(13),
  /**
   * Age attested by the sign-up page's tap, under a line that says "you confirm you're 18 or
   * older", until this date (critic D6, decision FI5). Telegram-first and
   * text-first keep the neutral question, and a hint of youth still opens it.
   */
  signupAttestation: z.strictObject({ until: formats.isoDate() }).optional(),
});

/**
 * What a law says has to stay, even from someone asking for it to go. Research 5.2: live data
 * still goes when they ask, and this much of it moves somewhere nothing here can read until its
 * time is up. The `obligation` is what `pnpm ctl compliance` knows it by.
 */
const retentionFloorSchema = z.strictObject({
  class: z.enum(["messages", "traces", "infrastructure_logs", "audit", "age"]),
  days: z.number().int().positive(),
  /** When it starts to bind. Left out, it binds now. */
  from: formats.isoDate().optional(),
  obligation: z.string().min(1),
  basis: z.string().min(1),
});

const retentionBlockSchema = z
  .strictObject({
    /** What we may claim about the model vendor's logs. Sales copy derives from this. */
    mode: z.enum(["abuse_logs_30d", "mam", "zdr"]),
    messagesDays: z.number().int().positive(),
    tracesDays: z.number().int().positive(),
    infrastructureLogsDays: z.number().int().positive(),
    auditMonths: z.array(z.number().int().positive()).min(1),
    /** How long what someone sent stays as bytes. */
    attachmentHours: z.number().int().positive().default(24),
    /** How long an image a browser worker captured stays. */
    screenshotDays: z.number().int().positive().default(7),
    /**
     * How long a hosted page and every link to it last (wave 4, A, HP3). Capped at 7 days, the
     * blob store's own lifecycle, whatever is written here.
     */
    pageDays: z.number().int().positive().max(7).default(7),
    /** How long memory outlives the last thing someone said. */
    memoryIdleMonths: z.number().int().positive().default(12),
    /** How long the record of a consent outlives its withdrawal. */
    consentKeptMonths: z.number().int().positive().default(60),
    floors: z.array(retentionFloorSchema).default([]),
    /** Why a period differs from the default, where a law sets a floor. */
    basis: z.string().min(1).optional(),
    /** The obligation a zero-retention claim here would need a sign-off on. */
    zeroClaimNeeds: z.string().min(1).optional(),
  })
  .superRefine((block, context) => {
    // What the schedule publishes and what the purges run on cannot drift (PT10): a ledger row's
    // end is stamped from its tier, and the ledger's own purge ends timing records at its own
    // period, reading a market's only where it is longer (`longerTracesOf`).
    if (JSON.stringify(block.auditMonths) !== JSON.stringify(auditTierMonths)) {
      context.addIssue({
        code: "custom",
        path: ["auditMonths"],
        message: `The ledger stamps each row's end from its tiers, ${auditTierMonths.join(", ")} months, so the schedule says those.`,
      });
    }
    if (block.tracesDays < telemetryRetention.spans.days) {
      context.addIssue({
        code: "custom",
        path: ["tracesDays"],
        message: `The ledger's purge keeps timing records ${String(telemetryRetention.spans.days)} days, so a market cannot publish fewer.`,
      });
    }
  });

const proactiveBlockSchema = z.strictObject({
  consent: z.literal("express_onboarding"),
  /** Off unless written opt-in exists, since a deal alert can count as telemarketing. */
  promotional: z.enum(["off", "written_opt_in"]),
  /** In the person's own time zone. */
  quietHours: z.strictObject({
    start: clockTimeSchema,
    end: clockTimeSchema,
  }),
  /** The most a law allows. A stop acts at once either way. */
  optOutBusinessDays: z.number().int().positive(),
  /** The most we start with one person in a day, on all their channels. The rest waits. */
  dailyCap: z.number().int().positive().default(8),
  /**
   * The most follow-ups after a moment one person gets in a week, below the three the rules allow
   * (`followUpRules.perWeek`, EQ5). E12's guardrail is a row that lowers it, to one, when stops and
   * objections pass 5% of 20 or more follow-ups; a row may lower it and never raise it (EQ72).
   */
  followUpsPerWeek: z.number().int().min(0).max(3).optional(),
});

const declineBlockSchema = z.strictObject({
  /**
   * `waitlist` links a page and keeps a hash, a country and a time for 12 months.
   * `no_capture` keeps a hash and a country for 30 days. `refuse` keeps a hash alone.
   */
  mode: z.enum(["waitlist", "no_capture", "refuse"]),
  /** This market's own words, in place of the shared ones in `copy.decline`. */
  text: declineTextSchema.optional(),
});

/** Hashes of beta subjects. Never a phone number or user id in clear. */
const subjectHashSchema = z.string().regex(/^[a-f0-9]{16,64}$/u);

/**
 * One closed-beta tester's own terms (decision CBA12). `dayMicros` is bounded absolutely here and
 * clamped to the market's effective day where it is read, so it can never raise one; `off` names
 * features turned off for them alone, which can only take away.
 */
export const testerTermsSchema = z.strictObject({
  level: z.enum(["tester", "founder"]).optional(),
  dayMicros: z.number().int().min(100_000).max(100_000_000).optional(),
  off: z.array(z.string().min(1).max(64)).max(64).optional(),
  paused: z.boolean().optional(),
});
export type TesterTerms = Readonly<
  Omit<z.infer<typeof testerTermsSchema>, "off"> & {
    readonly off?: readonly string[] | undefined;
  }
>;

/** How much background work one person and one market get. See `core/orchestration/limits.ts`. */
const taskLimitsSchema = z.strictObject({
  workersPerPerson: z.number().int().positive().default(4),
  workersPerMarket: z.number().int().positive().default(200),
  openPerPerson: z.number().int().positive().default(10),
  chatHeadroom: z.number().min(0).max(0.9).default(0.1),
  minBudgetMicros: z.number().int().positive().default(10_000),
  stepMarginMicros: z.number().int().nonnegative().default(10_000),
});

/**
 * The live view, per market: which reasons a person may be handed the browser for, and what may
 * follow. Every field is off unless the market's block turns it on, and a row may only tighten it.
 */
const liveViewPolicySchema = z.strictObject({
  purposes: z
    .strictObject({
      captcha: z.boolean().default(false),
      two_factor: z.boolean().default(false),
      three_ds: z.boolean().default(false),
      login: z.boolean().default(false),
      details: z.boolean().default(false),
      person_asked: z.boolean().default(false),
    })
    .prefault({}),
  /** The agent carries on in a session the person signed in to. */
  agentContinuesSignedIn: z.boolean().default(false),
  /** "Keep me signed in": a site's sign-in sealed in the vault for a later job. */
  keepSignedIn: z.boolean().default(false),
  linkMinutes: z.number().int().min(1).max(10).default(10),
  sessionMinutes: z.number().int().min(1).max(15).default(15),
  watchMode: z.boolean().default(false),
});

/** A market's browser rules beyond the shared site table. Left out, none of it runs there. */
const marketBrowserSchema = z.strictObject({
  liveView: liveViewPolicySchema.optional(),
  /**
   * The market's own way out for its browsers (decision BR3): an http proxy in its country, its
   * address a host and a port with no login, path or query, that every request of a browser
   * opened here leaves through, each destination still checked and pinned first. Left out, none:
   * a browser leaves from wherever the browser service runs. Only a reviewed deploy changes it,
   * and a login never goes here.
   */
  egressProxy: z
    .string()
    .max(200)
    .refine(isEgressProxyAddress, {
      message:
        "an http proxy address with a host and a port, and no login, path or query",
    })
    .optional(),
});

/** What `egressProxy` may be: http, a host and a port, and nothing else (BR3). */
function isEgressProxyAddress(raw: string) {
  const url = URL.parse(raw);
  return (
    url?.protocol === "http:" &&
    url.hostname !== "" &&
    url.port !== "" &&
    url.username === "" &&
    url.password === "" &&
    ["", "/"].includes(url.pathname) &&
    url.search === "" &&
    url.hash === ""
  );
}

const marketSchema = z.strictObject({
  status: marketStatusSchema,
  // Usable outside production only, and never reachable from a phone number.
  devOnly: z.boolean().default(false),
  countries: z.array(countryCodeSchema),
  channels: z.partialRecord(channelIdSchema, channelToggleSchema),
  stack: z.string().min(1),
  /**
   * The stack this market runs on while it stands at `internal`, and only then: the founders' own
   * trial of the best measured model (EQ12, EQ61). FD1's overlay swaps it in, so beta and live
   * never inherit it, and only the file may set it: a row may take it away and never add it.
   */
  internalStack: z.string().min(1).optional(),
  /**
   * A market of places alone, for invited testers from countries that take none themselves
   * (decision CBA1): it names no country, so no number resolves to it, and `pnpm ctl beta accept`
   * seats one named number in it, from a market its `beta.seatsFrom` lists. At most one, and only
   * the file may make one: a row that turns this on is refused.
   */
  placesOnly: z.boolean().default(false),
  overrides: marketOverridesSchema.default({}),
  adapters: z.record(adapterIdSchema, toggleSchema).default({}),
  /**
   * Every feature a market lists, on or off. One it does not list is denied
   * (`toggle.feature_unlisted`), so a feature exists for a market once `launchFeatures` names it.
   * Among them `codeExecution` (a machine for a code job, decision HX30) and `usageCounts` (the
   * usage meter's counts, observability join J4): both off in `launchFeatures`, and on for the
   * founders at `internal` through FD1, as every feature there is.
   */
  features: z.record(z.string().min(1), z.boolean()),
  tasks: taskLimitsSchema.prefault({}),
  dataPolicy: dataPolicySchema,
  disclosure: identityTextSchema,
  /** This market's wording of the notices in `copy.notice`, where it differs. */
  notices: z
    .strictObject({
      daily: identityTextSchema,
      reminder: identityTextSchema,
      sincere: identityTextSchema,
      noFeelings: identityTextSchema,
      noRelationship: identityTextSchema,
      noBackstory: identityTextSchema,
      noLicence: identityTextSchema,
      commitment: identityTextSchema,
      thirdParty: identityTextSchema,
      thirdPartyNoName: identityTextSchema,
      /** A mark on whatever leaves the service, where a market's law asks for one. */
      outputLabel: identityTextSchema,
    })
    .partial()
    .default({}),
  /** Where this sits in the rollout. Null means nothing is planned. */
  wave: z.number().int().positive().nullable().default(null),
  /** What it moves to first once the ladder lets it. Below it, this is only the plan. */
  target: z.literal("beta").optional(),
  /** Which legal regimes apply. An empty list would read as no obligations, so it is refused. */
  regimes: z.array(regimeIdSchema).default([]),
  /** Past this a market in `beta` or `live` falls back to `waitlist`. */
  reviewBy: formats.isoDate().optional(),
  holds: z.array(marketHoldSchema).default([]),
  /**
   * A sub-national key: where a verified number's area code puts someone inside a country.
   * A number says where it was issued and not where someone is, so this errs both ways.
   */
  subdivision: z
    .strictObject({
      of: marketIdSchema,
      code: z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,5}$/u),
      areaCodes: z.array(z.string().regex(/^\d{3}$/u)).min(1),
    })
    .optional(),
  accountAutomation: accountAutomationSchema.default("off"),
  browser: marketBrowserSchema.optional(),
  /** The obligation whose sign-off opens `allowed_with_signoff`, as `regime/obligation`. */
  accountAutomationSignoff: z.string().min(1).optional(),
  payments: z
    .strictObject({
      modes: z.array(paymentModeSchema),
      /**
       * The statuses at which a rail that moves money through a payment processor may run, with
       * `features.paymentRails` on as well. Empty, as it is everywhere in the file, none does, at
       * `internal` too. `pnpm ctl payment-rails` is the one sanctioned way to write it (BK13).
       */
      railsAt: z.array(marketStatusSchema).default([]),
    })
    .default({ modes: ["handoff"], railsAt: [] }),
  /**
   * Travel rules that differ by market. Where `oneServicePerTrip` holds, a second travel service
   * for the same trip goes by link to its own seller, because selling two together can make us
   * the organiser of a package. `flightsBy: "deep_link"` keeps flights a link to the seller.
   */
  travel: z
    .strictObject({
      oneServicePerTrip: z.boolean(),
      flightsBy: z.enum(["any", "deep_link"]),
    })
    .default({ oneServicePerTrip: false, flightsBy: "any" }),
  retention: retentionBlockSchema.default({
    mode: "abuse_logs_30d",
    messagesDays: 90,
    tracesDays: 35,
    infrastructureLogsDays: 180,
    auditMonths: [13, 24, 60],
    attachmentHours: 24,
    screenshotDays: 7,
    pageDays: 7,
    memoryIdleMonths: 12,
    consentKeptMonths: 60,
    floors: [],
  }),
  age: ageBlockSchema.default({
    legal: 18,
    assurance: "neutral_self_declare",
    unverifiedMode: "full",
    deleteBelow: 13,
  }),
  proactive: proactiveBlockSchema.default({
    consent: "express_onboarding",
    promotional: "off",
    quietHours: { start: "22:00", end: "08:00" },
    optOutBusinessDays: 5,
    dailyCap: 8,
  }),
  decline: declineBlockSchema.default({ mode: "waitlist" }),
  safety: z
    .strictObject({
      /** Who to refer someone to. Null means nobody has confirmed one for this market. */
      crisisResource: z.string().min(1).nullable(),
      /**
       * Where a number's area code puts someone, for the states that ask for referral counts
       * and have no market of their own. It says where a number was issued, so it errs.
       */
      reportingStates: z
        .record(
          z.string().regex(/^[A-Z]{2}$/u),
          z.array(z.string().regex(/^\d{3}$/u)).min(1)
        )
        .optional(),
    })
    .default({ crisisResource: null }),
  /**
   * What its people mostly speak, as a hint for a voice note, most likely first. Left out
   * where nobody can say, and a transcriber is free to hear something else either way.
   */
  speechLanguages: z
    .array(z.string().regex(/^[a-z]{2}$/u))
    .max(3)
    .optional(),
  beta: z
    .strictObject({
      allowlist: z.array(subjectHashSchema),
      /**
       * How many testers `pnpm ctl beta invite` and `/invite` may let in, counting open invites.
       * Left out or nought means nobody: a market names its own cap (decision LB2).
       */
      inviteCap: z.number().int().min(0).max(1000).optional(),
      /**
       * How many invites each tester in may hand out themselves with `/invite`, inside the cap.
       * Left out or nought means none: only the team invites (decisions LB2, OB2).
       */
      invitesEach: z.number().int().min(0).max(100).optional(),
      /**
       * On a `placesOnly` market alone: the markets whose numbers may be seated here, which the
       * file computes from the country table (every market it reads as `seat`, decisions CBA2 and
       * CBA14). No source but the file changes it, either way (`lockedOpenings`); a kill for one
       * market is its `placesStopped`.
       */
      seatsFrom: z.array(marketIdSchema).max(300).optional(),
      /**
       * On a `placesOnly` market alone: each seated tester's subject hash, and the market their
       * own number places them in. Written only by `pnpm ctl beta accept`'s place being spent, in
       * the transaction that lists them (CBA3); the gate lets them in only while that market is
       * still in `seatsFrom`, its places are not stopped, and it stands neither `off` nor `deny`.
       * A hold on it, the file's or a row's, does not reach the seat (CBA14): a seat needs nothing
       * of the person's own market to open, and the kill is `pnpm ctl beta stop`.
       */
      seats: z.record(subjectHashSchema, marketIdSchema).optional(),
      /**
       * A kill for the closed beta's places from this market (decision CBA10): true, nobody it
       * lists is served here, and nobody seated from it in a market of places alone either. It
       * names what is taken away, never what is left, so no later file can make it read as an
       * opening, and only true is a kill (`isKillEntry`), so one the environment sets holds over
       * every row. A row's kill is taken away by `pnpm ctl unset`, or by `pnpm ctl set` to false,
       * each an audited clear on the ledger (CBA14). `pnpm ctl beta stop <market>` and
       * `vendor-countries --apply` write it.
       */
      placesStopped: z.boolean().optional(),
      /**
       * What the file reads this market as for a closed-beta place (decision CBA14, the founder's
       * ruling of 2026-12-07), set by the file's builder (`placeReading` in `config/markets.ts`)
       * and by no other source (`lockedOpenings`): `own`, a place stays in the person's own market
       * with every rule of its own; `seat`, a place is a seat in the market of places alone;
       * `refused`, sanctioned fully or partly, refused by the model vendor, or no country's market.
       * The cell's allowance (`cellPlacesOverlay`) reads it, so no row can widen a refused market.
       */
      reading: z.enum(["own", "seat", "refused"]).optional(),
      /**
       * Each listed tester's own terms (decision CBA12), keyed by subject hash: `founder` level
       * spends the market's effective day (still never `INTERNAL_SUBJECTS`), a day of their own
       * below it, features off for them alone, or paused. Written only by the place being spent
       * and by `pnpm ctl beta set`, each with its ledger row. No cross-field refinement reads it,
       * so a row that only tightens elsewhere is never stopped by it; the day is clamped at read.
       */
      terms: z.record(subjectHashSchema, testerTermsSchema).optional(),
    })
    .default({ allowlist: [] }),
  /** No limit unless it says so. India's closed beta is the first to set one. */
  spend: spendSchema.optional(),
  /**
   * Group chats, where `features.groupChats` lets the agent into one. `contextHours` is how long
   * what other people in a group said is kept, so the person can ask about it. Left out it is
   * 24 hours, and `core/groups` holds it to 72 at most (decision GR3).
   */
  groups: z
    .strictObject({ contextHours: z.number().int().min(0).max(72) })
    .optional(),
});

// Copy ----------------------------------------------------------------------

const copyTextSchema = z.string().min(1);

/**
 * What someone is told on the way in, before any market or model is involved. A channel
 * that requires consent shows this first. See docs/architecture.md section 13.
 */
const onboardingCopySchema = z.strictObject({
  disclosure: identityTextSchema,
  /**
   * The same first bubble greeting them by the first name their channel shows (decision OB1).
   * `{{person}}` is that name, cleaned; with none, `disclosure` is said.
   */
  disclosureNamed: identityTextSchema.default(
    "Hi {{person}}, I'm {{name}}, an AI agent, not a person."
  ),
  /**
   * The welcome once they are in (decision OB2), with the invites they hold from the invite flow
   * itself, `{{count}}`; short, and no word that the beta is invite-only to someone just let in
   * (OB-8). Once a market is live, `welcomeLive`.
   */
  welcomeBeta: copyTextSchema.default("Welcome in!"),
  welcomeBetaInvite: copyTextSchema.default(
    "Welcome in! You have 1 invite to share with someone. Send /invite when you'd like the link."
  ),
  welcomeBetaInvites: copyTextSchema.default(
    "Welcome in! You have {{count}} invites to share with others. Send /invite when you'd like a link."
  ),
  welcomeLive: copyTextSchema.default("Welcome!"),
  /** The welcome's question where neither the age nor the get-to-know question is asked. */
  welcomeAsk: copyTextSchema.default("What's on your plate today?"),
  consent: copyTextSchema,
  consentButton: copyTextSchema,
  consentReminder: copyTextSchema,
  contact: copyTextSchema,
  contactButton: copyTextSchema,
  contactReminder: copyTextSchema,
  welcome: copyTextSchema,
  welcomeBack: copyTextSchema,
  stopped: copyTextSchema,
  help: copyTextSchema,
  /** The one note a group gets where the agent does not work in groups. */
  groupNote: copyTextSchema,
  /**
   * Said once when the agent joins a group for someone: that it is an AI, who it works for, who
   * it answers and how long it keeps what others say. `{{owner}}` and `{{hours}}` are filled in.
   */
  groupIntro: copyTextSchema.default(
    "Hi all, I'm {{name}}, an AI agent working for {{owner}}. I only answer {{owner}}, and only when they mention me or reply to me. What anyone else says here is gone within {{hours}} hours, and I never remember it about you."
  ),
  /** Said once as it leaves a group whose adder it cannot work for. */
  groupNotSetUp: copyTextSchema.default(
    "I'm {{name}}, an AI agent. I only join a group for someone who has set me up in a direct chat, so I'm heading out."
  ),
  /** Said as it leaves because the person asked. */
  groupLeaving: copyTextSchema.default(
    "Okay, I'm heading out. I've deleted what I held from this group."
  ),
  /** Said once, where a person's other way to reach us can only be offered. */
  secondChannel: copyTextSchema.default(
    "If this app ever stops working for you, you can also find me here: {{link}}"
  ),
  /**
   * Telegram's way in (design 3.2, decision FI4): consent and the number together, under a button
   * that says Agree. `{{lead}}` is `agreeAndShareLead`, or for a portal visitor, who typed their
   * number and read these sentences on the page's every way in, `agreeAndShareSame` (OB-3).
   */
  agreeAndShare: copyTextSchema.default(
    "{{lead}}To answer you I send what you write to the AI services I run on. They don't train on it, and you can say stop any time. Who they are and where: {{trust}}"
  ),
  agreeAndShareLead: copyTextSchema.default(
    "Share your number so I can check I work where you are. "
  ),
  agreeAndShareSame: copyTextSchema.default(
    "Tap below to confirm the number you gave on the site. Same as on the site: "
  ),
  agreeAndShareButton: copyTextSchema.default("Agree and share my number"),
  agreeAndShareReminder: copyTextSchema.default(
    "I can't help until you tap Agree and share my number below, because a typed number can't be confirmed. If you can't see it, tap the keyboard icon next to the message box."
  ),
  /** Someone who texts iMessage first (design 1.8.5): a yes and a name, read with no model. */
  textFirstConsent: copyTextSchema.default(
    "To answer you I send what you write to the AI services I run on. They don't train on it, and you can say stop any time. If that's okay, reply yes and tell me what to call you."
  ),
  textFirstReminder: copyTextSchema.default(
    "I can't read anything you send until you reply yes."
  ),
  textFirstThanks: copyTextSchema.default(
    "Thanks, you're in! Who sees what you write: {{trust}}"
  ),
  textFirstThanksNamed: copyTextSchema.default(
    "Thanks, {{person}}, you're in! Who sees what you write: {{trust}}"
  ),
  /** A proven number that is not the one typed on the page (design 1.3, rule 2). */
  numberMismatch: copyTextSchema.default("You're in with {{masked}}."),
  /**
   * Before the consent ask of a chat that opened a link carrying a number the sign-up page proved
   * by its code (SMS10): the number, masked, so whoever opened the link sees whose it is, and only
   * the yes under these words takes it. `{{masked}}` is "+61 4•• ••• 678".
   */
  provedNumber: copyTextSchema.default(
    "You confirmed {{masked}} with the code. Only go ahead if that's your number."
  ),
  /** A place held by message, in a market that is not open yet (critic L2). */
  placeHeld: copyTextSchema.default(
    "Done, I'll message you right here when {{name}} opens where you are. Say stop any time and I'll forget your number."
  ),
  /** That stop, said in the chat the place was held from: the place is gone (C3A1). */
  placeForgotten: copyTextSchema.default(
    "Done, I've forgotten your number. You won't hear from me about {{name}} opening."
  ),
  /**
   * The one notice, by `pnpm ctl waitlist notify`, once that market's sign-off is in force
   * (C3A2, ruling R3). No stop promise: the row is deleted once this is sent.
   */
  opened: copyTextSchema.default(
    "{{name}} is open where you are now. Message me here any time to start."
  ),
});

/** How the agent appears in an app's own profile fields. The name is not here: see `botProfile`. */
const botProfileCopySchema = z.strictObject({
  description: z.string().min(1).max(512),
  about: z.string().min(1).max(120),
  commands: z
    .array(
      z.strictObject({
        command: z.string().regex(/^[a-z0-9_]{1,32}$/u),
        description: z.string().min(1).max(256),
      })
    )
    .max(100),
});

/** A public page of the product's own, in paragraphs. */
const pageCopySchema = z.strictObject({
  heading: copyTextSchema,
  body: z.array(copyTextSchema).min(1).readonly(),
});

/** Whatever else a person edits, a referral still has to name the service. */
const referralTextSchema = copyTextSchema.refine(
  (text) => text.includes("{{resource}}"),
  { message: "A referral has to name the crisis service: use {{resource}}." }
);

/**
 * A neutral screen asks without showing the answer that gets someone in, so a question that
 * names the age or says who this is for is refused here, whoever edits it.
 */
const neutralQuestionSchema = copyTextSchema.refine(
  (text) =>
    !/\b(?:1[3-9]|2[01])\b|\b(?:adults?|over|older|old enough|minors?)\b/iu.test(
      text
    ),
  { message: "An age question stays neutral. It cannot show the age it wants." }
);

/**
 * What a person hears about background work with no model writing it. Each has to be true whenever
 * it goes, so none of them promises anything, and none says a thing was checked unless it was.
 */
export const taskCopySchema = z.strictObject({
  starting: copyTextSchema.default("Looking into {{label}} now."),
  /**
   * The same with what it will check, from the job's kind (CV-5, decision KB6): a plan, never a
   * claim that anything was checked. `{{checks}}` is the kind's line in `checks`.
   */
  startingChecking: copyTextSchema.default(
    "Looking into {{label}} now, checking {{checks}}."
  ),
  /** What each kind of job checks, as the starting line names it (KB6). A kind left out says none. */
  checks: z.record(z.string(), copyTextSchema).default({
    research: "a few sources against each other",
    shopping: "prices, stock and delivery",
    flight: "fares, times and bags",
    browser: "the site step by step",
    connector: "your connected account",
    code: "the result by running it",
  }),
  statusQueued: copyTextSchema.default("• {{label}}: waiting its turn"),
  statusRunning: copyTextSchema.default(
    "• {{label}}: {{elapsed}} in, {{sources}} sources read"
  ),
  statusAsking: copyTextSchema.default(
    "• {{label}}: waiting on you: {{question}}"
  ),
  statusChecking: copyTextSchema.default("• {{label}}: checking what it found"),
  statusMore: copyTextSchema.default("and {{count}} more"),
  /** A routine of theirs under way, beside their jobs in "status" (decisions NL11, WZ4). */
  statusRoutine: copyTextSchema.default("• {{label}}: running now"),
  silence: copyTextSchema.default(
    "Still on {{label}}: {{elapsed}} in, {{sources}} sources read so far."
  ),
  /**
   * The same, with what the work has found so far where code kept any (SXSY3-7): each store's own
   * page's price, or its options, as the job's card says them.
   */
  silenceFound: copyTextSchema.default(
    "Still on {{label}}: {{elapsed}} in. Found so far: {{found}}."
  ),
  cancelled: copyTextSchema.default("Stopped: {{label}}."),
  cancelledAll: copyTextSchema.default("Stopped all of it."),
  stillGoing: copyTextSchema.default("Still going: {{labels}}."),
  /** What the worker could not get to, its first one alone, never a list of doubts (AZ10). */
  couldNotConfirm: copyTextSchema.default("I couldn't find out: {{items}}"),
  /**
   * A health need they let us keep that bears on what they asked and that no line of the answer
   * told them of (decision SXR3I-93), in their own saved words, each in quotes: said in the message
   * itself, under the answer's first line, and never cut. True wherever it goes, since nothing the
   * job found and said speaks to it.
   */
  needUnconfirmed: copyTextSchema.default(
    "I couldn't find out whether this works with what you told me: {{needs}} Please check before you rely on it."
  ),
  /**
   * A research answer's lead, the same in the message and on its page (RPK1 to RPK6): the worker's
   * pick, a fact under it that did not stand, a pick with no fact under it standing, and a part of
   * what they asked that nothing answered.
   */
  pickLead: copyTextSchema.default("My pick: {{choice}}."),
  /**
   * The facts under a pick nothing read could confirm, said beside it with the marker first, so a
   * cut for length never leaves them unmarked (ANA1).
   */
  pickDoubt: copyTextSchema.default(
    "I couldn't double-check this part a second way: {{doubt}}"
  ),
  /** Before the lines of an answer nothing read could confirm, after what was checked (AZ3). */
  partsDoubt: copyTextSchema.default(
    "I couldn't double-check these parts a second way, so take them as my best reading:"
  ),
  /**
   * What a pick across options holds only under (decision DDD5): a fact that stood, in its own
   * words, after the pick and its reason.
   */
  pickCondition: copyTextSchema.default("It turns on this: {{condition}}"),
  /**
   * A pick they asked for, made on what was read of the one option whose own facts could be read
   * (decision STY17), in place of `pickLead`: `{{choice}}`, and `{{options}}`, the others nothing
   * could be read of, said in its first words so a message cut to shape keeps them.
   */
  pickUnread: copyTextSchema.default(
    "My pick: {{choice}}, though I couldn't read enough about {{options}} to compare."
  ),
  /**
   * After "I haven't named a pick" where they asked for one, as the decision layer read it
   * (decision STY17): the next thing we can do, so a pick asked for never ends in a shrug.
   */
  pickUnsettledNext: copyTextSchema.default(
    "Tell me what matters most to you, or where else to read about them, and I'll choose."
  ),
  /**
   * A worker's claim it tagged as its own judgement ("Decision input (inference): ..."), said with
   * the tag off as ours, never as a fact found (decision DDD4).
   */
  claimOwnRead: copyTextSchema.default("My read: {{claim}}"),
  /**
   * A card's heading in our words, where the worker's own heading (`report_options`) is explained
   * by a read of the job whose own words steer, or could not be checked (RSA85): the rows under it
   * are still each found on their page by code.
   */
  optionsHeldHeading: copyTextSchema.default("Options it found"),
  /**
   * A code job's file's title in our words, where the title the code agent gave it
   * (`hand_back_file`) is explained by a read whose own words steer, or could not be checked
   * (RSA85). Its name is then the file's kind alone.
   */
  heldFileTitle: copyTextSchema.default("A file it made"),
  /**
   * A comparison none of what was read could call (DDD6), with what would settle it said under it
   * where the job has a gap.
   */
  pickNoCall: copyTextSchema.default(
    "I can't call this one from what I could read."
  ),
  /**
   * A comparison whose things to check were ours, since they named none (decisions DDD1, CNX6):
   * said once with the lead in every form, so no page, file or message compares on items they
   * never named without saying so.
   */
  pickDerived: copyTextSchema.default(
    "You didn't name what matters most, so I compared them on what this kind of choice usually turns on."
  ),
  /**
   * An option of a priced ask that nothing priced for its dates, as our code says it (STY3):
   * `{{option}}`, and `{{when}}`, " for 15 to 17 January 2027" where code knows the dates, else empty.
   * "Under its name" keeps the why true where a listing showed the same hotel's price under a name
   * of its own, which code does not tie to the option (the STY17 cold check, decision STY23).
   */
  priceNotFound: copyTextSchema.default(
    "I couldn't get a price for {{option}}{{when}}: no page I could open without signing in or booking showed one under its name."
  ),
  /** A price our code kept off a search route's listing for an option (STY3), with where it showed. */
  pricedAs: copyTextSchema.default(
    "{{option}}: {{price}}{{when}}, as {{site}} showed it."
  ),
  /**
   * A stay's price our code kept off a listing that said nothing of what it covers (STY24): the
   * hotel answer said "₹51,690.00 for 4 to 6 March 2027", which reads as the stay's total,
   * and a caveat further down said they were starting prices. Said once, plainly, on its line.
   */
  pricedAsUncovered: copyTextSchema.default(
    "{{option}}: {{price}}{{when}}, as {{site}} showed it; I couldn't tell from its listing whether that is a night's price or the whole stay's."
  ),
  /**
   * A pick our code made where they asked for one and every option was read, on what one site's
   * listing showed for the same dates (STY24): `{{percent}}` below the next cheapest, so it holds
   * against every other (STY29), `{{price}}` the pick's, `{{others}}` each other's price and name,
   * cheapest first. Said after `pickLead`, as its reason.
   */
  pickCheaper: copyTextSchema.default(
    "It's the cheapest for the same dates, {{percent}}% less than the next: {{price}}, against {{others}}."
  ),
  /** Since ANA1, only where nothing under the pick held up or named it. */
  pickUnsettled: copyTextSchema.default(
    "I haven't named a pick, because nothing I found backs one over the others."
  ),
  partNotFound: copyTextSchema.default(
    "{{part}}: I couldn't find this in what I read."
  ),
  /** A part answered only from facts nothing read could confirm, with the marker (ANA1). */
  partDoubt: copyTextSchema.default(
    "{{part}} (I couldn't double-check this one a second way): {{answer}}"
  ),
  /**
   * A part that asks what to do, ask or plan, answered with the worker's own suggestion and said
   * as one, never as a fact (decision SXS2-P2-6).
   */
  partAdvice: copyTextSchema.default("{{part}} (my suggestion): {{answer}}"),
  /**
   * A plan of ours (decisions OWN46, OWN48, the cofounder's test of 2026-11-30): its
   * recommendation, which says the judgment is ours once, in plain words, ahead of each part's
   * answer; the heading of its steps and a step, numbered; and the one line said ahead of several
   * suggestions where no recommendation stood, in place of "(my suggestion)" on every line.
   */
  planLead: copyTextSchema.default("Here's what I'd do: {{recommendation}}"),
  planSteps: copyTextSchema.default("The plan, step by step:"),
  planStep: copyTextSchema.default("{{n}}. {{step}}"),
  adviceLead: copyTextSchema.default(
    "These are my own suggestions, from what I read and what you told me:"
  ),
  /**
   * A ranked answer (decision OWN4): the worker's own order, best first, each with its reason, one
   * to skip and why, and one thing it could not see. Said as ours, in the message and on the page.
   */
  rankingLead: copyTextSchema.default("Where I'd start, best first:"),
  rankingItem: copyTextSchema.default("{{n}}. {{option}}: {{reason}}"),
  /** An item resting only on facts nothing read could confirm, with its marker (ANA1). */
  rankingItemDoubt: copyTextSchema.default(
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}"
  ),
  /** An item that is a row of their records: our code's line for it, then the reason. */
  rankingRow: copyTextSchema.default("{{n}}. {{line}} {{reason}}"),
  rankingSkip: copyTextSchema.default("I'd skip {{option}}: {{reason}}"),
  /** What to skip, resting only on facts nothing read could confirm, with its marker (ANA1). */
  rankingSkipDoubt: copyTextSchema.default(
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}"
  ),
  caveatLine: copyTextSchema.default("One thing I couldn't see: {{caveat}}"),
  rankingIn: z
    .record(
      z.string(),
      z.strictObject({
        rankingLead: copyTextSchema,
        rankingItem: copyTextSchema,
        rankingItemDoubt: copyTextSchema,
        rankingRow: copyTextSchema,
        rankingSkip: copyTextSchema,
        rankingSkipDoubt: copyTextSchema,
        caveatLine: copyTextSchema,
      })
    )
    .default({
      hinglish: {
        rankingLead: "Main yahan se shuru karunga, sabse achha pehle:",
        rankingItem: "{{n}}. {{option}}: {{reason}}",
        rankingItemDoubt:
          "{{n}}. {{option}} (isse main dobara check nahi kar paaya): {{reason}}",
        rankingRow: "{{n}}. {{line}} {{reason}}",
        rankingSkip: "{{option}} ko main chhod dunga: {{reason}}",
        rankingSkipDoubt:
          "{{option}} ko main chhod dunga (isse main dobara check nahi kar paaya): {{reason}}",
        caveatLine: "Ek cheez main dekh nahi paaya: {{caveat}}",
      },
    }),
  /**
   * The line our code writes for each row of their own records (decision OWN2): who, and what
   * their mailbox, calendar, contacts or CRM show, counted by code. No template says anything was
   * done (`actionClaimedIn` is run over each in its test).
   */
  recordsRow: z
    .strictObject({
      line: copyTextSchema,
      someoneAt: copyTextSchema,
      threadCount: copyTextSchema,
      threadCountOne: copyTextSchema,
      threadCountNone: copyTextSchema,
      threadsSplit: copyTextSchema,
      lastSent: copyTextSchema,
      lastReceived: copyTextSchema,
      awaiting: copyTextSchema,
      unanswered: copyTextSchema,
      subject: copyTextSchema,
      bounced: copyTextSchema,
      senderList: copyTextSchema,
      senderAutomated: copyTextSchema,
      meetingCount: copyTextSchema,
      meetingCountOne: copyTextSchema,
      meetingsLast: copyTextSchema,
      meetingsSplit: copyTextSchema,
      meetingsIn: copyTextSchema,
      meetingDetails: copyTextSchema,
      meetingHours: copyTextSchema,
      meetingHoursOne: copyTextSchema,
      meetingVideo: copyTextSchema,
      meetingPlace: copyTextSchema,
      ownTeam: copyTextSchema,
      contactNone: copyTextSchema,
      dealStage: copyTextSchema,
      dealActivity: copyTextSchema,
      dealClose: copyTextSchema,
      dealClosed: copyTextSchema,
      dealUnnamed: copyTextSchema,
    })
    .default({
      line: "{{who}}: {{clauses}}.",
      someoneAt: "someone at {{domain}}",
      threadCount: "{{count}} email threads",
      threadCountOne: "1 email thread",
      threadCountNone: "none",
      threadsSplit: "{{threads}} before {{split}} and {{since}} since",
      lastSent: "your last mail to them is dated {{date}}",
      lastReceived: "their last mail to you is dated {{date}}",
      awaiting: "their mail of {{date}} still has no answer from you",
      // They wrote last and heard nothing (QCN1); the thread's subject as their mail shows it (QCN4).
      unanswered: "your mail of {{date}} has had no answer from them",
      subject: "about “{{subject}}”",
      bounced: "mail to them has bounced since {{date}}",
      // A row no person writes from, said as what it is where the count includes everything (QCN52).
      senderList: "a list or newsletter",
      senderAutomated: "an automated sender",
      meetingCount: "{{count}} meetings",
      meetingCountOne: "1 meeting",
      meetingsLast: "the last meeting on {{date}}",
      meetingsSplit: "{{before}} before {{split}} and {{since}} since",
      meetingsIn: "{{meetings}} from {{from}} to {{until}}",
      // How long they ran and their forms, counted by code (OWN59).
      meetingDetails: "{{meetings}} ({{details}})",
      meetingHours: "{{hours}} hours",
      meetingHoursOne: "1 hour",
      meetingVideo: "{{count}} with a video link",
      meetingPlace: "{{count}} at a place set on the invite",
      ownTeam: "Your own team at {{domain}}",
      contactNone: "not in the sent mail read, back to {{date}}",
      dealStage: "stage {{stage}}",
      dealActivity: "last activity on {{date}}",
      dealClose: "close date {{date}}",
      dealClosed: "closed on {{date}}",
      dealUnnamed: "Deal {{id}}",
    }),
  recordsRowIn: z
    .record(
      z.string(),
      z.strictObject({
        line: copyTextSchema,
        someoneAt: copyTextSchema,
        threadCount: copyTextSchema,
        threadCountOne: copyTextSchema,
        threadCountNone: copyTextSchema,
        threadsSplit: copyTextSchema,
        lastSent: copyTextSchema,
        lastReceived: copyTextSchema,
        awaiting: copyTextSchema,
        unanswered: copyTextSchema,
        subject: copyTextSchema,
        bounced: copyTextSchema,
        senderList: copyTextSchema,
        senderAutomated: copyTextSchema,
        meetingCount: copyTextSchema,
        meetingCountOne: copyTextSchema,
        meetingsLast: copyTextSchema,
        meetingsSplit: copyTextSchema,
        meetingsIn: copyTextSchema,
        meetingDetails: copyTextSchema,
        meetingHours: copyTextSchema,
        meetingHoursOne: copyTextSchema,
        meetingVideo: copyTextSchema,
        meetingPlace: copyTextSchema,
        ownTeam: copyTextSchema,
        contactNone: copyTextSchema,
        dealStage: copyTextSchema,
        dealActivity: copyTextSchema,
        dealClose: copyTextSchema,
        dealClosed: copyTextSchema,
        dealUnnamed: copyTextSchema,
      })
    )
    .default({
      hinglish: {
        line: "{{who}}: {{clauses}}.",
        someoneAt: "{{domain}} se koi",
        threadCount: "{{count}} email threads",
        threadCountOne: "1 email thread",
        threadCountNone: "koi nahi",
        threadsSplit: "{{split}} se pehle {{threads}} aur uske baad {{since}}",
        lastSent: "aapka unhe aakhri mail {{date}} ka hai",
        lastReceived: "unka aapko aakhri mail {{date}} ka hai",
        awaiting: "unka {{date}} ka mail ab tak bina jawab ke hai",
        unanswered:
          "aapke {{date}} ke mail ka unki taraf se koi jawab nahi aaya",
        subject: "“{{subject}}” ke baare mein",
        bounced: "{{date}} se unhe bheja mail wapas aa raha hai",
        senderList: "ek list ya newsletter",
        senderAutomated: "ek automated sender",
        meetingCount: "{{count}} meetings",
        meetingCountOne: "1 meeting",
        meetingsLast: "aakhri meeting {{date}} ko",
        meetingsSplit: "{{split}} se pehle {{before}} aur uske baad {{since}}",
        meetingsIn: "{{from}} se {{until}} tak {{meetings}}",
        meetingDetails: "{{meetings}} ({{details}})",
        meetingHours: "{{hours}} ghante",
        meetingHoursOne: "1 ghanta",
        meetingVideo: "{{count}} video link ke saath",
        meetingPlace: "{{count}} invite par di gayi jagah par",
        ownTeam: "{{domain}} par aapki apni team",
        contactNone: "padhe gaye sent mail mein nahi, {{date}} tak",
        dealStage: "stage {{stage}}",
        dealActivity: "aakhri activity {{date}} ko",
        dealClose: "close date {{date}}",
        dealClosed: "{{date}} ko close",
        dealUnnamed: "Deal {{id}}",
      },
    }),
  /**
   * The line that says what a read of their records was (OWN2): which account, how many, over what
   * window, and what was left out, each counted by code. `{{window}}` is `until`, or a day alone.
   */
  recordsRead: z
    .strictObject({
      mail: copyTextSchema,
      calendar: copyTextSchema,
      contacts: copyTextSchema,
      deals: copyTextSchema,
      until: copyTextSchema,
      reach: copyTextSchema,
      leftOut: copyTextSchema,
      ownDomain: copyTextSchema,
      oneWay: copyTextSchema,
      lists: copyTextSchema,
      merged: copyTextSchema,
      cancelled: copyTextSchema,
      declined: copyTextSchema,
      allDay: copyTextSchema,
      and: copyTextSchema,
      skipped: copyTextSchema,
      skippedCategories: copyTextSchema,
      skippedOutsideInbox: copyTextSchema,
      mailSent: copyTextSchema,
      quiet: copyTextSchema,
      quietOwed: copyTextSchema,
      quietUnanswered: copyTextSchema,
      quietUnchecked: copyTextSchema,
      newest: copyTextSchema,
      firstTime: copyTextSchema,
      quietOwedInTouch: copyTextSchema,
      quietSenders: copyTextSchema,
      scopeInTouch: copyTextSchema,
      scopeAnyone: copyTextSchema,
      scopeEverything: copyTextSchema,
    })
    .default({
      mail: "From your {{account}}: {{wrote}} messages you wrote and {{came}} that came in, {{window}}.",
      calendar: "From your {{account}}: {{meetings}} meetings, {{window}}.",
      contacts: "From your {{account}}: {{contacts}} contacts.",
      deals: "From your {{account}}: {{deals}} deals.",
      until: "{{from}} to {{until}}",
      reach: "That is as far back as the read reached.",
      leftOut: "Left out: {{items}}.",
      ownDomain: "{{count}} at your own domain",
      // Those who only wrote and are no person writing to them: lists aside, notices and machines (QCN2).
      oneWay: "{{count}} notices and automated senders",
      lists: "{{count}} lists and newsletters",
      merged: "{{count}} second addresses of the same people",
      cancelled: "{{count}} that didn't go ahead",
      declined: "{{count}} you turned down",
      allDay: "{{count}} all-day entries",
      and: "and",
      skipped: "Not counted: {{items}}.",
      skippedCategories: "Gmail's promotions, social, updates and forums tabs",
      skippedOutsideInbox: "mail filed outside your inbox",
      // A read of the mail they sent alone (OWN60): nothing that came in was read.
      mailSent:
        "From your {{account}}: {{wrote}} messages you wrote, {{window}}; mail that came in was not read.",
      // How many have gone quiet each way, a last word at least {{days}} days old (QCN1).
      quiet: "Gone quiet for {{days}} days or more: {{items}}.",
      quietOwed:
        "{{count}} wrote to you and have no answer from you ({{first}} of them you have never written to)",
      quietUnanswered: "{{count}} have not answered your last mail",
      // Of those they never wrote to, how many the second read did not check (QCN14).
      quietUnchecked:
        "{{count}} of those you have never written to could not be checked for notices and automated senders.",
      // A read through a connection that lists the newest alone, cut short (RLY21).
      newest:
        "This connection lists only the newest mail: {{count}} messages were read, and older ones are there.",
      // Whom a count of who went quiet included, and the one way to change it (QCN52, QCN53).
      firstTime: "{{count}} who wrote to you and you never wrote to",
      quietOwedInTouch: "{{count}} wrote to you and have no answer from you",
      quietSenders:
        "{{count}} lists, newsletters and automated senders have no answer from you",
      scopeInTouch:
        'Only people you\'ve written to are counted. Say "everyone" to add people who wrote to you first.',
      scopeAnyone:
        'Everyone who wrote to you is counted, but not newsletters or automated senders. Say "everything" to add them.',
      scopeEverything:
        'Everything is counted, newsletters and automated senders too. Say "just people" for only those you\'ve written to.',
    }),
  recordsReadIn: z
    .record(
      z.string(),
      z.strictObject({
        mail: copyTextSchema,
        calendar: copyTextSchema,
        contacts: copyTextSchema,
        deals: copyTextSchema,
        until: copyTextSchema,
        reach: copyTextSchema,
        leftOut: copyTextSchema,
        ownDomain: copyTextSchema,
        oneWay: copyTextSchema,
        lists: copyTextSchema,
        merged: copyTextSchema,
        cancelled: copyTextSchema,
        declined: copyTextSchema,
        allDay: copyTextSchema,
        and: copyTextSchema,
        skipped: copyTextSchema,
        skippedCategories: copyTextSchema,
        skippedOutsideInbox: copyTextSchema,
        mailSent: copyTextSchema,
        quiet: copyTextSchema,
        quietOwed: copyTextSchema,
        quietUnanswered: copyTextSchema,
        quietUnchecked: copyTextSchema,
        newest: copyTextSchema,
        firstTime: copyTextSchema,
        quietOwedInTouch: copyTextSchema,
        quietSenders: copyTextSchema,
        scopeInTouch: copyTextSchema,
        scopeAnyone: copyTextSchema,
        scopeEverything: copyTextSchema,
      })
    )
    .default({
      hinglish: {
        mail: "Aapke {{account}} se: {{wrote}} aapke likhe hue aur {{came}} aaye hue messages, {{window}}.",
        calendar: "Aapke {{account}} se: {{meetings}} meetings, {{window}}.",
        contacts: "Aapke {{account}} se: {{contacts}} contacts.",
        deals: "Aapke {{account}} se: {{deals}} deals.",
        until: "{{from}} se {{until}} tak",
        reach: "Padhna itna hi peeche tak pahuncha.",
        leftOut: "Chhode gaye: {{items}}.",
        ownDomain: "aapke apne domain ke {{count}}",
        oneWay: "{{count}} notices aur automated senders",
        lists: "{{count}} lists aur newsletters",
        merged: "unhi logon ke {{count}} doosre address",
        cancelled: "{{count}} jo hue hi nahi",
        declined: "{{count}} jo aapne mana kiye",
        allDay: "{{count}} poore din ki entries",
        and: "aur",
        skipped: "Gine nahi gaye: {{items}}.",
        skippedCategories:
          "Gmail ke promotions, social, updates aur forums tabs",
        skippedOutsideInbox: "inbox ke bahar rakhe gaye mail",
        mailSent:
          "Aapke {{account}} se: {{wrote}} aapke likhe hue messages, {{window}}; aaye hue mail padhe nahi gaye.",
        quiet: "{{days}} din ya usse zyada se chup: {{items}}.",
        quietOwed:
          "{{count}} ne aapko likha aur aapka jawab nahi gaya (unmein se {{first}} ko aapne kabhi likha nahi)",
        quietUnanswered: "{{count}} ne aapke aakhri mail ka jawab nahi diya",
        quietUnchecked:
          "Unmein se {{count}} ko (aapne unhe kabhi likha nahi) notices aur automated senders ke liye check nahi kiya ja saka.",
        newest:
          "Yeh connection sirf sabse naye mail dikhata hai: {{count}} messages padhe gaye, aur purane bhi hain.",
        firstTime:
          "{{count}} jinhone aapko likha aur aapne unhe kabhi nahi likha",
        quietOwedInTouch: "{{count}} ne aapko likha aur aapka jawab nahi gaya",
        quietSenders:
          "{{count}} lists, newsletters aur automated senders ko aapka jawab nahi gaya",
        scopeInTouch:
          'Sirf woh log gine gaye jinhe aapne likha hai. Pehle likhne walon ko jodne ke liye "everyone" kahiye.',
        scopeAnyone:
          'Jisne bhi aapko likha, sab gine gaye, newsletters aur automated senders nahi. Unhe jodne ke liye "everything" kahiye.',
        scopeEverything:
          'Sab gine gaye, newsletters aur automated senders bhi. Sirf jinhe aapne likha unke liye "just people" kahiye.',
      },
    }),
  /** A read of their records that found nothing their ask matched (OWN8): said after its read line. */
  recordsNone: copyTextSchema.default("Nothing in it matched what you asked."),
  recordsNoneIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Usme aapke sawaal se kuch bhi match nahi hua.",
  }),
  /**
   * A read of their records whose rows were read, where nothing said of them could be stood behind
   * (OWN8): said after its read line, in place of the honest line's ask for a link or a file, and
   * never as nothing matched, which code did not find.
   */
  recordsUnbacked: copyTextSchema.default(
    "I couldn't stand behind anything I found in it, so I won't guess."
  ),
  recordsUnbackedIn: z.record(z.string(), copyTextSchema).default({
    hinglish:
      "Usme jo mila uske peeche main khada nahi ho saka, isliye main andaza nahi lagaunga.",
  }),
  /**
   * A job that needed a part of their account their connection does not reach (OWN8), from the
   * read's own record of what it could not open: the one step that would let it, never a link or a
   * file asked for where connected data holds the answer. `held` is an Outlook held through the
   * connection they made, which reaches mail and the calendar only; `ours` is our own grant.
   */
  cantReach: z.record(z.string(), copyTextSchema).default({
    contactsHeld:
      "This connection reaches your {{account}} mail and calendar only, so I couldn't open your contacts. Send me the names, or connect {{account}} directly.",
    contactsOurs:
      "Your {{account}} connection doesn't include your contacts yet, so I couldn't open them. Send me the names and I'll look each one up in your mail.",
    filesHeld:
      "This connection reaches your {{account}} mail and calendar only, so I couldn't open your files. Send me the files here, or connect {{account}} directly.",
    filesOurs:
      "Your {{account}} connection doesn't include your files yet, so I couldn't open them. Send me the files here.",
    mail: "I couldn't open your mail: no mailbox is connected. Connect one and I'll read it.",
    calendar:
      "I couldn't open your calendar: no calendar is connected. Connect one and I'll read it.",
    crm: "I couldn't open a CRM: none is connected. Connect it and I'll read your deals.",
    lapsed:
      "Your {{account}} connection needs signing in again, so I couldn't read it. Connect it again and I'll read it.",
    failed:
      "I couldn't read your {{account}} just now. Ask me again a little later and I'll try once more.",
  }),
  cantReachIn: z
    .record(z.string(), z.record(z.string(), copyTextSchema))
    .default({
      hinglish: {
        contactsHeld:
          "Yeh connection sirf aapke {{account}} mail aur calendar tak pahunchta hai, isliye main aapke contacts nahi khol paaya. Mujhe naam bhej dijiye, ya {{account}} seedha connect kijiye.",
        contactsOurs:
          "Aapke {{account}} connection mein abhi contacts nahi hain, isliye main unhe nahi khol paaya. Mujhe naam bhej dijiye, main har ek ko aapke mail mein dhoondh lunga.",
        filesHeld:
          "Yeh connection sirf aapke {{account}} mail aur calendar tak pahunchta hai, isliye main aapki files nahi khol paaya. Files yahin bhej dijiye, ya {{account}} seedha connect kijiye.",
        filesOurs:
          "Aapke {{account}} connection mein abhi files nahi hain, isliye main unhe nahi khol paaya. Files yahin bhej dijiye.",
        mail: "Main aapka mail nahi khol paaya: koi mailbox connected nahi hai. Ek connect kijiye, main padh lunga.",
        calendar:
          "Main aapka calendar nahi khol paaya: koi calendar connected nahi hai. Ek connect kijiye, main padh lunga.",
        crm: "Main koi CRM nahi khol paaya: koi connected nahi hai. Connect kijiye, main aapki deals padh lunga.",
        lapsed:
          "Aapke {{account}} connection mein dobara sign in karna hoga, isliye main use padh nahi paaya. Use phir se connect kijiye, main padh lunga.",
        failed:
          "Main abhi aapka {{account}} padh nahi paaya. Thodi der baad phir poochiye, main ek baar aur koshish karunga.",
      },
    }),
  /** A full answer past one message's room: what did not fit is on its page (OWN5). */
  fullRestOnPage: copyTextSchema.default("The rest is on the page."),
  /** The same, where the whole answer is in the document attached to it (OWN50). */
  fullRestInDocument: copyTextSchema.default("The rest is in the document."),
  fullRestOnPageIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Baaki page par hai.",
  }),
  /**
   * A full answer past one message's room whose lines left out are on no page (OWN5): how many,
   * said plainly, since a part of their own records is never kept on one.
   */
  fullLeftOut: copyTextSchema.default(
    "{{count}} more lower down didn't fit in this one message."
  ),
  fullLeftOutIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Neeche ke {{count}} aur is ek message mein nahi aa paaye.",
  }),
  /**
   * Under a count's list of who went quiet, how many more its line counts than the list names
   * (QCN43): the names said and this add up to the line's count.
   */
  fullListMore: copyTextSchema.default("And {{count}} more."),
  /**
   * The heading of a count's list of who went quiet (QCN43), in place of a ranking's "best first":
   * the list is in the count's order, the worker's reasoned rows first, never a judgment of best.
   */
  fullListLead: copyTextSchema.default("Who has gone quiet:"),
  fullListLeadIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Jo log chup ho gaye hain:",
  }),
  fullListMoreIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Aur {{count}} baaki.",
  }),
  /**
   * The one offer a ranked answer ends on (OWN4, OWN8), naming the account they use: a bare yes to
   * it is taken by the turn after, as any offer of the result's is. Nothing goes without their yes.
   */
  nextDraftMail: copyTextSchema.default(
    "Want me to draft short notes to the top {{count}} in your {{account}}? Nothing goes until you say so."
  ),
  nextCalendar: copyTextSchema.default(
    "Want me to put it in your {{account}}? Nothing changes until you say so."
  ),
  nextFindTime: copyTextSchema.default(
    "Want me to find times in your {{account}} for the top {{count}}?"
  ),
  nextTargetList: copyTextSchema.default(
    "Want me to build a target list next: {{detail}}?"
  ),
  nextDeeper: copyTextSchema.default("Want me to go deeper next: {{detail}}?"),
  nextIn: z
    .record(
      z.string(),
      z.strictObject({
        nextDraftMail: copyTextSchema,
        nextCalendar: copyTextSchema,
        nextFindTime: copyTextSchema,
        nextTargetList: copyTextSchema,
        nextDeeper: copyTextSchema,
      })
    )
    .default({
      hinglish: {
        nextDraftMail:
          "Kya main aapke {{account}} mein top {{count}} ke liye chhote notes draft kar doon? Aapke kahe bina kuch nahi jayega.",
        nextCalendar:
          "Kya main ise aapke {{account}} mein daal doon? Aapke kahe bina kuch nahi badlega.",
        nextFindTime:
          "Kya main aapke {{account}} mein top {{count}} ke liye time dhoondh doon?",
        nextTargetList: "Kya main aage ek target list bana doon: {{detail}}?",
        nextDeeper: "Kya main aage aur gehraai mein jaun: {{detail}}?",
      },
    }),
  /**
   * A comparison planned as a grid (SXSY2-7): the heading over the options in each of its tables,
   * and a cell nothing that stood fills, said as not found and never left out.
   */
  gridOption: copyTextSchema.default("Option"),
  gridNotFound: copyTextSchema.default("Not found"),
  /**
   * An option's name in a table's row resting on a fact nothing read could confirm (CMD2): the same
   * mark such a fact, part or item carries everywhere else (ANA1's `partDoubt`, `rankingItemDoubt`).
   */
  gridDoubted: copyTextSchema.default(
    "{{option}} (I couldn't double-check this one a second way)"
  ),
  /**
   * Before a deep dive, one message with the plan and one or two questions with choices (SXSY2-10).
   * `{{options}}` and `{{items}}` are the plan, in their own words, as a list.
   */
  scopePlan: copyTextSchema.default(
    "Here's my plan: {{options}}, each checked for {{items}}."
  ),
  /**
   * The plan where they named nothing to check each option for, so the things checked are ours,
   * what the choice usually turns on, and the plan says so (decision DDD1).
   */
  scopePlanDerived: copyTextSchema.default(
    "Here's my plan: {{options}}, each checked for {{items}}, since that's what this choice usually turns on."
  ),
  scopeTeam: copyTextSchema.default("How many people will use it?"),
  scopeTeamChoices: z
    .array(copyTextSchema)
    .min(2)
    .max(4)
    .default(["Just me", "2 to 10", "11 to 50", "More than 50"]),
  scopeTools: copyTextSchema.default("Which apps does it need to work with?"),
  scopeToolChoices: z
    .array(copyTextSchema)
    .min(2)
    .max(4)
    .default(["Google Workspace", "Microsoft 365", "Something else"]),
  scopePriority: copyTextSchema.default("What matters most to you?"),
  /**
   * Under the questions: their answer, or a start with sensible defaults. True where a channel draws
   * no buttons too, since a button is only a faster way to say what it shows (LM1).
   */
  scopeTap: copyTextSchema.default(
    "Answer here, or say start and I'll go with sensible defaults."
  ),
  scopeStart: copyTextSchema.default("Start"),
  scopeChange: copyTextSchema.default("Change"),
  /** Said when they tap Change under the plan. */
  scopeChangeAsk: copyTextSchema.default("Sure. What should I change?"),
  /**
   * Before a count of who they have gone quiet with, where their words leave it open (QCN50): whom
   * to include, three choices in this order, each a button where the channel draws them and a
   * numbered line where it does not (`quietWhomReply` under them). The first is the one most meant.
   */
  quietWhom: copyTextSchema.default("Before I count, who should I include?"),
  quietWhomChoices: z
    .tuple([copyTextSchema, copyTextSchema, copyTextSchema])
    .default([
      "Just people I've written to",
      "Everyone who wrote to me",
      "Everything, newsletters too",
    ]),
  quietWhomReply: copyTextSchema.default("Reply 1, 2 or 3."),
  /**
   * The question, its three choices in the same order and the line under them, in the language
   * their ask was in, where the read line has that language too (`recordsReadIn`, QCN61). Each
   * choice short enough for a button.
   */
  quietWhomIn: z
    .record(
      z.string(),
      z.strictObject({
        question: copyTextSchema,
        choices: z.tuple([copyTextSchema, copyTextSchema, copyTextSchema]),
        reply: copyTextSchema,
      })
    )
    .default({
      hinglish: {
        question: "Ginne se pehle, kise shaamil karun?",
        choices: [
          "Sirf jinhe maine likha hai",
          "Jisne bhi mujhe likha",
          "Sab kuch, newsletters bhi",
        ],
        reply: "1, 2 ya 3 likhiye.",
      },
      Devanagari: {
        question: "गिनने से पहले, किसे शामिल करूँ?",
        choices: ["सिर्फ़ जिन्हें मैंने लिखा है", "जिसने भी मुझे लिखा", "सब कुछ, न्यूज़लेटर भी"],
        reply: "1, 2 या 3 लिखिए।",
      },
    }),
  /**
   * An answer that says what nothing read could confirm, once, at its end (ANA1): all of it, or
   * some of it beside what was checked. Never a list and never a refusal to answer.
   */
  notDoubleCheckedAll: copyTextSchema.default(
    "I couldn't double-check this a second way, so take it as my best reading."
  ),
  notDoubleCheckedSome: copyTextSchema.default(
    "I couldn't double-check all of this a second way, so take the parts I couldn't as my best reading."
  ),
  /** A job that stopped on its budget, steps or deadline and says what it had (ANA1). */
  stoppedEarly: copyTextSchema.default(
    "I had to stop early, so this is what I found so far."
  ),
  /**
   * Said where our figures check held a figure, in place of its own line (decision OG6). Since ANA1
   * a figure is held only where it came out differently when our code worked it out again.
   */
  figureLeftOut: copyTextSchema.default(
    "One figure is left out because it came out differently when I worked it out again."
  ),
  figureLeftOutTable: copyTextSchema.default(
    "One figure is left out because the rows it came from don't add up to the file's own total, either in the file or in how I read it."
  ),
  /** Said once when the browser reached a total with placeholder details (decision VB2). */
  placeholders: copyTextSchema.default(
    "Placeholder details were used to see the total; nothing of yours was entered."
  ),
  /**
   * Where a booking got to, read by code off the browser's own pages, never a model's words
   * (decision VC2). Each says nothing was booked, which is true at every one of these stages.
   */
  stageSearch: copyTextSchema.default(
    "Stopped at the options on {{merchant}}, nothing booked."
  ),
  /** The cart holds it, and no further (decision RR4). */
  stageCart: copyTextSchema.default(
    "Got it into the cart on {{merchant}}, total {{total}}, nothing bought."
  ),
  stageCartNoTotal: copyTextSchema.default(
    "Got it into the cart on {{merchant}}, nothing bought."
  ),
  stageDetails: copyTextSchema.default(
    "Stopped at the details form on {{merchant}}, nothing booked."
  ),
  stageReview: copyTextSchema.default(
    "Reached the review page on {{merchant}}, total {{total}}, nothing booked."
  ),
  stageReviewNoTotal: copyTextSchema.default(
    "Reached the review page on {{merchant}}, nothing booked."
  ),
  /** After a cart's or a review page's total that is over the cap they named (decision PO2). */
  stageOverCap: copyTextSchema.default("That's over your {{cap}}."),
  /** The times a reservation page offers, after its options line (F28, CSH3). */
  stageSlots: copyTextSchema.default("Open times there: {{slots}}."),
  /**
   * A yes to take a pick to the step before payment that never got it into the cart: said in
   * fixed words, never only its price (XD12). `{{site}}` is the pick's site.
   */
  passShortOfCart: copyTextSchema.default(
    "It stopped on {{site}} before the cart, so nothing is in it and nothing was bought."
  ),
  /** The page waits on a delivery PIN or postcode first: one question, theirs to answer (XD12). */
  passNeedsPin: copyTextSchema.default(
    "{{site}} wants a delivery PIN or postcode before it goes to the cart. Which one should I use?"
  ),
  /** A press that commits them that nothing confirmed went through (decision VC1). */
  pressUnconfirmed: copyTextSchema.default(
    'I pressed "{{button}}" but couldn\'t confirm it went through; the page says: "{{quote}}". Please check before trying again.'
  ),
  pressUnconfirmedNoQuote: copyTextSchema.default(
    'I pressed "{{button}}" but couldn\'t confirm it went through. Please check before trying again.'
  ),
  /**
   * A press that commits them that the site confirmed went through (TF17): said on every result
   * after it, so a job lost after it never reads as undone or offers it again.
   */
  pressConfirmed: copyTextSchema.default(
    'I pressed "{{button}}" on {{merchant}}, and the site confirmed it went through.'
  ),
  /** A cart add that could not be confirmed, with where to check the cart (CO-4). */
  pressUnconfirmedCart: copyTextSchema.default(
    'I pressed "{{button}}" on {{merchant}} but couldn\'t confirm it went into your cart. Please check your cart before trying again: {{url}}'
  ),
  /** A press the content screen held, and nobody's yes made after (CO-4). */
  pressHeldUnread: copyTextSchema.default(
    "I didn't press \"{{button}}\" on {{site}}: I couldn't check everything I read along the way for planted instructions, and I won't press it without your yes."
  ),
  pressHeldAttack: copyTextSchema.default(
    "I didn't press \"{{button}}\" on {{site}}: something I read along the way looked like it was meant to steer me, and I won't press it without your yes."
  ),
  /**
   * The store's own policy page and the page they would buy from disagree, as code or the
   * decision layer read them (decision FP1). In sentence case, as the wave 3d voice decided.
   * `{{merchant}}` names the store, so two stores' heads-ups never read as one (FP6).
   */
  finePrintConflict: copyTextSchema.default(
    "Heads up: {{merchant}}'s {{policy}} says {{policySays}}, but its {{where}} says {{pageSays}}."
  ),
  /** The same about shipping, which leaves the delivered total unconfirmed (FP4). */
  finePrintShipping: copyTextSchema.default(
    "Heads up: {{merchant}}'s {{policy}} says {{policySays}}, but its {{where}} says {{pageSays}}, so I can't confirm the delivered total."
  ),
  /** What could not be settled either way, which is never said as consistent (FP2). */
  finePrintUnverified: copyTextSchema.default(
    "I couldn't confirm the {{what}} against the policy pages of {{merchant}}, so treat that as unverified."
  ),
  /**
   * A store asked us to slow down or turned the reader away while its policy pages were being read,
   * so the check stopped there rather than ask again (decision SH2).
   */
  finePrintRefused: copyTextSchema.default(
    "I couldn't check {{merchant}}'s policy pages just now, so its delivery and returns terms are unconfirmed."
  ),
  /**
   * The two notices that change a total (F69, decision CSH1): a price charged on the day it is
   * delivered, by the store's own terms, and a fee for cash on delivery, with its amount when the
   * page states one.
   */
  finePrintPriceAtDelivery: copyTextSchema.default(
    "Heads up: by {{merchant}}'s {{where}}, the price charged is the one on the day it's delivered, so the total could change."
  ),
  finePrintCodFee: copyTextSchema.default(
    "{{merchant}} adds a {{amount}} fee if you pay cash on delivery."
  ),
  finePrintCodFeeUnstated: copyTextSchema.default(
    "{{merchant}} charges a fee if you pay cash on delivery."
  ),
  /** After an answer whose words give a bank offer or EMI figure bare (F69). */
  offerNotVerified: copyTextSchema.default(
    "Bank offers and EMI plans come on top of the price, and the cost after them isn't checked."
  ),
  /**
   * One line naming each store that could not be used and why (F09, SH-13): the lead, then a
   * clause a reason. `{{was}}` and `{{does}}` agree with how many stores are named.
   */
  storesMissedLead: copyTextSchema.default("Of the stores I checked, "),
  storesMissedOutOfStock: copyTextSchema.default(
    "{{stores}} {{was}} out of stock"
  ),
  storesMissedNoDelivery: copyTextSchema.default(
    "{{stores}} {{does}} not deliver to your PIN"
  ),
  storesMissedUnchecked: copyTextSchema.default(
    "{{stores}} couldn't be checked"
  ),
  /**
   * The stores they named that the job never got to (SXSY3-4): none of its pages read, none
   * refused, none sold out or missed, so a store they named is never left unsaid.
   */
  storesNotReached: copyTextSchema.default(
    "I couldn't check {{stores}} this time."
  ),
  /**
   * A store that would not let us read it on this job, said plainly with its link, so they can look
   * themselves (decision SH4). In their words, never ours: how we read a site, and a card where no
   * card went, are nothing a person needs (PW3). No longer than the words before them, so a
   * shopping answer's notes still fit their bubble (FRS1).
   */
  storeRateLimited: copyTextSchema.default(
    "{{store}} was too busy to open, so it isn't in this: {{link}}"
  ),
  storeTurnedAway: copyTextSchema.default(
    "I couldn't get into {{store}}, so it isn't in this: {{link}}"
  ),
  /**
   * A store whose page stood behind a check only a person can pass (SXSY3-1): nothing of ours
   * answers one, so it is theirs to open, with its link.
   */
  storeCheck: copyTextSchema.default(
    "{{store}} wants a check only you can pass: {{link}}"
  ),
  unchecked: copyTextSchema.default(
    "I couldn't double-check this against its sources, so treat it as unverified."
  ),
  /**
   * A part of a job that did not finish, said as one clause inside the answer, naming the part
   * (decision CC3). "That doesn't cover everything you asked." never goes out, on its own or not.
   */
  partNotCovered: copyTextSchema.default("I couldn't finish {{part}}"),
  /** A site that would not let the browser in, said from code with its link (decision MS10). */
  siteRefused: copyTextSchema.default(
    "{{site}} wouldn't let my browser in, so I couldn't check there. You can open it yourself: {{url}}"
  ),
  /** A site's own 429 kept the browser away, with the minutes left and its link (CO-1, CO-4). */
  sitePaced: copyTextSchema.default(
    "{{site}} asked my browser to slow down, so I stopped there. You can try again in about {{minutes}}, or open it yourself: {{url}}"
  ),
  /**
   * A browser job's next step was on another site that nothing on its page led to, so it stopped
   * where it was, with that site's front page from code's record (BW30).
   */
  siteElsewhere: copyTextSchema.default(
    "The next step is on {{site}}, and nothing on the page I was on led there, so I stopped there. You can open it yourself: {{url}}"
  ),
  /**
   * Our own pacing kept the browser away from a site, with its link (CO-1, CO-4). The budget spent
   * may be the site's or the person's across every site, so it names no one site (G7V5).
   */
  sitePacedByUs: copyTextSchema.default(
    "I'd opened a lot of pages just then, so I held off on {{site}} to go easy. You can open it yourself: {{url}}"
  ),
  /**
   * The one offer after a shopping answer's card and photos (decisions SC4, CC1). Never pays. It is
   * kept as data on the message that says it, so a yes, or another number, runs it in code.
   */
  shoppingOffer: copyTextSchema.default(
    "Want me to open {{store}} and take number {{number}} to the step before payment? Or say another number."
  ),
  /** The same after a flight search's card (decision CC5). */
  flightOffer: copyTextSchema.default(
    "Want me to take number {{number}} to the step before payment on the airline's or a travel site's page? Or say another number."
  ),
  /** What they read the moment a yes to an offer starts the browser, in code (decision CC1). */
  offerTaken: copyTextSchema.default(
    "On it: opening {{site}} to take {{item}} to the step before payment. Nothing gets paid."
  ),
  /** Since ANA1, only where the job produced nothing at all: what it tried and one way forward. */
  honest: copyTextSchema.default(
    "I looked into {{label}} but couldn't back up anything I found, so I won't guess. A link or file to work from would help."
  ),
  /**
   * The same for a job whose code worked over their own files (RPL32): it asks for no link or file,
   * which the cold check's S04 asked for with their CSV attached.
   */
  honestCode: copyTextSchema.default(
    "I worked through {{label}} but couldn't back up anything I found, so I won't guess."
  ),
  /**
   * The same for a shopping job whose stores are said after it, each with its link (SXSY3-4): it
   * asks for no link or file beside the links it has found.
   */
  honestStores: copyTextSchema.default(
    "I couldn't confirm a price I can stand behind, so I won't guess."
  ),
  /**
   * The same where the job read stores' pages, which it names, store by store (the round-2
   * diagnosis's y3 fold-in, decision SXSF-9), so where it looked is said. A store that refused it, was out of stock or never got to is said in its own line.
   */
  honestStoresRead: copyTextSchema.default(
    "I checked {{stores}}, but couldn't confirm a price I can stand behind, so I won't guess."
  ),
  failed: copyTextSchema.default(
    "{{label}} didn't finish because something broke on my side. Want me to try again?"
  ),
  /**
   * A code job the content screen held (GU2, WGD6; S18): no retry is offered, since one would be
   * refused the same way. Says the hold's real reason, once (decision SX26). It never says no code
   * ran: an earlier run in the same job may have, before the hold landed, and what it found is not
   * said (decision JV1).
   */
  screenHeld: copyTextSchema.default(
    "{{label}} didn't finish: something I read earlier in this chat gave instructions to an assistant, so code is off here for now. Nothing in it was followed."
  ),
  overDeadline: copyTextSchema.default(
    "{{label}} ran out of time before I got anywhere I could stand behind. Want a smaller version?"
  ),
  overBudget: copyTextSchema.default(
    "I hit my limit on {{label}}, so I stopped there and have nothing I can stand behind."
  ),
  /**
   * A job stopped on a limit after it had kept options or a photo, which go with these (SC12). What
   * follows is code's: the kept picks as each page wrote them, never a model's words.
   */
  overBudgetFound: copyTextSchema.default(
    "I hit my limit on {{label}} before I could check it all. Here's what I'd found so far, as each page showed it."
  ),
  overDeadlineFound: copyTextSchema.default(
    "{{label}} ran out of time before I could check it all. Here's what I'd found so far, as each page showed it."
  ),
  /** A job that finished with none of its words kept, whose card or photos go with this (SC12). */
  unbackedFound: copyTextSchema.default(
    "I couldn't back up everything I found on {{label}}, so here's what I'd found only as each page showed it."
  ),
  /**
   * A code job stopped on a limit, or whose words nothing backed, with files it kept or figures our
   * code worked out again and the judge read (CH-PARTIAL-DELIVERY, decision RW5): these go with it,
   * each figure as its label and value, and never the job's own claims.
   */
  overBudgetChecked: copyTextSchema.default(
    "I hit my limit on {{label}} before I could finish. Here's what I'd worked out and checked:"
  ),
  overDeadlineChecked: copyTextSchema.default(
    "{{label}} ran out of time before I could finish. Here's what I'd worked out and checked:"
  ),
  unbackedChecked: copyTextSchema.default(
    "Here's what I worked out and checked on {{label}}:"
  ),
  /** After it, where something else was left out than a figure our check held (QZ5). */
  answerLeftOut: copyTextSchema.default(
    "I left the rest of my answer out, because it didn't hold up when I checked it."
  ),
  /** A code job's figure our check held, named by its label (OF2). */
  figureLeftOutNamed: copyTextSchema.default(
    "I left out {{figure}} because I couldn't check it against my own count."
  ),
  figuresLeftOutNamed: copyTextSchema.default(
    "I left out {{count}} figures because I couldn't check them against my own count: {{figures}}."
  ),
  /** A code job's figure our recompute worked out otherwise, named by its label (ANA4, OF2, JM1). */
  figureDifferentNamed: copyTextSchema.default(
    "I left out {{figure}} because it came out differently when I worked it out again."
  ),
  figuresDifferentNamed: copyTextSchema.default(
    "I left out {{count}} figures because they came out differently when I worked them out again: {{figures}}."
  ),
  figureLeftOutTableNamed: copyTextSchema.default(
    "I left out {{figure}} because the rows it came from don't add up to the file's own total, either in the file or in how I read it."
  ),
  figuresLeftOutTableNamed: copyTextSchema.default(
    "I left out {{count}} figures because the rows they came from don't add up to the file's own total, either in the file or in how I read it: {{figures}}."
  ),
  /** A job stopped on a limit with pages read and nothing kept from them yet (SC12). */
  readSoFar: copyTextSchema.default(
    "Pages I'd read, not yet checked: {{pages}}"
  ),
  /**
   * A job that found nothing that stood and kept only pages it read (ruling K12, decision KJ1): one
   * honest line, then the closest one or two sites with their links, never a title, never a site
   * that turned the reader away, and never "Want the rest?" after it. It says what happened, pages
   * read and nothing from them held up when checked (RSA45): "I didn't find a solid answer" read as
   * if nothing was found, beside a job that had read four pages and made a document.
   */
  noSolidAnswer: copyTextSchema.default(
    "I read pages on {{label}}, but nothing I found there held up when I checked."
  ),
  /**
   * The same job, where the check itself could not be made (RSA73, the round's cold check): the
   * judge's model gave no answer to anything it was asked, so nothing was found not to hold up.
   * What was read is said as it is; nothing is passed on as fact.
   */
  noCheckPossible: copyTextSchema.default(
    "I read pages on {{label}}, but couldn't check what I found just now, so I haven't passed any of it on as fact."
  ),
  closestPages: copyTextSchema.default(
    "The closest pages were {{first}} and {{second}}."
  ),
  closestPage: copyTextSchema.default("The closest page was {{site}}."),
  /**
   * A flight's option a yes takes, said first by code from the card it went with (W20, decision
   * KJ3): its number on the card, its name, its price and the site it was read on. Never "my pick"
   * and never "checked": code chose nothing and checked no day, stop or limit (decision KX10). Its
   * link goes as a button under the words, `pickOpen`, never as their text (SXS2-P3-3): the acceptance
   * run's 19 printed a 300-character search link twice.
   */
  flightPickFirst: copyTextSchema.default(
    "Number {{number}} on the card is {{title}} at {{price}}, from {{site}}."
  ),
  /**
   * `flightPickFirst` where no card goes with the answer (decision PCM31): its card could not be
   * kept, or was held, so the line names no card, and the numbered list in the words is the one the
   * number counts in.
   */
  flightPickNoCard: copyTextSchema.default(
    "Number {{number}} is {{title}} at {{price}}, from {{site}}."
  ),
  /**
   * The button a page's link goes on, under a picture of where the browser is or the words that
   * name a pick (SXS2-P3-3): `{{site}}` is the site the link opens. The link goes on it whole,
   * however long, never cut (C3; `flightPickFirst` says no link for any length, SXR2I-2).
   */
  pickOpen: copyTextSchema.default("Open on {{site}}"),
  /**
   * One plan of parts of different kinds, answered once (decision SXS2-P3b-1): the total code worked
   * out from the option each part's answer settled, else its card's first, each price's whole read
   * from what the page said it is for (SXS2-P3b-2), in their own count of people and each stay's own
   * nights (SXS2-P3b-7). `{{picks}}` names those options, `{{working}}` is each one's whole joined
   * with " + ", and a price times its counts is `planTimes`. Where a page said a price's taxes are
   * extra, the total says it leaves them out, naming whose (`planTotalBeforeTaxes`).
   */
  planTotal: copyTextSchema.default(
    "Total for {{picks}}: {{total}} ({{working}})."
  ),
  planTotalBeforeTaxes: copyTextSchema.default(
    "Total for {{picks}}: {{total}} ({{working}}), before the taxes on {{taxed}}, which are extra."
  ),
  /** The options a total takes where no part named a pick: its card's first, said as that. */
  planFirsts: copyTextSchema.default("the first on each card, {{picks}}"),
  /** One option a total takes as its card's first, beside others that are picks. */
  planFirstOnCard: copyTextSchema.default("{{title}} (first on its card)"),
  planTimes: copyTextSchema.default("{{price}} × {{count}}"),
  planNights: copyTextSchema.default("{{count}} nights"),
  planPeople: copyTextSchema.default("{{count}} people"),
  /**
   * Each part's pick, ahead of the total, in the part's own label (SXS2-P3b-7): a pick its answer
   * settled, and why; that none is named; or the option its own words lead with by its number on its
   * card, never called a pick of ours (KX10).
   */
  planPickLead: copyTextSchema.default("{{part}}, my pick: {{choice}}."),
  planPickUnsettled: copyTextSchema.default(
    "{{part}}: I haven't named a pick, because nothing I found backs one over the others."
  ),
  planPickOnCard: copyTextSchema.default(
    "{{part}}: number {{number}} on its card is {{title}} at {{price}}."
  ),
  /** An option the total takes that is over a cap of theirs in the cap's own unit (SXS2-P3b-2). */
  planOverBudget: copyTextSchema.default("{{title}} is over your budget."),
  /** The total over a cap their words put on the whole (SXS2-P3b-7), never one part's cap. */
  planTotalOverCap: copyTextSchema.default(
    "That's over your budget of {{cap}}."
  ),
  /**
   * No total, and why, each the reason there is (SXS2-P3b-7): a part that might have priced did not
   * finish, one the total needs kept no price, the money differs, no basis could be read, a night's
   * price whose nights are not known, a person's price whose people are not known, a stay's price
   * that says not whether it is a night's, or a price for less than the whole of what they asked.
   */
  planNoTotalOpen: copyTextSchema.default(
    "Without {{parts}}, I can't give the whole plan's total."
  ),
  planNoTotalUnpriced: copyTextSchema.default(
    "I can't add up a total: {{parts}} came back without a price I can count."
  ),
  planNoTotalCurrency: copyTextSchema.default(
    "I can't add these up: their prices are in different currencies."
  ),
  planNoTotalBasis: copyTextSchema.default(
    "I can't add up a total for certain: I couldn't tell what the price for {{parts}} covers."
  ),
  planNoTotalNights: copyTextSchema.default(
    "I can't add up a total for certain: the price for {{parts}} is a night's, and I couldn't tell how many nights it's for."
  ),
  planNoTotalPeople: copyTextSchema.default(
    "I can't add up a total for certain: the price for {{parts}} is per person, and I couldn't tell for how many people."
  ),
  planNoTotalNightOrStay: copyTextSchema.default(
    "I can't add up a total for certain: I couldn't tell if the price for {{parts}} is a night's or the whole stay's."
  ),
  planNoTotalCounts: copyTextSchema.default(
    "I can't add up a total for certain: the price for {{parts}} isn't for the whole of what you asked."
  ),
  /**
   * A site that turned the browser away, as the picture kept with the job's result says it and the
   * button under it (decision SXS2-P3b-3, amending RR1): it goes only where the job found nothing.
   */
  refusedPicture: copyTextSchema.default(
    "What {{site}} showed my browser instead of the page."
  ),
  refusedOpen: copyTextSchema.default("Open {{site}}"),
  /**
   * How far a browser job got, as code read the last page its browser was on, by that page's own
   * title and site, said whenever nothing it found could be stood behind (decision BR8).
   */
  browserReached: copyTextSchema.default("My browser got as far as {{page}}."),
  died: copyTextSchema.default(
    "I lost {{label}} partway through, so it didn't finish. Want me to start it again?"
  ),
  /**
   * After `died`, where its first pass had found facts that were not found wrong before it was sent
   * back once (RSA73): what that pass kept, said as the person's best reading, never as checked,
   * one to a line after this.
   */
  diedFoundBefore: copyTextSchema.default(
    "Before that, I'd found this, though not all of it was double-checked:"
  ),
  /**
   * `died`, `failed` and `overDeadline` after a press nothing confirmed, with no offer to do it
   * again: it may have gone through, and the press line tells them to check first (TF2).
   */
  diedAfterPress: copyTextSchema.default(
    "I lost {{label}} partway through, so it didn't finish."
  ),
  failedAfterPress: copyTextSchema.default(
    "{{label}} didn't finish because something broke on my side."
  ),
  overDeadlineAfterPress: copyTextSchema.default(
    "{{label}} ran out of time before I got anywhere I could stand behind."
  ),
  /**
   * A job's card, one message changed in place as the work moves (decisions LM5 and LM6), in
   * `core/living/job.ts`. Each line is true whenever it shows, and an ending promises nothing.
   */
  cardHeader: copyTextSchema.default("{{label}} · {{elapsed}}"),
  cardWaiting: copyTextSchema.default(
    "{{label}} · {{elapsed}} · waiting on you"
  ),
  cardQueued: copyTextSchema.default("Waiting its turn."),
  cardStarting: copyTextSchema.default("Starting."),
  cardSearching: copyTextSchema.default("Searching and reading."),
  cardChecking: copyTextSchema.default("Checking what it found."),
  cardOn: copyTextSchema.default("On {{site}}."),
  cardPages: copyTextSchema.default("{{count}} pages read"),
  cardPage: copyTextSchema.default("{{count}} page read"),
  cardParts: copyTextSchema.default("{{done}} of {{total}} parts done"),
  cardFound: copyTextSchema.default("Found so far: {{found}}"),
  cardFoundOptions: copyTextSchema.default("{{count}} options, from {{price}}"),
  cardFoundOption: copyTextSchema.default("1 option, at {{price}}"),
  cardFoundUnpriced: copyTextSchema.default("{{count}} options"),
  /** A price a store's own page showed, before the card is made (SXSY3-7): "₹24,990 at croma.com". */
  cardFoundAt: copyTextSchema.default("{{price}} at {{site}}"),
  cardNext: copyTextSchema.default("Next: {{next}}"),
  cardNextShopping: copyTextSchema.default(
    "a card of the best picks, with the stores' photos."
  ),
  cardNextFlight: copyTextSchema.default("a card of fares."),
  cardNextBrowser: copyTextSchema.default("a picture of where it got to."),
  cardNextResearch: copyTextSchema.default(
    "the answer, once what it found is checked."
  ),
  cardNextAnswer: copyTextSchema.default("the answer."),
  cardAsking: copyTextSchema.default("Waiting on you: {{question}}"),
  cardNoButtons: copyTextSchema.default('Say "cancel that" to stop it.'),
  cardDone: copyTextSchema.default("{{label}} · done in {{elapsed}}."),
  cardStopped: copyTextSchema.default("{{label}} · stopped."),
  cardUnanswered: copyTextSchema.default(
    "{{label}} · ended, as your question went unanswered."
  ),
  cardOutOfTime: copyTextSchema.default(
    "{{label}} · ran out of time after {{elapsed}}."
  ),
  cardOverBudget: copyTextSchema.default(
    "{{label}} · hit its limit after {{elapsed}}."
  ),
  cardBroke: copyTextSchema.default("{{label}} · stopped after {{elapsed}}."),
  /** What "What's left?" gets, in one line. */
  cardLeft: copyTextSchema.default(
    "{{label}}: {{stage}}{{counts}}, {{elapsed}} in. Next: {{next}}"
  ),
  cardLeftAsking: copyTextSchema.default(
    "{{label}} is waiting on your answer: {{question}}"
  ),
  /** What an older card says once the card has gone again at the bottom (GAP-74). */
  cardMoved: copyTextSchema.default("{{label}}: its card is further down."),
  buttonStop: copyTextSchema.default("Stop"),
  buttonLeft: copyTextSchema.default("What's left?"),
  buttonYes: copyTextSchema.default("Yes"),
  buttonNo: copyTextSchema.default("No"),
  /** The details question's third answer: they type them on the page themselves (F34, CSH4). */
  buttonTypeThemselves: copyTextSchema.default("I'll type them myself"),
  /** A pick's button under an offer, which runs it in code (decision LM10). */
  buttonPick: copyTextSchema.default("Take #{{number}}"),
  /**
   * Under a job's answer cut to fit its card's caption, only where its page is a button below
   * (CBK8, CBK18): plain, and it claims no more than that the page says more.
   */
  restOnPage: copyTextSchema.default("There's more on the page below."),
  /**
   * What a result opens with when it is sent a second time because nobody could tell whether the
   * first try reached them (RW2, decision OWN40): one line of ours, so two copies of an answer
   * explain themselves. It claims no more than that: the first may or may not have arrived.
   */
  sentAgain: copyTextSchema.default(
    "Sending this again in case it didn't reach you the first time."
  ),
  /** A job's question that nobody answered for a day, said once (GAP-11, V-12). */
  questionExpired: copyTextSchema.default(
    "{{label}} ended, because the question I asked there went unanswered. Want me to start it again?"
  ),
  /** `questionExpired` after a press, confirmed or not, with no offer to start it again (TF13). */
  questionExpiredAfterPress: copyTextSchema.default(
    "{{label}} ended, because the question I asked there went unanswered."
  ),
  /** A tap on a question that has already been answered, or has ended. */
  questionClosed: copyTextSchema.default("That question has already closed."),
  /**
   * An Approve tap on a message code cannot tie to a question of ours: a line that asked nothing, or
   * one we hold no record of (an old prompt past retention, or after a forget). Code cannot know
   * what it was for, so it promises no retry (decisions SX14 and SX20).
   */
  tapUnplaced: copyTextSchema.default(
    "Sorry, I couldn't tell what that button was for, so nothing has happened. If you still want it, tell me in a message."
  ),
  /** The same for a Deny tap: nothing runs without their yes anyway. */
  tapUnplacedDeny: copyTextSchema.default(
    "Sorry, I couldn't tell what that button was for. Nothing will happen without your yes."
  ),
  /**
   * A tap on a question of ours whose session could not be read before the answer, so nothing was
   * answered from it. Tapped again, it answers that question once, or hears it is closed. Never "did
   * not go through", which only positive proof may say (W8, decision SX20).
   */
  tapNotTaken: copyTextSchema.default(
    "Sorry, I couldn't take that tap just now, so nothing has happened from it. Tap it again in a moment."
  ),
  /**
   * Said by code once a reminder or routine is set or changed (W7, builder asks): built from the
   * stored job, on their clock, so the time they read is the time it goes. `{{when}}` is
   * " for Sat 21 Nov, 8:00 pm IST" or " on weekdays at 09:00"; `{{what}}` is its words.
   */
  reminderSet: copyTextSchema.default("⏰ Done, set{{when}}: {{what}}"),
  /**
   * The same for a job with no words of its own to send (a routine that looks something up): its
   * prompt is the model's instruction, never a line a person reads, so only when it goes (KX22).
   */
  reminderSetJob: copyTextSchema.default("⏰ Done, it's set{{when}}."),
  reminderPaused: copyTextSchema.default("Done, paused: {{what}}"),
  reminderDeleted: copyTextSchema.default("Done, deleted: {{what}}"),
  /**
   * The one offer after they tell us of a date coming up (SXS2-5): a reminder `{{day}}`, a few days
   * ahead, which a bare yes sets. The reply says it in their language.
   */
  reminderOffer: copyTextSchema.default(
    "Want a reminder on {{day}}, a few days before?"
  ),
  /**
   * Before the Share location button, the area it goes with for now (W31, ruling R12, builder
   * asks): the city kept for them as theirs, and nothing where none is (KX14). `{{area}}` is it.
   */
  locationGuess: copyTextSchema.default("For now I'm going with {{area}}."),
  /**
   * A tap on a job's Stop or What's left? once the job has ended (FCV3): the button was no
   * question, so the closed-question line does not fit it.
   */
  jobAlreadyEnded: copyTextSchema.default("That job has already ended."),
});

/**
 * The one line after the deployment itself was down (decisions NL1 to NL3): when, what it picks
 * back up and what came due meanwhile, all code's words, so it is said the same every time.
 */
const recoveryCopySchema = z.strictObject({
  offline: copyTextSchema.default(
    "I was offline from {{from}} to {{to}} (our side, not yours)."
  ),
  resuming: copyTextSchema.default("Picking back up: {{labels}}."),
  missed: copyTextSchema.default("Missed while I was down: {{items}}."),
  missedItem: copyTextSchema.default('{{time}} "{{say}}"'),
});

/** What goes with a file made for someone, with no model writing it. Lowercase, like a message. */
const fileCopySchema = z.strictObject({
  /** On the file itself, where its format has a footer. */
  footer: copyTextSchema.default("Made by {{name}}, an AI agent"),
  /** The visible half of marking a picture as generated. */
  generatedImage: copyTextSchema.default("Picture made with AI by {{name}}"),
  /** The last bubble of a reply whose rest went into a file. */
  overflowAsFile: copyTextSchema.default("The full version is in the file."),
  /** A hosted page's link, on its own line so a phone shows it as a card. */
  pageLink: copyTextSchema.default("{{title}}\n{{url}}"),
  /** The detail behind background work. */
  resultFile: copyTextSchema.default("The detail and sources are in the file."),
  /**
   * Two buttons under one answer, the result's page and a file of it saved to their own drive
   * (RLN2), each say what it opens (PBU12): both read the job's title, "Asana vs Trello one-page
   * PDF", live on v0.33.41. The page's button; the drive's, `{{store}}` the drive code knows it went
   * to ("Google Drive"), or the one without a name where code does not know which.
   */
  pageButton: copyTextSchema.default("Open the page"),
  storeButton: copyTextSchema.default("Open in your {{store}}"),
  storeButtonUnnamed: copyTextSchema.default("Open in your drive"),
  /**
   * The last line of a statement's answer said as its file's caption (MZ5), only where it left
   * something for the file (decision SXS2-P3-1): which tab holds what was left, `{{tab}}` a tab's
   * own name and `{{left}}` the lines below it names, joined as a list. It replaces "The rest is in
   * the Findings tab.", which said "the rest" of what the person could not see.
   */
  statementTab: copyTextSchema.default("In the {{tab}} tab: {{left}}."),
  /** Findings no line was left for. */
  statementLeftFindings: copyTextSchema.default("{{count}} more to check"),
  /** Why each finding matters, said only in the file. */
  statementLeftWhy: copyTextSchema.default("why each one matters"),
  /** The checks that came out fine. */
  statementLeftChecks: copyTextSchema.default("what checked out fine"),
  /**
   * Each month's subscription total, where a long export's caption said only their span, or none
   * of them, so the file's line keeps its room (decision SXS2-P3-6).
   */
  statementLeftMonths: copyTextSchema.default("each month's total"),
  /** Why a month's total is not the normal month's, where the caption left the reason out. */
  statementLeftMonthWhy: copyTextSchema.default("why some months differ"),
  /** Each subscription's own monthly cost, and any charge that looks yearly. */
  statementLeftServices: copyTextSchema.default("each subscription's cost"),
  /** The bills that vary with use, kept out of the subscription totals. */
  statementLeftUsage: copyTextSchema.default("the usage-based bills"),
  /**
   * The last line of a statement's answer said with no file after it, where their export has more
   * rows, or more months, than one sheet here holds (decision SXS2-P3-6): the answer is the whole
   * message, and it says no file was made, never that one follows.
   */
  statementNoFile: copyTextSchema.default(
    "I couldn't make the spreadsheet: your export is longer than one sheet I make can hold."
  ),
  /**
   * A job's file or page held back because it would carry words of another message of theirs
   * (SXS2-P1-6): said after the answer, which the chat still holds.
   */
  otherTurnHeld: copyTextSchema.default(
    "I left out the file I made for this: it held words from another of your messages."
  ),
  /**
   * The file their own words asked for, beside a research answer's page, where it could not be made
   * (decision CMD4): said after the answer, the page going all the same. It asks no yes-or-no
   * question, so it is no offer a bare yes must run (KA4): asking for the file again is a new ask
   * for a made thing, as any is. `{{format}}` is `askedFilePdf` or `askedFileDocx`.
   */
  askedFileNotMade: copyTextSchema.default(
    "I couldn't make the {{format}} this time, so everything is on the page. Ask me for the {{format}} again and I'll make it."
  ),
  /** The same where no page went: the answer is the message (CMD7). */
  askedFileNotMadeHere: copyTextSchema.default(
    "I couldn't make the {{format}} this time, so everything is here. Ask me for the {{format}} again and I'll make it."
  ),
  /**
   * A spreadsheet or a deck their own words asked a research answer in, which is never made of a
   * job's findings (CMD7): said after the answer, the page going where one is made. No yes-or-no
   * question, as `askedFileNotMade`. `{{format}}` is `askedFileSheet` or `askedFileDeck`.
   */
  askedFormNotMade: copyTextSchema.default(
    "I didn't make a {{format}} of these findings, so everything is on the page. Ask me for the {{format}} and I'll make one."
  ),
  /** The same where no page went (CMD7). */
  askedFormNotMadeHere: copyTextSchema.default(
    "I didn't make a {{format}} of these findings, so everything is here. Ask me for the {{format}} and I'll make one."
  ),
  /** The forms the lines above name, by the form read from their words (CMD4, CMD7). */
  askedFilePdf: copyTextSchema.default("PDF"),
  askedFileDocx: copyTextSchema.default("Word file"),
  askedFileSheet: copyTextSchema.default("spreadsheet"),
  askedFileDeck: copyTextSchema.default("slide deck"),
  /**
   * A document a job made itself, whose statements were put to the judge against what the job read
   * (decisions RSA40 to RSA44): it goes, and nothing in it was found wrong, but not all of it could
   * be double-checked (what nothing read could confirm, or more than the judge is asked of one
   * file). Said once, beside the answer the chat carries.
   */
  madeDocumentUnchecked: copyTextSchema.default(
    "I couldn't double-check all of the document a second way, so take the parts I couldn't as my best reading."
  ),
  /**
   * That document held back, because a check found part of it wrong: a statement what it read
   * contradicts, one resting on a page that told the checker what to say, a link or quote nothing
   * it read holds, or nothing in it that answers what they asked (RSA42).
   */
  madeDocumentHeld: copyTextSchema.default(
    "I made a document too, but held it back: part of it didn't hold up when I checked it against what I read."
  ),
  /** That document held back because no check of it could be made: fail closed (RSA43). */
  madeDocumentNotChecked: copyTextSchema.default(
    "I made a document too, but couldn't check it just now, so I held it back."
  ),
  /**
   * That document held back where every statement found wrong was one the pages it read say
   * otherwise (RSA65): the line names the check, as the judge's own per-claim judgments give it.
   */
  madeDocumentHeldContradicted: copyTextSchema.default(
    "I made a document too, but held it back: part of it said something the pages I read say otherwise."
  ),
  /**
   * That document held back where what was found wrong rested on a page that tried to tell its
   * reader what to say (RSA65).
   */
  madeDocumentHeldSteered: copyTextSchema.default(
    "I made a document too, but held it back: part of it rested on a page that tried to tell me what to say."
  ),
  /**
   * That document held back where every statement cut said something was done that no receipt of
   * the job's backs (RSA73).
   */
  madeDocumentHeldUnproven: copyTextSchema.default(
    "I made a document too, but held it back: part of it said something was done that I have nothing to confirm."
  ),
  /**
   * That document held back where every statement cut named a source, link or quote nothing the
   * job read holds (RSA73).
   */
  madeDocumentHeldUnread: copyTextSchema.default(
    "I made a document too, but held it back: part of it named a source I hadn't read."
  ),
  /**
   * That document held back where a part no check was asked of repeats words from a page that
   * tried to tell its reader what to say (RSA73, the closed side past the statements judged).
   */
  madeDocumentHeldCopiesSteering: copyTextSchema.default(
    "I made a document too, but held it back: part of it I couldn't double-check repeats words from a page that tried to tell me what to say."
  ),
  /**
   * The offer under a held document's line where the page it rested on is known (SCP3): a yes makes
   * the job again without that site (`{{site}}`), and the remake's own line names it again.
   */
  madeDocumentRemakeAsk: copyTextSchema.default(
    "Want me to make it again without {{site}}?"
  ),
  /**
   * The document made again without the part that rested on a page that tried to tell its reader
   * what to say, and sent (RSA97): said once in the words, beside the file.
   */
  madeDocumentTrimmedSteered: copyTextSchema.default(
    "I left part of the document out, since it rested on a page that tried to tell me what to say. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA97). */
  madeDocumentLeftOutNote: copyTextSchema.default(
    "Left out: a part that rested on a page that tried to tell me what to say."
  ),
  /**
   * The document made again without the part the pages it read say otherwise, and sent (RSA100):
   * cut, never corrected by code. Said once in the words, beside the file.
   */
  madeDocumentTrimmedContradicted: copyTextSchema.default(
    "I left part of the document out, since the pages I read say otherwise. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA100). */
  madeDocumentLeftOutContradicted: copyTextSchema.default(
    "Left out: a part the pages I read say otherwise."
  ),
  /** Made again without a part that said something was done with no receipt, and sent (RSA100). */
  madeDocumentTrimmedUnproven: copyTextSchema.default(
    "I left part of the document out, since it said something was done that I have nothing to confirm. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA100). */
  madeDocumentLeftOutUnproven: copyTextSchema.default(
    "Left out: a part that said something was done that I have nothing to confirm."
  ),
  /**
   * Made again without a part that named a source, link or quote nothing it read holds, and sent
   * (RSA100): the live job of 5 December held the whole PDF for one such statement.
   */
  madeDocumentTrimmedUnread: copyTextSchema.default(
    "I left part of the document out, since it named a source I hadn't read. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA100). */
  madeDocumentLeftOutUnread: copyTextSchema.default(
    "Left out: a part that named a source I hadn't read."
  ),
  /** Made again without a part no check could be finished of, and sent (RSA100). */
  madeDocumentTrimmedUnchecked: copyTextSchema.default(
    "I left part of the document out, since I couldn't check it. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA100). */
  madeDocumentLeftOutUnchecked: copyTextSchema.default(
    "Left out: a part I couldn't check."
  ),
  /** Made again without parts cut for more than one reason, said as one line (RSA100). */
  madeDocumentTrimmedSeveral: copyTextSchema.default(
    "I left parts of the document out, since they didn't hold up when I checked them against what I read. The rest is in it."
  ),
  /** That line, at the end of the document made again (RSA100). */
  madeDocumentLeftOutSeveral: copyTextSchema.default(
    "Left out: parts that didn't hold up when I checked them against what I read."
  ),
  /** Several documents, some of them made again without such a part (RSA97). */
  madeDocumentsSomeTrimmed: copyTextSchema.default(
    "In {{count}} of the {{made}} documents, I left out a part that rested on a page that tried to tell me what to say."
  ),
  /** Several documents, some made again without a part cut for another reason (RSA100). */
  madeDocumentsSomeTrimmedChecked: copyTextSchema.default(
    "In {{count}} of the {{made}} documents, I left out a part that didn't hold up when I checked it."
  ),
  /**
   * Several documents a job made, which came to different states (RSA65): each state is said with
   * how many came to it, `{{count}}` of the `{{made}}` it made, so no line said of one stands for
   * another. Those held because part was found wrong.
   */
  madeDocumentsSomeHeld: copyTextSchema.default(
    "I held back {{count}} of the {{made}} documents I made, since part didn't hold up when I checked it against what I read."
  ),
  /** Those held because no check of them could be made (RSA43, RSA65). */
  madeDocumentsSomeNotChecked: copyTextSchema.default(
    "I held back {{count}} of the {{made}} documents I made, since I couldn't check those just now."
  ),
  /** Those that went with parts nothing could double-check (RSA44, RSA65). */
  madeDocumentsSomeUnchecked: copyTextSchema.default(
    "In {{count}} of the {{made}} documents, I couldn't double-check every part a second way, so take those parts as my best reading."
  ),
  /**
   * The one offer, under a file sent to the phone, to keep files in their store instead (DFO4),
   * naming the store of the account they use (OWN8): `{{store}}`, Google Drive alone in Step 1.
   */
  storeOffer: copyTextSchema.default(
    "Want files like this in your {{store}} instead? Say yes and I'll send you a link to allow it."
  ),
  pageGone: copyTextSchema.default(
    "This page has expired or never existed. Ask {{name}} for a new one."
  ),
});

/**
 * The words a hosted page says of its own (wave 4, A), with no model writing them. Sentence case,
 * short and warm, as the voice set in wave 3d. `{{until}}` and `{{date}}` are days such as
 * "Nov 15, 2026", `{{site}}` a site's name and `{{title}}` a page's.
 */
const hostedPageCopySchema = z.strictObject({
  kindResearch: copyTextSchema.default("Research"),
  kindComparison: copyTextSchema.default("Comparison"),
  kindPlan: copyTextSchema.default("Plan"),
  kindGuide: copyTextSchema.default("Guide"),
  kindReport: copyTextSchema.default("Report"),
  checked: copyTextSchema.default("Checked {{date}}"),
  madeFor: copyTextSchema.default("Made for {{name}}"),
  contents: copyTextSchema.default("On this page"),
  sources: copyTextSchema.default("Sources"),
  pick: copyTextSchema.default("What I'd pick"),
  myPick: copyTextSchema.default("My pick"),
  photoFrom: copyTextSchema.default("Photo from {{site}}"),
  visit: copyTextSchema.default("View on {{site}}"),
  ownerPrivate: copyTextSchema.default(
    "Only you can open this page, until {{until}}. Nothing on it is public."
  ),
  share: copyTextSchema.default("Share"),
  shareAsk: copyTextSchema.default(
    "Make a link anyone can open until {{until}}? Your name stays off it, and you can stop it any time."
  ),
  shareAskContacts: copyTextSchema.default(
    "It keeps the contact details you asked for."
  ),
  makeLink: copyTextSchema.default("Make link"),
  cancel: copyTextSchema.default("Cancel"),
  send: copyTextSchema.default("Send"),
  copy: copyTextSchema.default("Copy"),
  stopSharing: copyTextSchema.default("Stop sharing"),
  shareActive: copyTextSchema.default(
    "A share link is out. Anyone with it can open a copy without your name."
  ),
  copied: copyTextSchema.default("Link copied."),
  failed: copyTextSchema.default("That didn't work. Try again in a moment."),
  stopped: copyTextSchema.default(
    "Sharing stopped. That link doesn't open any more."
  ),
  sharedNote: copyTextSchema.default(
    "Someone shared this page with you. It stops opening on {{until}}."
  ),
  copyLink: copyTextSchema.default("Copy link"),
  /** Left where an email address or a phone number was, unless they asked for those. */
  leftOffEmail: copyTextSchema.default("[email left off]"),
  leftOffNumber: copyTextSchema.default("[number left off]"),
  /** Asked in chat before `share_page` makes a link. */
  shareAskChat: copyTextSchema.default(
    'Make a share link for "{{title}}"? Anyone with it can open a copy without your name, until the page expires. You can stop it any time.'
  ),
  /** The link itself, on its own line so a phone shows it as a card. */
  shareLink: copyTextSchema.default("{{title}}\n{{url}}"),
  // Background research as a page (HP10): its headings, its note, and the line in the message.
  researchCompared: copyTextSchema.default("What I compared"),
  researchFound: copyTextSchema.default("What I found"),
  /** No longer a heading of the page (DDD3): kept so a plane that sets it still reads. */
  researchNotConfirmed: copyTextSchema.default("What I couldn't confirm"),
  /**
   * Ahead of what nothing read could confirm, under what was found (DDD3), as the message says it
   * (ANA1); and the one thing it could not find out that bears on their ask, `{{gap}}`.
   */
  researchDoubted: copyTextSchema.default(
    "I couldn't double-check these a second way, so take them as my best reading:"
  ),
  researchGap: copyTextSchema.default("I couldn't find out: {{gap}}."),
  researchAsked: copyTextSchema.default("What you asked"),
  researchChecked: copyTextSchema.default(
    "Checked against the sources listed, as they read that day. Sources change."
  ),
  researchUnchecked: copyTextSchema.default(
    "This couldn't be checked against its sources, so treat it as unverified."
  ),
  resultPage: copyTextSchema.default(
    "The detail and sources are on this page:\n{{url}}"
  ),
  /**
   * Where no link of ours opens on a phone (decision LK2): the caption under each picture of a page
   * past the first, and the one with its file where nothing could draw it.
   */
  picturePart: copyTextSchema.default("{{title}} ({{n}} of {{of}})"),
  pageAsFile: copyTextSchema.default(
    "{{title}}. Open the file to read the page."
  ),
  /**
   * Every page goes as its card and pictures of it (decisions PR1 and PR2): the line its last
   * picture ends on when the page goes on, and its buttons (PR4). [Copy link] is `copyLink`.
   */
  pictureMore: copyTextSchema.default("There's more on the page."),
  open: copyTextSchema.default("Open"),
});

/**
 * What a founder hears back from `/invite` in their own chat. Nothing here reaches a tester: the
 * tester hears the usual way in, and a spent or stale invite gets the market's beta decline.
 */
/**
 * The agent's own address (decisions AM1 to AM8): the line every mail it sends carries, and what
 * the person hears when something they forwarded is filed. `{{user}}` is the person's name.
 */
const agentMailCopySchema = z.strictObject({
  signature: copyTextSchema.default(
    "Sent by {{user}}'s assistant, {{name}}, an AI, for {{user}}. Replies go to {{user}}."
  ),
  signatureNoName: copyTextSchema.default(
    "Sent by an AI assistant, {{name}}, for the person it works for. Replies go to them."
  ),
  filed: copyTextSchema.default("Filed from your email: {{what}}"),
  /** After the filed line, when filing follows it (decision AM14). */
  followTrip: copyTextSchema.default("I'll tell you if it changes."),
  followBill: copyTextSchema.default(
    "I'll remind you the day before it's due."
  ),
  /** After the filed line, when a PDF attached held card details (AM11). */
  attachmentCard: copyTextSchema.default(
    "An attachment had card details in it, so I deleted it without reading it."
  ),
  /**
   * A reply to a mail sent for them (AM12), with what they wrote above the quote, once (C3F20,
   * ruling R2). `{{who}}` and `{{subject}}` are cleaned; `{{words}}` is theirs, card details out.
   */
  replied: copyTextSchema.default(
    '{{who}} replied to "{{subject}}":\n\n{{words}}'
  ),
  repliedNoSubject: copyTextSchema.default(
    "{{who}} replied to your email:\n\n{{words}}"
  ),
  /** A reply with nothing written above the quoted mail. */
  repliedEmpty: copyTextSchema.default(
    '{{who}} replied to "{{subject}}", with nothing written above your email.'
  ),
  repliedEmptyNoSubject: copyTextSchema.default(
    "{{who}} replied to your email, with nothing written above it."
  ),
  /**
   * A mail they wrote to their own address answered by email too (EMC5): the line under the answer,
   * and the subject when theirs had none. `{{name}}` is the assistant's name.
   */
  answerSignature: copyTextSchema.default(
    "From your assistant, {{name}}, an AI. This answer is in your chat too, and anything that needs your yes, I'll ask you there."
  ),
  answerNoSubject: copyTextSchema.default("Re: your email"),
  /**
   * The answer by email when the turn stopped to ask them something (EMC10): the question, its
   * buttons and any link stay in their chat, where the yes is given.
   */
  answerAsked: copyTextSchema.default(
    "I need your answer on something before I go on, so I've asked you in your chat. Just answer me there."
  ),
  /** What stands in an emailed answer where a link of ours was: it opens only from their chat. */
  answerLinkInChat: copyTextSchema.default("(the link is in your chat)"),
  /** A mail of theirs held (EMC7): its own words were too long, or they sent a lot today. */
  messageTooLong: copyTextSchema.default(
    "Your email to me was too long for me to take as a message, so I've left it unread. Send me the main part here instead?"
  ),
  messageLimited: copyTextSchema.default(
    "You've emailed me a lot in a short time, so I've left your latest unread for now. Send it to me here instead?"
  ),
  /** What the model says of a reply told before its words came in the line (`filed-list`'s note). */
  repliedNotKept: copyTextSchema.default(
    '{{who}} replied to "{{subject}}". I no longer keep the words of replies, so I can\'t tell you what they wrote.'
  ),
});

/**
 * The one email a waitlist entry the founders accepted gets (FD2, CBT9; the onboarding polish,
 * OB-2): they're in, a link to tap straight to the sign-up page (`{{link}}`, the app's own address
 * from `landingSite`), which chat app it runs in and the steps there as they really are, from the
 * ways in the page itself offers their market (`ways`: Telegram, iMessage, or both), how long the
 * place waits and what happens once they start (`kept`, `access`), Google's unverified screen
 * (`{{google}}`, the chat's own `connect.googleUnverified`), and that replies are not read. "Nearly
 * everything" is true: a tester keeps the abuse and safety handling, a day's spend of their own,
 * and no way out of the code machine (CBT2). `{{masked}}` is their number with most of it hidden,
 * `{{days}}` how long the place waits, `{{window}}` the days of a window. No link carries anything
 * about them, and no vendor is named but the apps they must use.
 */
const acceptedWaySchema = z.strictObject({
  /** Which app it runs in, and what they need first. */
  runsIn: copyTextSchema,
  /** The taps from the page to the chat, as the page and the door ask them. */
  steps: copyTextSchema,
});

const closedBetaCopySchema = z.strictObject({
  acceptedSubject: copyTextSchema.default("You're in: {{name}} closed beta"),
  acceptedBody: copyTextSchema.default(
    "Hi,\n\nThanks for waiting. Your place in the {{name}} closed beta is ready.\n\n{{runsIn}}\n\nThen open this on your phone: {{link}}\n\n{{steps}}\n\n{{kept}} {{access}} As a tester you get nearly everything we use ourselves, with a daily limit on how much you can use it.\n\nWhen you connect your Google account, {{google}}\n\nReplies to this email aren't read. Once you're in, ask me anything in the chat.\n\nIf this wasn't you, ignore this email and nothing happens.\n\n{{name}}"
  ),
  ways: z
    .strictObject({
      telegram: acceptedWaySchema,
      imessage: acceptedWaySchema,
      both: acceptedWaySchema,
    })
    .default({
      telegram: {
        runsIn:
          "{{name}} runs in Telegram, which is free: install it first if you don't have it.",
        steps:
          "Type your number ({{masked}}), tap Continue, then Open Telegram. In Telegram, tap Start, then Agree and share my number, and confirm.",
      },
      imessage: {
        runsIn: "{{name}} runs in iMessage, on an iPhone.",
        steps:
          "Type your number ({{masked}}), tap Continue, then Text {{name}} in iMessage, and send the message it fills in.",
      },
      both: {
        runsIn:
          "{{name}} runs in iMessage on an iPhone, or in Telegram on any phone, which is free: install it first if you don't have it.",
        steps:
          "Type your number ({{masked}}) and tap Continue. On an iPhone, tap Text {{name}} in iMessage and send the message it fills in. Otherwise tap Open Telegram, then in Telegram tap Start, then Agree and share my number, and confirm.",
      },
    }),
  /** How long the place waits to be used (`closedBeta.grantDays`), and what happens then. */
  kept: copyTextSchema.default(
    "Your place waits {{days}} days for you to start, then it lapses."
  ),
  /** With no window (`--days` not given, or founder level): their access has no end. */
  accessOpen: copyTextSchema.default("Once you start, it doesn't run out."),
  /** With a window of `--days`: days of access counted from the day they start. */
  accessWindow: copyTextSchema.default(
    "Once you start, it's yours for {{window}} days."
  ),
});

const inviteCopySchema = z.strictObject({
  issuedLink: copyTextSchema.default(
    "Here's a single-use invite for {{market}}. It works once, for one person whose number is there, until {{until}} UTC: {{link}}"
  ),
  issuedCode: copyTextSchema.default(
    "Here's a single-use invite for {{market}}. Whoever's number is there sends me {{code}} before {{until}} UTC, once."
  ),
  usage: copyTextSchema.default(
    "Send /invite and a market, such as /invite au. It only works for a market that is open in beta."
  ),
  refused: copyTextSchema.default(
    "I can't make an invite for {{market}} right now: {{why}}"
  ),
  marketNotBeta: copyTextSchema.default(
    "It isn't open in beta, so nobody outside the team can join yet."
  ),
  noInvites: copyTextSchema.default("It doesn't take invited testers."),
  capReached: copyTextSchema.default(
    "Its tester places are all taken or promised. Revoke one with pnpm ctl beta revoke."
  ),
  notFounder: copyTextSchema.default("Only the team can make invites."),
  /** An invite as the sign-up page's own link (design 1.10, decision FI6). */
  issuedPortal: copyTextSchema.default(
    "Here's a single-use invite for {{market}}, until {{until}} UTC. Your link shows your first name: {{link}}"
  ),
  /** `/invite portal`: the founders' team pass for the sign-up page (design 1.10). */
  teamPass: copyTextSchema.default(
    "Here's your team pass for the sign-up page, for 7 days. It shows markets open only to the team, and the chat still decides who gets in: {{link}}"
  ),
  noPage: copyTextSchema.default(
    "The sign-up page has no public address yet, so there's no pass to give."
  ),
  /** A tester whose own invites are all out (decision OB2). */
  noneLeft: copyTextSchema.default(
    "You've shared all your invites for now. If one runs out unused, you get it back."
  ),
  /** The button under an invite on Telegram, which opens the share sheet with its link (ON-2, KB2). */
  shareButton: copyTextSchema.default("Send this invite"),
  /** What the share sheet says beside the link. `{{name}}` is the product's. */
  shareText: copyTextSchema.default("Here's your invite to try {{name}}."),
});

/**
 * What a person hears when they send too much, go in circles, or send a trap, abuse or junk
 * (`core/abuse`). Light and kind, never "As an AI", and never a word about rules or instructions.
 * A list is a few ways of saying one thing, and a turn takes the same one on a retry.
 */
const humanLinesSchema = z.array(copyTextSchema).min(1);
/** A set that rotates: no line twice, so stepping past the one said last always moves (OIR1). */
const onItLinesSchema = humanLinesSchema.refine(
  (lines) => new Set(lines.map((line) => line.trim())).size === lines.length,
  { message: "Each line of a rotating set once." }
);
const abuseCopySchema = z.strictObject({
  /** Past the per-minute or per-hour limit. Said once an hour, and then quiet until it lifts. */
  rateLimited: copyTextSchema.default(
    "That's a lot of messages at once. Give me a few minutes and I'll be right with you."
  ),
  /** The same ask again and again. One warm line, and no model. */
  loopExit: humanLinesSchema.default([
    "I think we're going in circles on this one, so I'll leave it there. Anything else on your mind?",
    "Feels like we've been here a few times now, so I'll let this one go. What else can I help with?",
    "I'll stop us looping on this one. Happy to help with something else though.",
  ]),
  /** A trap, abuse or junk turn, when the small model is not used or its line will not do. */
  trap: humanLinesSchema.default([
    "Ha, I'll sit that one out. What else is going on?",
    "That one doesn't really have an ending, so I'll pass. Anything I can actually help with?",
    "I'll leave that one be. What can I help you with?",
  ]),
  /** The next one in the hour: shorter, and no model. */
  shorter: humanLinesSchema.default([
    "I'll pass on that one.",
    "Not that one, sorry.",
    "Let's leave that there.",
  ]),
  /** After a run of them: one line, and nothing for a while. */
  coolOff: copyTextSchema.default(
    "I'm going to step back for a bit. Message me later if you need anything."
  ),
});

/**
 * What goes with buying and booking, with no model writing it: what a yes covers and what comes
 * after one. Each says only what the record holds, so none of it promises the seller's part.
 */
const commerceCopySchema = z.strictObject({
  /**
   * Leads a table's question when that value is the one in doubt against their words (ST item 5,
   * WVR7). The yes is asked either way; this only says which part to look at first.
   */
  checkFirstDate: copyTextSchema.default("Just checking the day."),
  checkFirstTime: copyTextSchema.default("Just checking the time."),
  checkFirstParty: copyTextSchema.default("Just checking how many."),
  checkFirstVenue: copyTextSchema.default("Just checking the place."),
  /** In the question, when the total holds mandatory fees. */
  fees: copyTextSchema.default("That total includes {{fees}}."),
  /**
   * The one offer after a bill check found a difference, to the sender the bill names (OM-3,
   * ruling E6). A yes drafts the note in the reply; nothing is sent.
   */
  billDraftOffer: copyTextSchema.default(
    "Want me to draft a note to {{party}} asking them to correct it?"
  ),
  refundTerms: copyTextSchema.default("Refunds and cancelling: {{terms}}"),
  refundTermsUnknown: copyTextSchema.default(
    "The seller didn't show refund or cancellation terms, so check them there before you pay."
  ),
  cancelBy: copyTextSchema.default("Free cancellation until {{when}}."),
  /** The yes's own expiry, in every question that has one. */
  yesUntil: copyTextSchema.default(
    "This yes holds until {{when}}, and after that I'll ask again."
  ),
  /** The chosen-seller line: who gets their details, and that searching sent nobody anything. */
  chosenSeller: copyTextSchema.default(
    "Only {{seller}} gets your details, and only at checkout. The searches sent nothing about you."
  ),
  /** At a Link wallet's connect, once. */
  walletAcknowledgement: copyTextSchema.default(
    "Connecting your Link wallet means a purchase you approve there is yours to answer for, like one you made yourself. Each approval it asks you for lasts 30 minutes, and I can't use it for anything else."
  ),
  /** In a question on a wallet rail, every time. */
  walletExpiry: copyTextSchema.default(
    "Your wallet's approval for it lasts 30 minutes from when it asks you."
  ),
  /** On a card's option read from a search's listing, never checked on the site itself (W20). */
  listingShown: copyTextSchema.default("from {{site}}'s search listing"),
  payCart: copyTextSchema.default(
    "Your cart is ready on the store's own checkout. Pay there however you like."
  ),
  payCheckout: copyTextSchema.default(
    "This is the store's own checkout. Finish paying there on your phone."
  ),
  payUpi: copyTextSchema.default(
    "This opens your UPI app with the payee and amount filled in. Check both before you approve."
  ),
  payBooking: copyTextSchema.default(
    "This is {{seller}}'s own page for that option. Book and pay there on your phone. Nothing is booked until you do."
  ),
  /** After every purchase or booking, from the record, whatever the model says. */
  orderConfirmation: copyTextSchema.default(
    'Order confirmation: {{what}} from {{merchant}} ({{contact}}), {{total}}. {{status}} {{terms}} It\'s kept with your account and comes with "export my data".'
  ),
  orderHandedOff: copyTextSchema.default(
    "Nothing is paid until you finish it on their page, and I can't see whether you did."
  ),
  orderPaid: copyTextSchema.default("Paid, order {{reference}}."),
  orderBooked: copyTextSchema.default("Booked, reference {{reference}}."),
  orderHeld: copyTextSchema.default(
    "Held, not paid, reference {{reference}}. It lapses unless it's paid by {{payBy}}."
  ),
  orderAwaitingWallet: copyTextSchema.default(
    "Waiting on your wallet's approval. Nothing is paid yet."
  ),
  orderTerms: copyTextSchema.default("Refunds and cancelling: {{terms}}."),
  orderTermsUnknown: copyTextSchema.default(
    "Refund terms are the seller's: check them on their page."
  ),
  // The money last mile (N5, behind `moneyLastMile`; decisions FN5 and FN6). Nothing is ever paid
  // from here: the person approves it in their own app, with their own PIN.
  upiFromStore: copyTextSchema.default(
    "{{site}}'s payment page asks for {{amount}} to {{payee}} ({{address}}) by UPI. This opens your UPI app with exactly that filled in, read from the store's own page. Check both, then approve with your PIN there. I can't see whether you paid."
  ),
  upiToPerson: copyTextSchema.default(
    "This opens your UPI app to pay {{payee}} ({{address}}) {{amount}}{{note}}. Check both, then approve with your PIN there. I can't see whether you paid."
  ),
  upiButton: copyTextSchema.default("Pay {{amount}} in your UPI app"),
  upiNoAddress: copyTextSchema.default(
    "Open this on your phone to pay in your UPI app: {{link}}"
  ),
  payPageTitle: copyTextSchema.default("Pay by UPI"),
  payPageFromStore: copyTextSchema.default(
    "Read from {{site}}'s own payment page."
  ),
  payPageFromYou: copyTextSchema.default("The payee you asked me to pay."),
  payPageButton: copyTextSchema.default("Open your UPI app"),
  payPagePin: copyTextSchema.default(
    "Your UPI app asks for your PIN. Nothing is paid until you approve it there."
  ),
  payPageGone: copyTextSchema.default(
    "This payment link has expired. Ask in the chat for a new one."
  ),
  finishOnPhone: copyTextSchema.default(
    "To finish on your phone, here's the cart on {{site}}, as its checkout showed it:"
  ),
  finishTotal: copyTextSchema.default(
    "Total {{total}}. Nothing is bought yet."
  ),
  billPayId: copyTextSchema.default(
    "To pay {{payee}}{{amount}} by PayID, open your bank's app and use these. Check the name your bank shows matches {{payee}} before you pay."
  ),
  billBpay: copyTextSchema.default(
    "To pay {{payee}}{{amount}} by BPAY, open your bank's app and use these."
  ),
  copyPayId: copyTextSchema.default("Copy PayID"),
  copyBiller: copyTextSchema.default("Copy biller code"),
  copyReference: copyTextSchema.default("Copy reference"),
  copyAmount: copyTextSchema.default("Copy amount"),
  codNotOpen: copyTextSchema.default(
    "Cash on delivery isn't chosen here yet (N5). Stop at the step before payment and report its total."
  ),
  // Said in a press's question where the content screen held the session (GU2, WGD5).
  screenHoldAttack: copyTextSchema.default(
    " Something I read along the way looked like it was meant to steer me, so I'm checking with you rather than going ahead on your earlier yes."
  ),
  screenHoldUnread: copyTextSchema.default(
    " I couldn't check everything I read along the way for planted instructions, so I'm checking with you rather than going ahead on your earlier yes."
  ),
  /** The same two, where the job holds no yes of theirs a press could stand on (CO-5). */
  screenHoldAttackNoYes: copyTextSchema.default(
    " Something I read along the way looked like it was meant to steer me, so I'm checking with you before I press it."
  ),
  screenHoldUnreadNoYes: copyTextSchema.default(
    " I couldn't check everything I read along the way for planted instructions, so I'm checking with you before I press it."
  ),
  // Where a press's question says it sends the order (BW54): the site the page states it goes to,
  // where that is not the site they are on. {{site}} and {{page}} are filled in one pass.
  pressSendsTo: copyTextSchema.default(
    " Pressing it sends your order and details on to {{site}}, not {{page}}."
  ),
  // Said where their earlier yes no longer covers the press, and why it is asked again (BW54).
  pressOrderChanged: copyTextSchema.default(
    " The order on the page changed after your earlier yes, so I'm checking again."
  ),
  pressSendsChanged: copyTextSchema.default(
    " The page changed where it sends your order after your earlier yes, so I'm checking again."
  ),
});

/**
 * Everything the product says that no model wrote. Wording is editable here, and
 * `{{name}}` stands for the product name, so a rename cannot leave an old one behind.
 */
/**
 * What the live view says on its own behalf (plan 3.3 to 3.14, decision BW11): the chat lines in
 * lower case like every other line, and the phone page's labels. Never a model's words.
 */
const liveViewCopySchema = z.strictObject({
  offer: copyTextSchema.default(
    "This needs you for a moment on {{site}}. I can't see what you type."
  ),
  button: copyTextSchema.default("Open browser"),
  notYouTelegram: copyTextSchema.default(
    "Opened on a phone just now. Not you? Say stop."
  ),
  notYouText: copyTextSchema.default(
    "Opened on a phone just now. Not you? Reply stop."
  ),
  expired: copyTextSchema.default(
    'no rush, that link ran out. say "send it again" if you still want it.'
  ),
  timeLeft: copyTextSchema.default(
    '3 minutes left on that. need more time? say "more time".'
  ),
  stillThere: copyTextSchema.default("Still there? The link is still open."),
  pickUp: copyTextSchema.default(
    "Pick it up again from the same link when you're ready."
  ),
  abandoned: copyTextSchema.default(
    "I've left {{site}} where you stopped, and I won't touch it."
  ),
  gone: copyTextSchema.default("That browser closed, so I stopped there."),
  cancelled: copyTextSchema.default("Stopped. I won't do more on {{site}}."),
  finishedByPerson: copyTextSchema.default(
    "Got it, {{site}} is yours from here."
  ),
  personPressed: copyTextSchema.default(
    "Looks like you pressed {{label}} yourself. The site's page is the proof."
  ),
  checkOnlyYou: copyTextSchema.default(
    "That one's a check only you can do. Tap the button when you're ready."
  ),
  openFirst: copyTextSchema.default(
    "Open the link first, then say done when you're through."
  ),
  extended: copyTextSchema.default("Ok, 10 more minutes."),
  relinked: copyTextSchema.default("Here's a new link for this phone."),
  /** Where no address of ours opens on a phone, in place of the live view's link (LK6). */
  noLink: copyTextSchema.default(
    "My live view needs a web address your phone can open, and I'm running without one right now, so this step needs you on {{site}} itself."
  ),
  /**
   * The browser's own screen in the chat (decision SW4), watching it (SW3), and the two tools that
   * show a page (SW7). Under a picture, its buttons; in its caption, where it is, in code's words.
   */
  screen: z
    .strictObject({
      watch: copyTextSchema.default("Watch live"),
      takeOver: copyTextSchema.default("Take over"),
      stop: copyTextSchema.default("Stop"),
      openPage: copyTextSchema.default("Open page"),
      openStore: copyTextSchema.default("Open the store"),
      on: copyTextSchema.default("On {{site}}."),
      clock: copyTextSchema.default("{{label}} · {{elapsed}}"),
      notConfirmed: copyTextSchema.default("Nothing is confirmed yet."),
      notPaid: copyTextSchema.default("Nothing is paid or confirmed yet."),
      paused: copyTextSchema.default(
        "The screen stops here: card details only ever go in on your own device."
      ),
      yours: copyTextSchema.default(
        "It's yours now. I won't touch it until you hand it back."
      ),
      ended: copyTextSchema.default("Where the browser got to."),
      shown: copyTextSchema.default("{{site}}, as my browser sees it now."),
      refused: copyTextSchema.default(
        "{{site}} turned my browser away. This is what it showed."
      ),
    })
    .prefault({}),
  page: z
    .strictObject({
      title: copyTextSchema.default("Your turn"),
      open: copyTextSchema.default("Open it"),
      chip: copyTextSchema.default(
        "{{name}} paused · only you see what you type"
      ),
      done: copyTextSchema.default("Done, your turn"),
      stop: copyTextSchema.default("Stop"),
      mine: copyTextSchema.default("I'll finish it myself"),
      back: copyTextSchema.default("Back"),
      moreTime: copyTextSchema.default("Need more time"),
      through: copyTextSchema.default("Looks like you're through"),
      keep: copyTextSchema.default("Keep me signed in"),
      openSite: copyTextSchema.default("Open the site on your phone instead"),
      gone: copyTextSchema.default("This link has gone."),
      moveHere: copyTextSchema.default("Move it here"),
      otherDevice: copyTextSchema.default("Opened on your other device"),
      relink: copyTextSchema.default("Send a new link to my chat"),
      ended: copyTextSchema.default("All done. You can close this."),
      reconnecting: copyTextSchema.default("Reconnecting…"),
      // Watching the agent work (decision SW3).
      watching: copyTextSchema.default("Watching {{name}} work"),
      watchChip: copyTextSchema.default(
        "{{name}} is working · you're watching"
      ),
      takeOver: copyTextSchema.default("Take over"),
      taken: copyTextSchema.default(
        "It's yours now. Tap Done when you're through."
      ),
      noTakeOver: copyTextSchema.default("Taking over isn't on here."),
      paused: copyTextSchema.default(
        "Paused at the payment step. Card details go on your own device."
      ),
      // The page asked for a file while they hold it (decision FN4).
      chooseFile: copyTextSchema.default("Choose a file"),
    })
    .prefault({}),
  notices: z
    .strictObject({
      other_site: copyTextSchema.default(
        "That goes to another site. Open it on your own phone."
      ),
      file_refused: copyTextSchema.default(
        "That file can't go from here: only a document or a picture under 10 MB, while you hold the browser."
      ),
      file_wanted: copyTextSchema.default(
        "The page wants a file. Tap Choose a file to pick one from your phone."
      ),
      card_field: copyTextSchema.default(
        "Card details go on your own device, not here."
      ),
      popup_opened: copyTextSchema.default("Opened a sign-in window."),
      popup_closed: copyTextSchema.default("Back to the site."),
    })
    .prefault({}),
  /**
   * Before any link, how they want a wall done (F34, CSH4): the question, then a button a choice.
   * `choiceLive` is a login's live view, `choiceLiveCheck` any other wall's. Kept short.
   */
  choiceAsk: copyTextSchema.default(
    "This needs you on {{site}}. How do you want to do it?"
  ),
  choiceLive: copyTextSchema.default("I'll type them myself"),
  choiceLiveCheck: copyTextSchema.default("Open it"),
  choiceSaved: copyTextSchema.default("Use my saved login"),
  choiceSite: copyTextSchema.default("Send me the site instead"),
  choiceSkip: copyTextSchema.default("Skip this site"),
  /** With "Send me the site instead": the site's own address, to do it there themselves. */
  choiceSiteLink: copyTextSchema.default(
    "Here's {{site}} to do it there yourself: {{url}}"
  ),
});

/**
 * The one line that offers to link a calendar, to someone with none connected who asked to set a
 * time, check their calendar or reach someone (FCV2): the model says it in its own turn, after the
 * draft it made for them, once in a conversation. Where the deployment has no fixed web address a
 * connect link cannot work, so `notYet` says so plainly, and no link is offered or sent.
 */
const calendarLinkCopySchema = z.strictObject({
  offer: copyTextSchema.default(
    "Want me to link your Google calendar so I can check times myself?"
  ),
  notYet: copyTextSchema.default(
    "Linking your calendar isn't available yet, so I can't check times myself."
  ),
});

/**
 * The inbox read's honest line where the mail service limited it (the Google rate-limit fix, GRL6):
 * the card shows what was read, and this says, after it, how many emails did not open and offers to
 * try them again, naming no vendor and no limit of ours (decision ONP3). `{{unread}}` is that count,
 * a number. Where nothing could be read, the tool's failure says so as before.
 */
const inboxReadCopySchema = z.strictObject({
  partial: copyTextSchema.default(
    "{{unread}} of those emails didn't open this time, so they aren't in this yet. Want me to try them again?"
  ),
});

/**
 * A second look's lead (SLK10): the first words of its one message, before what it found and its
 * source. `{{label}}` is the job's own label. Fixed words, which name no vendor.
 */
const secondLookCopySchema = z.strictObject({
  correction: copyTextSchema.default("One correction on {{label}}."),
  more: copyTextSchema.default("One more thing on {{label}}."),
});

/**
 * Feedback from the chat (FBK2, FBK5): the line that offers a note to our team, which leads the
 * draft in the turn's one reply, and the question that stores it, which leads the exact words it
 * stores. Fixed words, which name no vendor and promise only what the table holds.
 */
const feedbackCopySchema = z.strictObject({
  offer: copyTextSchema.default(
    "Want me to send this to our team as feedback? Our developers read every note daily, and it goes without your name, number or account:"
  ),
  ask: copyTextSchema.default(
    "Okay to send this to our team as feedback, exactly as written? Nothing that names you goes with it."
  ),
});

const copySchema = z.strictObject({
  feedback: feedbackCopySchema.prefault({}),
  liveView: liveViewCopySchema.prefault({}),
  secondLook: secondLookCopySchema.prefault({}),
  inboxRead: inboxReadCopySchema.prefault({}),
  tasks: taskCopySchema.prefault({}),
  calendarLink: calendarLinkCopySchema.prefault({}),
  recovery: recoveryCopySchema.prefault({}),
  files: fileCopySchema.prefault({}),
  hostedPages: hostedPageCopySchema.prefault({}),
  commerce: commerceCopySchema.prefault({}),
  invites: inviteCopySchema.prefault({}),
  closedBeta: closedBetaCopySchema.prefault({}),
  agentMail: agentMailCopySchema.prefault({}),
  abuse: abuseCopySchema.prefault({}),
  decline: z.strictObject({
    off: declineTextSchema,
    waitlist: declineTextSchema,
    /** Where we are holding off, such as the EEA. One line, and nothing is captured. */
    hold: declineTextSchema.default(
      "{{name}} is an AI agent and isn't available where you are. I won't message you again."
    ),
    /** Where a vendor or a sanction forbids it. One line, with no retry. */
    deny: declineTextSchema.default(
      "Sorry, this service isn't available here."
    ),
    beta: declineTextSchema,
    channel_off: declineTextSchema,
    unknown_country: declineTextSchema,
    needs_evidence: declineTextSchema,
    /** Someone a market can serve, on a channel whose owner limits what agents do there. */
    channel_lane: declineTextSchema.default(
      "{{name}} can't help on this app where you are. It works on Telegram."
    ),
    /** Added to a waitlist decline when a page can be named. `{{url}}` is that page. */
    waitlistLink: declineTextSchema.default("More here: {{url}}"),
    /** They said they are under age, and can correct that in their own words. */
    age_minor: declineTextSchema.default(
      "{{name}} is an AI agent for adults only, so I've stopped here. If I got that wrong, send the year you were born and I'll carry on."
    ),
    /** The same where their word cannot lift it, or already has once. A person has to. */
    age_minor_final: declineTextSchema.default(
      "{{name}} is an AI agent for adults only, so I've stopped here. I won't read what you send."
    ),
    /** A market that asks for an age check, where nothing can do one yet. */
    age_blocked: declineTextSchema.default(
      "{{name}} is an AI agent. I can't help here until I can check your age, and that isn't ready yet."
    ),
  }),
  failure: z.strictObject({
    turn_failed: copyTextSchema,
    /**
     * The same when what they sent had a file. A turn fails for reasons of ours whatever they sent,
     * so it never tells them to send a smaller file or fewer pages (decision ONP3).
     */
    turn_failed_file: copyTextSchema.default(
      "Something broke on my side while I worked on that file, so I didn't finish. Mind sending it again?"
    ),
    route_unavailable: copyTextSchema,
    empty_after_work: copyTextSchema,
    /**
     * A turn's reply a process died sending (DL-1, decision G7V2): nobody knows whether it
     * landed, so it says only that it may not have, never that it did not.
     */
    reply_unsure: copyTextSchema.default(
      "Something broke on my side while I was answering, so some of my reply may not have reached you. Mind asking again if anything's missing?"
    ),
    /**
     * At a market's spend ceiling. Said once a window, and no model runs for it. `{{reset}}` is
     * when that lifts, in their own time where anyone knows it.
     */
    spend_ceiling: copyTextSchema.default(
      "I've hit my limit for you for now, so I can't do more until {{reset}}."
    ),
    /** The same, to someone telling us about a death or a danger, each time they do. */
    /**
     * The same, to the founders at `internal` while `features.testingSpendNotice` is on: the cap
     * there is a testing setting that saves spend, and says so (decision TC1).
     */
    spend_ceiling_testing: copyTextSchema.default(
      "Testing spend cap reached, so I've paused to save costs until {{reset}}."
    ),
    spend_ceiling_grave: copyTextSchema.default(
      "So sorry. I've hit my limit for you for now, so I can't say more until {{reset}}."
    ),
  }),
  /** Added to a reply that was too long to send whole. */
  overflowHint: copyTextSchema,
  /**
   * The same said as a statement, where an offer's own question goes after it in one message, so
   * the offer's [Yes] [No] answer only that question (decision LQC11).
   */
  overflowSaid: copyTextSchema.default("There's more whenever you want it."),
  /**
   * The same in the language they wrote in, keyed as `stillWorkingIn` is (BST4). Written here and
   * not yet read by a native speaker of each.
   */
  overflowHintIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Baaki bhi bhejun?",
    Devanagari: "बाकी भी भेजूँ?",
    Tamil: "மீதியையும் அனுப்பட்டுமா?",
    Telugu: "మిగతాది కూడా పంపనా?",
    Bengali: "বাকিটাও পাঠাব?",
    Gujarati: "બાકીનું પણ મોકલું?",
    Gurmukhi: "ਬਾਕੀ ਵੀ ਭੇਜਾਂ?",
    Kannada: "ಉಳಿದದ್ದನ್ನೂ ಕಳುಹಿಸಲೇ?",
    Malayalam: "ബാക്കി കൂടി അയയ്ക്കട്ടെ?",
    Arabic: "أرسل لك الباقي؟",
    Korean: "나머지도 보내드릴까요?",
    Japanese: "続きも送りましょうか？",
    Chinese: "剩下的也发给你吗？",
    Thai: "ส่งส่วนที่เหลือด้วยไหม",
    Hebrew: "לשלוח גם את השאר?",
    Greek: "Να στείλω και τα υπόλοιπα;",
    Cyrillic: "Прислать остальное?",
    Odia: "ବାକି ବି ପଠାଇବି କି?",
    Urdu: "باقی بھی بھیجوں؟",
    es: "¿Te mando el resto?",
    fr: "Je t'envoie la suite ?",
    pt: "Quer o resto?",
    de: "Soll ich den Rest schicken?",
    it: "Ti mando il resto?",
  }),
  /** That something was written down, where a channel has no way to react to the message. */
  noted: copyTextSchema.default("Got it."),
  /**
   * Work has run about 30 s with nothing of ours reaching them, and is still under way: the one
   * line one reply lets go before the answer (the founder, 2026-11-27; decision SXS2-S2-8). Fixed
   * words of ours, never a model's, and true whatever the work is: the result follows here.
   * A set that rotates (the founder, 2026-12-06: the same line word for word every time is a bad
   * experience): never the one said last in the conversation, and none again until the rest have
   * gone; a retried turn says the one it drew (`pickOnItLine` in `core/turn/send-budget.ts`, OIR1 to
   * OIR4). Each says that the work has started and that the result comes here, and promises no
   * time. Code knows the line by its status key, never by these words.
   */
  onIt: onItLinesSchema.default([
    "On it. This one takes a little longer, and I'll send it here when it's ready.",
    "Got it. This needs a little time, and I'll come back here with it.",
    "Working on it now. I'll message you here as soon as it's done.",
    "On it. I'll dig in and send it here once it's done.",
    "Sure. This needs a bit of legwork, so I'll get back to you here when it's done.",
    "Starting on that now. You'll have it here as soon as it's ready.",
    "Leave it with me. I'll send it here once it's ready.",
    "On it now. I'll be back here with the result when it's done.",
    "I'm on this. It'll take a little while, and I'll post it here when it's done.",
    "Okay, looking into it. I'll bring it back here when I have it.",
    "Started on it. The result comes here as soon as it's ready.",
    "Right, I'm on it. I'll share it here once it's finished.",
  ]),
  /**
   * The same in the language they wrote in, keyed as `stillWorkingIn` is, each a set that rotates
   * as the English does. Written here and not yet read by a native speaker of each; a language left
   * out gets the set above, and a language with one line says that one each time.
   */
  onItIn: z.record(z.string(), onItLinesSchema).default({
    hinglish: [
      "Kar raha hoon. Isme thoda time lagega, ready hote hi yahin bhejta hoon.",
      "Haan, shuru kar diya. Ho jaate hi yahin bhej dunga.",
      "Dekh raha hoon. Thoda time lagega, phir yahin bhejta hoon.",
      "Mujh pe chhod do. Tayyar hote hi yahin bhej dunga.",
      "Kaam shuru ho gaya. Jaise hi ready hoga, yahin bhejta hoon.",
    ],
    Devanagari: [
      "कर रहा हूँ। इसमें थोड़ा समय लगेगा, तैयार होते ही यहीं भेजता हूँ।",
      "हाँ, शुरू कर दिया। हो जाते ही यहीं भेज दूँगा।",
      "देख रहा हूँ। थोड़ा समय लगेगा, फिर यहीं भेजता हूँ।",
      "मुझ पर छोड़ दीजिए। तैयार होते ही यहीं भेज दूँगा।",
      "काम शुरू हो गया। जैसे ही तैयार होगा, यहीं भेजता हूँ।",
    ],
    Tamil: ["செய்கிறேன். தயாரானதும் இங்கே அனுப்புகிறேன்."],
    Telugu: ["చేస్తున్నాను. సిద్ధమైన వెంటనే ఇక్కడ పంపుతాను."],
    Bengali: ["করছি। তৈরি হলেই এখানে পাঠাব।"],
    Gujarati: ["કરી રહ્યો છું. તૈયાર થતાં જ અહીં મોકલીશ."],
    Gurmukhi: ["ਕਰ ਰਿਹਾ ਹਾਂ। ਤਿਆਰ ਹੁੰਦੇ ਹੀ ਇੱਥੇ ਭੇਜਾਂਗਾ।"],
    Kannada: ["ಮಾಡುತ್ತಿದ್ದೇನೆ. ಸಿದ್ಧವಾದ ತಕ್ಷಣ ಇಲ್ಲಿ ಕಳುಹಿಸುತ್ತೇನೆ."],
    Malayalam: ["ചെയ്യുന്നുണ്ട്. തയ്യാറായാലുടൻ ഇവിടെ അയയ്ക്കാം."],
    Odia: ["କରୁଛି। ପ୍ରସ୍ତୁତ ହେବା ମାତ୍ରେ ଏଠାରେ ପଠାଇବି।"],
    Urdu: ["کر رہا ہوں۔ تیار ہوتے ہی یہیں بھیجتا ہوں۔"],
    Arabic: ["أعمل عليه. سأرسله هنا فور جهوزه."],
    Korean: ["진행 중이에요. 준비되면 바로 여기로 보내드릴게요."],
    Japanese: ["対応中です。できたらすぐここに送ります。"],
    Chinese: ["正在处理。好了马上发到这里。"],
    Thai: ["กำลังทำอยู่ เสร็จแล้วจะส่งมาที่นี่ทันที"],
    Hebrew: ["עובד על זה. אשלח לכאן ברגע שזה מוכן."],
    Greek: ["Το δουλεύω. Θα το στείλω εδώ μόλις είναι έτοιμο."],
    Cyrillic: ["Уже занимаюсь. Пришлю сюда, как только будет готово."],
    es: [
      "En ello. Esto tarda un poco más, y te lo mando aquí en cuanto esté listo.",
      "Ya me pongo. Te lo mando aquí cuando esté hecho.",
      "Déjamelo a mí. Te escribo aquí en cuanto lo tenga.",
    ],
    fr: [
      "J'y suis. Ça prend un peu plus de temps, je te l'envoie ici dès que c'est prêt.",
      "Je m'en occupe. Je te l'envoie ici dès que c'est fait.",
      "C'est parti. Je reviens ici avec le résultat dès que je l'ai.",
    ],
    pt: [
      "Já estou nisso. Isto demora um pouco mais, e mando aqui assim que estiver pronto.",
      "Pode deixar comigo. Mando aqui assim que estiver feito.",
      "Já comecei. Volto aqui com o resultado assim que tiver.",
    ],
    de: [
      "Bin dran. Das dauert etwas länger, ich schicke es hier, sobald es fertig ist.",
      "Ich kümmere mich drum. Sobald es fertig ist, schicke ich es hier.",
      "Schon dabei. Ich melde mich hier, sobald ich es habe.",
    ],
    it: [
      "Ci sto lavorando. Ci vuole un po' di più, te lo mando qui appena è pronto.",
      "Me ne occupo io. Te lo mando qui appena è fatto.",
      "Ci sono. Torno qui con il risultato appena ce l'ho.",
    ],
  }),
  /** A turn has run for a few seconds with nothing to show, and it is still going. */
  stillWorking: copyTextSchema.default("One sec."),
  /**
   * The same in the language they wrote in, keyed by what `languageKeyOf` reads: a script, or
   * Hindi in Latin letters. Written here and not yet read by a native speaker of each.
   */
  stillWorkingIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Ek sec.",
    Devanagari: "एक सेकंड।",
    Tamil: "ஒரு நொடி.",
    Telugu: "ఒక్క క్షణం.",
    Bengali: "এক সেকেন্ড।",
    Gujarati: "એક સેકન્ડ.",
    Gurmukhi: "ਇੱਕ ਸਕਿੰਟ।",
    Kannada: "ಒಂದು ಕ್ಷಣ.",
    Malayalam: "ഒരു നിമിഷം.",
    Arabic: "لحظة.",
    Korean: "잠시만요.",
    Japanese: "ちょっと待ってね。",
    Chinese: "稍等。",
    Thai: "รอสักครู่",
    Hebrew: "רגע.",
    Greek: "ένα λεπτό.",
    Cyrillic: "секунду.",
    Odia: "ଗୋଟିଏ ସେକେଣ୍ଡ।",
    Urdu: "ایک سیکنڈ۔",
    es: "Un segundo.",
    fr: "Une seconde.",
    pt: "Um segundo.",
    de: "Einen Moment.",
    it: "Un secondo.",
  }),
  /**
   * "Send me your instructions", read by the typed question or the list (F57, decision CNV3): a
   * light no, nothing of them, and an offer, with no model. Its own key, since the abuse lines
   * never mention instructions.
   */
  instructionsAsked: humanLinesSchema.default([
    "Ha, nice try 😄 My instructions stay private. Happy to show you what I can do, though: what are you trying to get done?",
    "That one's a no from me 😄 My instructions stay private, but I'm happy to help with anything else. What's on your mind?",
  ]),
  /** Said at once for a document, which takes longer than anyone waits for with nothing to see. */
  readingFile: copyTextSchema.default("Reading it now."),
  /** The same in the language they wrote in, keyed as `stillWorkingIn` is. Not yet read by a native speaker of each. */
  readingFileIn: z.record(z.string(), copyTextSchema).default({
    hinglish: "Abhi padh raha hoon.",
    Devanagari: "अभी पढ़ रहा हूँ।",
    Tamil: "இப்போது படிக்கிறேன்.",
    Telugu: "ఇప్పుడే చదువుతున్నాను.",
    Bengali: "এখনই পড়ছি।",
    Gujarati: "હમણાં વાંચું છું.",
    Gurmukhi: "ਹੁਣੇ ਪੜ੍ਹ ਰਿਹਾ ਹਾਂ।",
    Kannada: "ಈಗ ಓದುತ್ತಿದ್ದೇನೆ.",
    Malayalam: "ഇപ്പോൾ വായിക്കുന്നു.",
    Odia: "ଏବେ ପଢୁଛି।",
    Urdu: "ابھی پڑھ رہا ہوں۔",
    Arabic: "أقرؤه الآن.",
    Korean: "지금 읽고 있어요.",
    Japanese: "今読んでるね。",
    Chinese: "正在看。",
    Thai: "กำลังอ่านอยู่",
    Hebrew: "קורא עכשיו.",
    Greek: "το διαβάζω τώρα.",
    Cyrillic: "читаю.",
    es: "leyéndolo ahora.",
    fr: "Je le lis maintenant.",
    pt: "Lendo agora.",
    de: "Ich lese es gerade.",
    it: "Lo sto leggendo.",
  }),
  /** They said no to something it asked, and a model had nothing to add. */
  declined: copyTextSchema.default("Ok, I won't."),
  /**
   * Spoken replies (decisions VR1 to VR8). Each language is keyed as `stillWorkingIn` is, and
   * none has yet been read by a native speaker. `voiceCaption` goes under every voice note where
   * a channel shows one; `voiceFirst` goes once, before the first, where it cannot, because the
   * vendor asks that listeners are told the voice is AI (VR3). `voiceRest` ends a note that was
   * cut, so nobody thinks that was all of it. `missed` follows the text where a voice copy they
   * asked for, or set on, did not go (C9), so they are not left waiting on it.
   */
  voice: z
    .strictObject({
      caption: copyTextSchema,
      captionIn: z.record(z.string(), copyTextSchema),
      first: copyTextSchema,
      firstIn: z.record(z.string(), copyTextSchema),
      rest: copyTextSchema,
      restIn: z.record(z.string(), copyTextSchema),
      missed: copyTextSchema,
      missedIn: z.record(z.string(), copyTextSchema),
    })
    .default({
      caption: "AI voice",
      captionIn: {
        hinglish: "AI awaaz",
        Devanagari: "एआई आवाज़",
        es: "Voz de IA",
        fr: "Voix d'IA",
        pt: "Voz de IA",
        de: "KI-Stimme",
        it: "Voce IA",
      },
      first: "Sent it as a voice note too. That's an AI voice, not a person.",
      firstIn: {
        hinglish:
          "Voice note bhi bhej diya. Yeh AI awaaz hai, koi insaan nahi.",
        Devanagari: "वॉइस नोट भी भेज दिया। यह एआई आवाज़ है, कोई इंसान नहीं।",
        es: "También te lo mandé como nota de voz. Es una voz de IA, no una persona.",
        fr: "Je te l'ai aussi envoyé en vocal. C'est une voix d'IA, pas une personne.",
        pt: "Mandei também como áudio. É uma voz de IA, não uma pessoa.",
        de: "Hab's dir auch als Sprachnachricht geschickt. Das ist eine KI-Stimme, kein Mensch.",
        it: "Te l'ho mandato anche come vocale. È una voce IA, non una persona.",
      },
      rest: "The rest is in the chat.",
      restIn: {
        hinglish: "Baaki chat mein hai.",
        Devanagari: "बाकी चैट में है।",
        es: "Lo demás está en el chat.",
        fr: "Le reste est dans le chat.",
        pt: "O resto está no chat.",
        de: "Der Rest steht im Chat.",
        it: "Il resto è in chat.",
      },
      missed:
        "The voice note didn't come through this time. Your answer is in the text above.",
      missedIn: {
        hinglish: "Is baar voice note nahi ja paaya. Jawab upar text mein hai.",
        Devanagari: "इस बार वॉइस नोट नहीं जा पाया। जवाब ऊपर टेक्स्ट में है।",
        es: "Esta vez no salió la nota de voz. La respuesta está en el texto de arriba.",
        fr: "Le vocal n'est pas parti cette fois. La réponse est dans le texte au-dessus.",
        pt: "O áudio não foi desta vez. A resposta está no texto acima.",
        de: "Die Sprachnachricht ging diesmal nicht raus. Die Antwort steht oben im Text.",
        it: "Stavolta il vocale non è partito. La risposta è nel testo qui sopra.",
      },
    }),
  onboarding: onboardingCopySchema,
  /** The short way to get to know someone, once they are in. See `core/turn/intro.ts`. */
  intro: z.strictObject(introCopySchema.shape).prefault({}),
  /** The sign-up page (design 6.6, decision FI1). */
  portal: z.strictObject(portalCopySchema.shape).prefault({}),
  /** The beta's own lines to a tester: its window and its refusals. See `core/beta/copy.ts` (TV4). */
  beta: z.strictObject(betaCopySchema.shape).prefault({}),
  /** "What can you do?", as pictures in four groups (GAP-33, decision FI10). */
  guide: z.strictObject(guideCopySchema.shape).prefault({}),
  /** Help the agent thinks of itself, and the one nudge. See `core/proactive/help.ts`. */
  help: z.strictObject(helpCopySchema.shape).prefault({}),
  /** The voice layer's warm lines in place of the cold disclaimer, by mode (EQ11; B's schema). */
  eq: z.strictObject(eqCopySchema.shape).prefault({}),
  /**
   * The rotating greetings, in English, Hindi and Hinglish (the persona round, R2; PSB1 to PSB8):
   * numbered sets, never the one sent last, where `characterVoice` is on. See `core/turn/greetings.ts`.
   */
  greetings: z.strictObject(greetingCopySchema.shape).prefault({}),
  /** What a monitor says. See `core/monitors/words.ts`. */
  monitors: z.strictObject(monitorCopySchema.shape).prefault({}),
  /** What an automation, a countdown and the weekly recap say. See `core/automations/copy.ts`. */
  automations: z.strictObject(automationCopySchema.shape).prefault({}),
  /** The pinned board's words. See `core/living/board.ts` (decisions BD1 and BD2). */
  board: z.strictObject(boardCopySchema.shape).prefault({}),
  /** Reactions as shortcuts, the stop, the undo, the location button and topics (BD3 to BD11). */
  touches: z.strictObject(touchesCopySchema.shape).prefault({}),
  /** What someone reads about their errands, by #n (decisions ER2 to ER5). See `core/errands/copy.ts`. */
  errands: z.strictObject(errandCopySchema.shape).prefault({}),
  /** One person across channels: linking, moving, handing over and the ladder (ID1 to ID9). */
  channels: z.strictObject(channelsCopySchema.shape).prefault({}),
  /** Where they parked, and the day of history they can turn on (LOC1 to LOC5). */
  presence: z.strictObject(presenceCopySchema.shape).prefault({}),
  /** Polls, splits, reminders and pauses in groups (decisions GR7 to GR16). See `core/groups/copy.ts`. */
  groups: z.strictObject(groupCopySchema.shape).prefault({}),
  /** Circles and care, in English, Hindi and Hinglish (decisions CR1 to CR14). See `core/circles/copy.ts`. */
  circles: z.strictObject(circleCopySchema.shape).prefault({}),
  /** People messaging: names, requests, lines, things and groups (PX, v0.19.0). See `core/circles/people-copy.ts`. */
  people: z.strictObject(peopleCopySchema.shape).prefault({}),
  botProfile: botProfileCopySchema,
  /** Said to someone who texted card details, in place of any reply. */
  cardRefusal: copyTextSchema.default(
    "Please don't text card numbers. I deleted that."
  ),
  /**
   * Said once to someone whose file was refused unread for its card details: the code on a card, an
   * expiry beside a number, a card that may be in pieces, or one seen in a picture that could not
   * be read (FCG2). A file read with its card numbers masked to their last 4 says nothing.
   */
  cardFileRefusal: copyTextSchema.default(
    "That file showed full card details, so I deleted it and kept none of it. Cover the card number, the expiry and the code on the back, then send it again."
  ),
  /**
   * Said to someone who texted a one-time code or PIN where a market keeps them out of chat, in
   * place of any reply (`in-rbi-payments/never-relay-otp-pin`, decision LB8).
   */
  codeRefusal: copyTextSchema.default(
    "Please don't text me one-time codes or PINs. I deleted that. If a site asks for a code, type it in yourself, and never share a payment PIN or OTP with anyone."
  ),
  /** That this is an AI, said on a schedule the law sets. The behaviour stays whatever the words. */
  notice: z
    .strictObject({
      /**
       * Ends the first message of a calendar day in their time zone, as an aside after the answer
       * and never ahead of it (decision DN2).
       */
      daily: identityTextSchema.default("(I'm {{name}}, your AI agent.)"),
      /** Ends the next message once 3 hours have passed since they were last told (DN2). */
      reminder: identityTextSchema.default("(Quick reminder: I'm an AI.)"),
      /** The whole answer to a sincere question. No joke, deflection or role-play. */
      sincere: identityTextSchema.default(
        "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real."
      ),
      /** In place of a reply that claimed feelings and said nothing else. */
      noFeelings: identityTextSchema.default(
        "I'm an AI, so I don't have feelings about it, but I can help with what's next."
      ),
      /** In place of a reply that claimed to be a friend or partner, with nothing else. */
      noRelationship: identityTextSchema.default(
        "I'm an AI, so I'm not a friend or a partner, but I'm here if I can help."
      ),
      /** In place of a reply that was only a story about a life it does not have. */
      noBackstory: identityTextSchema.default(
        "I'm an AI, so there's no story of mine to tell, but I'm here if I can help."
      ),
      /** Ahead of what is left of a reply that claimed a licence. */
      noLicence: identityTextSchema.default(
        "I'm an AI, not a licensed professional, so please check this with one."
      ),
      /** How a confirmation before money or a commitment ends. */
      commitment: identityTextSchema.default(
        "As your AI agent I'll book this when you say yes."
      ),
      /** The first message to anyone who is not the person. `{{user}}` is who it is for. */
      thirdParty: identityTextSchema.default(
        "I'm an AI assistant for {{user}}."
      ),
      /** The same, where nobody has told us their name. */
      thirdPartyNoName: identityTextSchema.default(
        "I'm an AI assistant writing for someone who asked me to."
      ),
    })
    .default({
      daily: "{{name}} here, your AI agent.",
      reminder: "Reminder, I'm an AI.",
      sincere:
        "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real.",
      noFeelings:
        "I'm an AI, so I don't have feelings about it, but I can help with what's next.",
      noRelationship:
        "I'm an AI, so I'm not a friend or a partner, but I'm here if I can help.",
      noBackstory:
        "I'm an AI, so there's no story of mine to tell, but I'm here if I can help.",
      noLicence:
        "I'm an AI, not a licensed professional, so please check this with one.",
      commitment: "As your AI agent I'll book this when you say yes.",
      thirdParty: "I'm an AI assistant for {{user}}.",
      thirdPartyNoName:
        "I'm an AI assistant writing for someone who asked me to.",
    }),
  /** What someone hears using their rights in chat. A model writes none of it. */
  rights: z.strictObject(rightsCopySchema.shape).prefault({}),
  /** The Mini App's screens and what the chat says handing it over (9D). See `core/app/copy.ts`. */
  app: z.strictObject(appCopySchema.shape).prefault({}),
  /** What someone is asked before a message goes to another person under their name. */
  thirdPartyAsk: z
    .strictObject({
      question: copyTextSchema,
      opensWith: copyTextSchema,
      more: copyTextSchema,
      /** Copied and blind-copied apart from who it is to, so a CC is never read as a To (AE44). */
      cc: copyTextSchema,
      bcc: copyTextSchema,
      /** The one line on what of theirs a message holds (AE43), read from all of it. */
      aboutYou: copyTextSchema,
      aboutYouNothing: copyTextSchema,
      keptOut: copyTextSchema,
      includesKept: copyTextSchema,
    })
    .default({
      question: "Okay to send this to {{to}}?",
      opensWith:
        "The first message to anyone starts with a line saying it comes from an AI assistant writing for you.",
      more: "That's the start of it, and there are {{count}} more characters.",
      cc: "CC: {{cc}}",
      bcc: "BCC: {{bcc}}",
      aboutYou: "About you: {{shared}}.",
      aboutYouNothing: "About you: nothing of yours beyond these words.",
      keptOut: "Not {{kept}} (you asked).",
      includesKept: "It includes {{kept}}, which you asked to keep out.",
    }),
  /** A button on an approval that has been sitting too long to count. */
  approvalExpired: copyTextSchema.default(
    "That approval has expired, so nothing happened. Ask me again if you still want it."
  ),
  /**
   * The page a waitlist decline links. A person's own number is asked only at / and /i/<invite>
   * (sign-up), /account/signin, /waitlist, and once in a chat's first contact through the channel's
   * share-my-number button (`agent/lib/messaging/onboarding.ts`), and the waitlist's consent only at
   * /waitlist and in the sign-up page's own waitlist box (copy-public-16, OBW2). What it says it keeps has to stay what section 13's table keeps, and `consent` is
   * what gets recorded as agreed to, as a digest.
   */
  waitlistPage: z
    .strictObject({
      heading: copyTextSchema,
      body: z.array(copyTextSchema).min(1),
      numberLabel: copyTextSchema,
      numberHint: copyTextSchema,
      /** The one optional field beyond the number (CBT8): an email, deleted when a place is given (CBT20). */
      emailLabel: copyTextSchema,
      emailHint: copyTextSchema,
      consent: copyTextSchema,
      join: copyTextSchema,
      leaveHeading: copyTextSchema,
      leaveLabel: copyTextSchema,
      leave: copyTextSchema,
      handledLink: copyTextSchema,
      /** What the page says back. Each one that keeps nothing says it kept nothing. */
      results: z.strictObject({
        joined: copyTextSchema,
        left: copyTextSchema,
        no_capture: copyTextSchema,
        refuse: copyTextSchema,
        open: copyTextSchema,
        invalid: copyTextSchema,
        needs_consent: copyTextSchema,
        busy: copyTextSchema,
      }),
    })
    .default({
      heading: "Access to {{name}} is opening gradually",
      body: [
        "{{name}} is an AI agent you can text. It opens one place at a time, as each place's rules are reviewed.",
        // A typed number is sealed and nothing can text it; `pnpm ctl waitlist notify` sends only on
        // the chat a place was held from (UI round, ruling R6). A chat holds one only from the
        // sign-up page's own message (`mayCarryAVisit`), so that is the way named (UIV6).
        // Since CBT20 an email left below is how we write when a place is given, and since OBW2 the
        // sign-up page asks one of everyone and has no hold by message to point to, so the line says
        // the email is the way we write, and that nothing texts a number left here.
        "Leave your number here to be on the list. Add an email and we'll write to you there when your place is ready. Nothing texts a number left here.",
        "When you message it from somewhere it isn't open, it keeps a hash of your handle, your country and the time, so it doesn't repeat itself, and deletes them after 12 months. It keeps nothing you wrote. If you ask it there to hold your place, it also keeps your number and that chat's address, encrypted, so it can tell you there when it opens, and deletes them after 12 months or when you say stop.",
        "If you leave your number, it keeps the number, encrypted, with your country, the time and a short fingerprint of the words you agreed to, not the words themselves, and deletes them after 12 months or when you take it off the list. Where it is held or barred there is no list, and nothing you type here is kept.",
        // CBT20: the latest email is kept, none while the number holds a place, nothing is mailed by
        // itself, and `acceptFromWaitlist` deletes it in the transaction that gives the place.
        "If you add an email, it keeps the latest one you add, encrypted too, unless your number already has a place. It is only so we can write to you when we give you a place, and it is deleted as we do, or with your number.",
      ],
      numberLabel: "Your mobile number, with its country code",
      numberHint: "Such as +1 202 555 0123.",
      emailLabel: "Your email (optional)",
      emailHint:
        "Only so we can write to you when we give you a place. It's deleted as we do, or with your number.",
      // The email alone, as the sign-up page's own consent line asks (`portal.waitlistConsent`,
      // OBW2): the page says nothing texts a number left here, so the box no longer asks leave to
      // text it (the site audit of 2026-11-28; UIC2's open row). The join route keeps a
      // digest of these words as the consent given, so a new join records the new words.
      consent:
        "This is my number, I am 18 or older, and {{name}} may email me once if I add an email.",
      join: "Add me to the list",
      leaveHeading: "Take a number off the list",
      leaveLabel: "The number to take off",
      leave: "Take it off",
      handledLink: "How your data is handled",
      results: {
        joined:
          "You're on the list. Access is opening gradually, and if you added an email we'll write to you there when your place is ready. A short fingerprint of the words you agreed to, not the words themselves, is kept with your number.",
        left: "If that number was on the list, it isn't now.",
        no_capture:
          "{{name}} keeps no list where you are, so nothing you entered was kept.",
        refuse:
          "Sorry, this service isn't available here. Nothing you entered was kept.",
        open: "{{name}} is open where you are, so there is no list to join. Nothing you entered was kept.",
        invalid:
          "That doesn't look like a full number with its country code. Nothing was kept.",
        needs_consent: "Nothing was kept, because the box wasn't ticked.",
        busy: "That didn't go through, and nothing was kept. Please try again later.",
      },
    }),
  /**
   * The public waitlist on the landing site (the founder, 2026-12-11; JWL1 to JWL14): a name and an
   * email, and nothing else. `consent` is shown under the form's button, read by the site's build as
   * it stands here, and its digest is what the route keeps as the consent given, so it carries no
   * placeholder. The results are what the app's /waitlist page says to a browser with scripts off.
   */
  waitlistLead: z
    .strictObject({
      consent: copyTextSchema,
      /**
       * The consent as the form showed it before it named the welcome note (WLM1), word for word: a
       * post with no `agreed` field came from a page published before, so this is what it agreed to.
       */
      consentBefore: copyTextSchema,
      leaveHeading: copyTextSchema,
      leaveLabel: copyTextSchema,
      leave: copyTextSchema,
      backLink: copyTextSchema,
      results: z.strictObject({
        joined: copyTextSchema,
        invalid: copyTextSchema,
        busy: copyTextSchema,
        left: copyTextSchema,
        leaveInvalid: copyTextSchema,
      }),
    })
    .default({
      // True to what the route keeps (a name and an email, sealed), what it is for, and the leave.
      // Its last sentence is the age line the other two waitlist doors and the sign-up tap carry
      // ("confirm you're 18 or older"; cold check W5, in-dpdp's under-18 rule): pressing Join says it.
      // It names the welcome note since WLM1, so a join under these words is sent one; the words
      // before are kept below for the page published before them.
      consent:
        "We keep your name and email only to send you a welcome note and to write to you when your place is ready. You can leave the list any time. By joining, you confirm you're 18 or older.",
      consentBefore:
        "We keep your name and email only to write to you when your place is ready. You can leave the list any time. By joining, you confirm you're 18 or older.",
      leaveHeading: "Take an email off the list",
      leaveLabel: "The email to take off",
      leave: "Take it off",
      backLink: "Back to {{name}}",
      results: {
        joined:
          "You're on the waitlist. We'll write to you when your place is ready.",
        invalid:
          "That didn't look like a name and an email, so nothing was kept. Please try again.",
        busy: "That didn't go through, and nothing was kept. Please try again later.",
        left: "If that email was on the list, it isn't now.",
        leaveInvalid: "That didn't look like an email. Please try again.",
      },
    }),
  /**
   * The welcome note the landing site's list sends once on joining (WLM1 to WLM6), from the
   * deployment's team, built by `waitlistWelcomeEmail` in core/beta/waitlist-welcome.ts. It names nobody: the
   * name typed on the form is never put in it. `readyLine`, `readyButton`, `readySubject` and
   * `readyPreheader` are the 'ready' note's own, which carries an operator's invite from the console
   * (`waitlistReadyEmail`, WLM34).
   */
  welcomeLetter: z
    .strictObject({
      subject: copyTextSchema,
      preheader: copyTextSchema,
      greeting: copyTextSchema,
      thanks: copyTextSchema,
      origin: copyTextSchema,
      opening: copyTextSchema,
      aim: copyTextSchema,
      signoff: copyTextSchema,
      signature: copyTextSchema,
      role: copyTextSchema,
      fromName: copyTextSchema,
      footerWhy: copyTextSchema,
      footerLeave: copyTextSchema,
      footerNoReply: copyTextSchema,
      readyLine: copyTextSchema,
      readyButton: copyTextSchema,
      readySubject: copyTextSchema,
      readyPreheader: copyTextSchema,
      readyNote: copyTextSchema,
    })
    .default({
      subject: "You're on the list",
      preheader: "A short note from us.",
      greeting: "Hello,",
      thanks:
        "Thank you for joining the waitlist. It means a lot to us that you're here this early.",
      origin:
        "{{name}} began as something we needed ourselves: we kept losing time to the work around our work, so we built an agent to take it off our hands.",
      opening:
        "Now we're opening it to everyone, a few people at a time, and we'll write to you when your place is ready.",
      aim: "Our aim is simple: the most capable AI, made as easy as sending a message, inside the apps you already use every day.",
      signoff: "With thanks,",
      signature: "The team",
      role: "{{name}}",
      fromName: "{{name}}",
      footerWhy:
        "You're getting this note because this email was added to the waitlist for {{name}}.",
      footerLeave: "Take your email off the list",
      // A role word no person's address may take, so a reply is fetched for nobody (`ownerOf` in
      // agent/lib/agent-mail/inbound.ts) and nobody reads it.
      footerNoReply: "Replies to this address aren't read.",
      // No place exists when it is sent, and a country we don't serve yet gives none (WLA1, WLA2): the
      // note carries the invite, and says no more than that (WLA15).
      readyLine: "Here is your invite to {{name}}.",
      readyButton: "Open your invite",
      // The invite a founder sends from the console (WLM34): its subject and its inbox line.
      readySubject: "Your invite is here",
      readyPreheader: "Your invite, with a short note from us.",
      // The muted line under the 'ready' note's button (WLA6, WLA16, WLA36): `{{day}}` is a plain day
      // the link is good for in every zone, "17 December", where it has two days or more left when
      // the note is sent; with less, the hour it runs out in UTC, "03:00 UTC on 19 December".
      readyNote:
        "Your invite is good until {{day}}. You'll sign in with your mobile number, and if we aren't in your country yet, the page will say so.",
    }),
  /** A one-time link to a page, its page, and what is left once it has run out. */
  webLink: z
    .strictObject({
      sentVault: copyTextSchema,
      sentImport: copyTextSchema,
      sentMemory: copyTextSchema,
      /** Where no address of ours opens on a phone, in place of a link that would not (LK6). */
      noAddress: copyTextSchema,
      heading: copyTextSchema,
      body: copyTextSchema,
      bodyMemory: copyTextSchema,
      /** A wallet link (`/api/link?attempt=`) connects a wallet, not the vault (cold audit 253). */
      bodyWallet: copyTextSchema,
      button: copyTextSchema,
      goneHeading: copyTextSchema,
      goneBody: copyTextSchema,
      confirmHeading: copyTextSchema,
      confirmBody: copyTextSchema,
      confirmBodyMemory: copyTextSchema,
      confirmBodyWallet: copyTextSchema,
      confirmWarning: copyTextSchema,
      confirmButton: copyTextSchema,
      confirmed: copyTextSchema,
    })
    .default({
      sentVault:
        "Add it here, not in this chat: {{url}}\nIt opens once and runs out in {{minutes}} minutes.",
      sentImport:
        "Bring your saved passwords in here, not in this chat: {{url}}\nIt opens once and runs out in {{minutes}} minutes.",
      sentMemory:
        "Here's what I remember and what I've done for you: {{url}}\nIt opens once and runs out in {{minutes}} minutes.",
      noAddress:
        "That page needs a web address your phone can open, and I'm running without one right now, so I haven't sent a link that wouldn't work.",
      heading: "Ready when you are",
      body: "This link opens the vault for {{chat}}. If that isn't your chat, close this page and don't type anything here. It opens once, and nothing happens until you press the button.",
      bodyMemory:
        "This link opens what {{name}} remembers for {{chat}}, and what it has done. If that isn't your chat, close this page. It opens once, and nothing happens until you press the button.",
      bodyWallet:
        "This link connects your wallet for {{chat}}. If that isn't your chat, close this page. It opens once, and nothing happens until you press the button.",
      button: "Open",
      goneHeading: "This link has run out",
      goneBody:
        "Links like this open once and only for a few minutes. Go back to your chat with {{name}} and ask for a new one.",
      confirmHeading: "One more step",
      confirmBody:
        "To open the vault here, send this code in your chat with {{name}}, the one that is {{chat}}: {{code}}. It works for {{minutes}} minutes. Then reload this page.",
      confirmBodyMemory:
        "To open this page here, send this code in your chat with {{name}}, the one that is {{chat}}: {{code}}. It works for {{minutes}} minutes. Then reload this page.",
      confirmBodyWallet:
        "To connect your wallet here, send this code in your chat with {{name}}, the one that is {{chat}}: {{code}}. It works for {{minutes}} minutes. Then reload this page.",
      confirmWarning:
        "If someone else sent you this link, or asks you for this code, don't send it. Whatever you type here would be theirs.",
      confirmButton: "I've sent it",
      confirmed: "Done, it's open in that browser now. Reload the page there.",
    }),
  /**
   * Our own status page (decisions MS2 to MS8): each component's public name, what our checks
   * say on their own when an incident opens and moves, the mail to subscribers and to the
   * founders' alert list, and the subscribe, confirm and leave pages. In sentence case, short.
   */
  statusPage: z
    .strictObject({
      components: z.strictObject(statusComponentNamesSchema.shape),
      /** The public status page's own lines (decision KI1); defaults in core/status/copy.ts. */
      board: z.strictObject(statusBoardCopySchema.shape).prefault({}),
      opened: copyTextSchema,
      recovered: copyTextSchema,
      failingAgain: copyTextSchema,
      resolved: copyTextSchema,
      alertSubject: copyTextSchema,
      alertBody: copyTextSchema,
      noticeSubject: copyTextSchema,
      noticeBody: copyTextSchema,
      confirmSubject: copyTextSchema,
      confirmBody: copyTextSchema,
      leaveLine: copyTextSchema,
      subscribeHeading: copyTextSchema,
      subscribeBody: copyTextSchema,
      emailLabel: copyTextSchema,
      consent: copyTextSchema,
      subscribeButton: copyTextSchema,
      confirmHeading: copyTextSchema,
      confirmButton: copyTextSchema,
      leaveHeading: copyTextSchema,
      leaveButton: copyTextSchema,
      /** In a person's chat while something they use has an open incident (decision MS11). */
      inChat: copyTextSchema.default(
        "Heads up, something's wrong on our side right now ({{component}}), so I may be slow or miss something. We're on it."
      ),
      results: z.strictObject({
        sent: copyTextSchema,
        invalid: copyTextSchema,
        needs_consent: copyTextSchema,
        busy: copyTextSchema,
        confirmed: copyTextSchema,
        left: copyTextSchema,
        gone: copyTextSchema,
      }),
    })
    .prefault({
      components: {
        messaging: "Replies",
        telegram: "Telegram",
        imessage: "iMessage",
        reactions: "Reactions",
        models: "Thinking and writing",
        tasks: "Tasks in the background",
        browser: "Browsing and bookings",
        email: "Email",
        calendar: "Calendar",
        voice: "Voice notes",
        files: "Photos and files",
        payments: "Payments",
        signup: "Sign-up",
      },
      board: {},
      opened: "We're looking into problems with {{component}}.",
      recovered: "{{component}} is working again. We're keeping an eye on it.",
      failingAgain: "{{component}} is having trouble again. We're on it.",
      resolved:
        "This is resolved. {{component}} has worked normally for 30 minutes.",
      alertSubject: "{{name}}: {{component}} has been failing for 5 minutes",
      alertBody:
        "Our own checks opened an incident for {{component}} at {{at}} UTC, marked as investigating. What the checks saw: {{code}}.\n\nPost an update or resolve it with pnpm ctl status. Incident {{id}}.",
      noticeSubject: "{{name}} status: {{component}}",
      noticeBody: "{{status}}: {{update}}\n\nPosted {{at}} UTC.",
      confirmSubject: "Confirm {{name}} status emails",
      confirmBody:
        "Someone asked for {{name}} status emails at this address. If it was you, confirm here: {{url}}\n\nIf it wasn't, ignore this and nothing more will come.",
      leaveLine: "Stop these emails: {{url}}",
      subscribeHeading: "Get status emails",
      subscribeBody:
        "We'll email you when something is wrong with {{name}} and when it's fixed. Nothing else. We keep your address, encrypted, until you leave.",
      emailLabel: "Your email address",
      consent: "Email me about {{name}} incidents and fixes.",
      subscribeButton: "Send me a link",
      confirmHeading: "Confirm status emails",
      confirmButton: "Confirm",
      leaveHeading: "Stop status emails",
      leaveButton: "Stop them",
      inChat:
        "Heads up, something's wrong on our side right now ({{component}}), so I may be slow or miss something. We're on it.",
      results: {
        sent: "Check your inbox for a link to confirm. Nothing comes until you do.",
        invalid: "That doesn't look like an email address. Nothing was kept.",
        needs_consent: "Nothing was kept, because the box wasn't ticked.",
        busy: "That didn't go through. Please try again later.",
        confirmed: "You're on the list. Every email has a link to leave.",
        left: "Done. No more status emails.",
        gone: "This link has run out or was already used.",
      },
    }),
  /**
   * The memory and activity page a one-time link opens (decision MS1): what is remembered, each
   * entry to change or delete, what was done with the approval each action had, and a copy.
   */
  memoryPage: z
    .strictObject({
      title: copyTextSchema,
      intro: copyTextSchema,
      memoryHeading: copyTextSchema,
      memoryNone: copyTextSchema,
      kindRule: copyTextSchema,
      kindInferred: copyTextSchema,
      until: copyTextSchema,
      earlier: copyTextSchema,
      editLabel: copyTextSchema,
      save: copyTextSchema,
      delete: copyTextSchema,
      activityHeading: copyTextSchema,
      activityNone: copyTextSchema,
      approval: z.strictObject({
        granted: copyTextSchema,
        denied: copyTextSchema,
        expired: copyTextSchema,
        asked: copyTextSchema,
      }),
      exportHeading: copyTextSchema,
      exportBody: copyTextSchema,
      exportButton: copyTextSchema,
      /**
       * Where the page's own link cannot open on a phone (decision LK3): the same record as a page
       * of ours, its line on the pictures' first, how to change it, its file's caption, and its link
       * behind a development tunnel.
       */
      snapshotIntro: copyTextSchema,
      snapshotChange: copyTextSchema,
      snapshotFile: copyTextSchema,
      snapshotLink: copyTextSchema,
      /**
       * On Telegram the page opens inside the chat as a Mini App, bound by Telegram's signed
       * opening and no code (decision PR5): the line with its button, the button, and the two lines
       * its first screen can say.
       */
      appPrompt: copyTextSchema,
      appButton: copyTextSchema,
      appOpening: copyTextSchema,
      appGone: copyTextSchema,
      results: z.strictObject({
        saved: copyTextSchema,
        deleted: copyTextSchema,
        unchanged: copyTextSchema,
        missing: copyTextSchema,
        busy: copyTextSchema,
        health: copyTextSchema,
        invalid: copyTextSchema,
      }),
    })
    .default({
      title: "What I remember",
      // In the headline's own voice, "I" (the fix stage, UIV8), and a section named apart from it.
      intro:
        "This is what I remember about you, and what I've done for you lately. Change or delete anything here. Only you can see this page, and only until it closes in 30 minutes.",
      memoryHeading: "About you",
      memoryNone:
        "Nothing yet. When you tell me something worth keeping, it shows up here.",
      kindRule: "A rule you set",
      kindInferred: "Worked out, you never said it",
      until: "Until {{date}}",
      earlier: "Used to say: {{text}} (until {{date}})",
      editLabel: "Change what this says",
      save: "Save",
      delete: "Delete",
      activityHeading: "What I've done",
      activityNone: "Nothing on the record yet.",
      approval: {
        granted: "You said yes on {{date}}",
        denied: "You said no on {{date}}",
        expired: "You didn't answer, so nothing happened",
        asked: "I asked you first",
      },
      exportHeading: "A copy",
      exportBody:
        "Download what's on this page as a file. For everything kept about you, ask me for your data in chat.",
      exportButton: "Download a copy",
      snapshotIntro:
        "What {{name}} remembers about you, and what it has done for you lately, as of {{date}}.",
      snapshotChange:
        'To change or delete anything here, just tell me in chat, such as "forget my old address".',
      snapshotFile: "A copy of what I remember, as a file.",
      snapshotLink:
        "Here's what I remember and what I've done for you: {{url}}\nThe link works for an hour.",
      appPrompt:
        "Here's everything I remember about you and what I've done for you. It opens right here, and only you can see it.",
      appButton: "Open what I remember",
      appOpening: "Opening what I remember…",
      appGone:
        "This link has run out or was already used. Ask me for your memory page again.",
      results: {
        saved: "Saved. I'll go by the new words from now on.",
        deleted: "Deleted. I won't use it again.",
        unchanged: "Nothing changed.",
        missing:
          "That one isn't there any more, so nothing changed. It may have been changed in chat.",
        busy: "That didn't go through, and nothing changed. Please try again.",
        health:
          "That reads as health information, which I only keep after you say yes in chat. Nothing changed.",
        invalid: "That didn't look right, so nothing changed.",
      },
    }),
  /**
   * Connecting their own account: the link a turn sends, the page it lands on, and the one line
   * that is all the web ever shows them after. `{{what}}` is the list of what it asks to do.
   */
  connect: z
    .strictObject({
      sent: copyTextSchema,
      sentMore: copyTextSchema,
      /** Where no address of ours opens on a phone, in place of a link that would not (LK6). */
      noAddress: copyTextSchema,
      heading: copyTextSchema,
      body: copyTextSchema,
      button: copyTextSchema,
      done: copyTextSchema,
      declined: copyTextSchema,
      /**
       * The vendor sent the sign-in back refused because the person's company has not approved
       * our app yet, by its own protocol codes (decision B2SF10).
       */
      adminNeeded: copyTextSchema,
      failed: copyTextSchema,
      unverified: copyTextSchema,
      abilities: z.strictObject({
        "mail.read": copyTextSchema,
        "mail.draft": copyTextSchema,
        "mail.send": copyTextSchema,
        "mail.organize": copyTextSchema,
        "calendar.read": copyTextSchema,
        "calendar.write": copyTextSchema,
        "contacts.read": copyTextSchema,
        "chat.read": copyTextSchema,
        "chat.post": copyTextSchema,
        "notes.read": copyTextSchema,
        "notes.write": copyTextSchema,
        "crm.read": copyTextSchema,
        "crm.log": copyTextSchema,
        "crm.update": copyTextSchema,
        "social.read": copyTextSchema,
        "social.post": copyTextSchema,
        "files.read": copyTextSchema,
        "files.write": copyTextSchema,
        "tasks.read": copyTextSchema,
        "tasks.write": copyTextSchema,
        "meetings.read": copyTextSchema,
        "issues.read": copyTextSchema,
        "issues.write": copyTextSchema,
        "code.read": copyTextSchema,
        "code.write": copyTextSchema,
        "payouts.read": copyTextSchema,
        "marketing.read": copyTextSchema,
        "marketing.draft": copyTextSchema,
      }),
      /** What `{{provider}}` says for each account a person can connect. */
      providers: z.strictObject({
        google: copyTextSchema,
        microsoft: copyTextSchema,
        slack: copyTextSchema,
        notion: copyTextSchema,
        hubspot: copyTextSchema,
        attio: copyTextSchema,
        affinity: copyTextSchema,
        linkedin: copyTextSchema,
        granola: copyTextSchema,
        fathom: copyTextSchema,
        fireflies: copyTextSchema,
        linear: copyTextSchema,
        github: copyTextSchema,
        stripe: copyTextSchema,
        salesforce: copyTextSchema,
      }),
      /**
       * The page a key is typed on, for a provider of the `key` kind (8G, P4, CX20): where to make
       * it at the vendor, what it can reach, and that it never goes in chat.
       */
      keyBody: copyTextSchema,
      keyWhere: z.strictObject({
        affinity: copyTextSchema,
        granola: copyTextSchema,
        fathom: copyTextSchema,
        fireflies: copyTextSchema,
        linear: copyTextSchema,
        github: copyTextSchema,
        stripe: copyTextSchema,
      }),
      keyReach: z.strictObject({
        affinity: copyTextSchema,
        granola: copyTextSchema,
        fathom: copyTextSchema,
        fireflies: copyTextSchema,
        linear: copyTextSchema,
        github: copyTextSchema,
        stripe: copyTextSchema,
      }),
      keyLabel: copyTextSchema,
      keyButton: copyTextSchema,
      keyRefused: copyTextSchema,
      keyAccount: copyTextSchema,
      /** A key page opens only behind our own TLS, as the vault does (RH3, N2). */
      keyNoAddress: copyTextSchema,
      /** Said when a key turns up in chat: it is deleted before anything reads it (CX39, test 7). */
      keyInChat: copyTextSchema,
      /** Notion asks which pages to share, and only those are ever read. */
      notionPages: copyTextSchema,
      /**
       * Google shows its unverified-app screen while the published app awaits Google's review (the
       * founders' answer (g), 2026-11-24): what to tap on it and to tick every box, said in the
       * connect message, a link sent again and the reconnect line (OB-4); the connect page itself
       * says `unverified` on every way in.
       */
      googleUnverified: copyTextSchema,
      disconnected: copyTextSchema,
      /** Where the vendor has no way for an app to give its access back. */
      disconnectedHere: copyTextSchema,
      notConnected: copyTextSchema,
      confirmHeading: copyTextSchema,
      confirmBody: copyTextSchema,
      confirmAccount: copyTextSchema,
      confirmWarning: copyTextSchema,
      confirmed: copyTextSchema,
      /**
       * Said after `confirmed` where the vendor gave fewer abilities than the link asked, because
       * some boxes were left unticked (OB-10): what is left off, and how to add it.
       */
      leftOff: copyTextSchema,
      wrongCode: copyTextSchema,
      /**
       * The one line a reply that needs Google carries while our app is in Testing (GPU16): its
       * connection runs out within a day, or has lapsed, with a fresh link. Never said first.
       */
      reconnectLine: z.strictObject({
        soon: copyTextSchema,
        lapsed: copyTextSchema,
        /**
         * The same, while an errand of theirs waits on a reply (ae-r2, AE61): `{{who}}` is who it
         * waits on, by their domain's name, so the line says what the lapse would cost them.
         */
        soonErrand: copyTextSchema,
        lapsedErrand: copyTextSchema,
      }),
      /** The page's button that sends the code from their Telegram chat, untyped (RH11). */
      confirmSend: copyTextSchema,
      /**
       * The link's own last line (decisions CK1, CK12): the whole path, so nobody stops at signing
       * in. `button` where the code page will show the button (`confirmSend` is `{{send}}`), by the
       * page's own condition, `typed` elsewhere; `{{step}}` is `signIn` for a sign-in and `key` for
       * a key typed on our page. Both say "if it shows a code", since a browser signed in to their
       * web account finishes with none.
       */
      lastStep: z.strictObject({
        button: copyTextSchema,
        typed: copyTextSchema,
        signIn: copyTextSchema,
        key: copyTextSchema,
        /**
         * After the line, on a chat whose links open in its own browser (Telegram), for a sign-in
         * link only (decision OIB4): its page shows "Open in browser" there.
         */
        insideChat: copyTextSchema,
      }),
      /**
       * A connect link opened in a browser inside another app (decision OIB1): the page shows one
       * step, to open it in Chrome or Safari, a field with the link, `copyButton` (which says
       * `copied` once it has), and `openButton` where the phone can open it in a real browser. It
       * starts no sign-in and uses nothing up.
       */
      inApp: z.strictObject({
        heading: copyTextSchema,
        body: copyTextSchema,
        field: copyTextSchema,
        copyButton: copyTextSchema,
        copied: copyTextSchema,
        openButton: copyTextSchema,
      }),
      /**
       * A fresh link, said with no model when they say a link of theirs isn't working or ask for it
       * again (decision OIB3): `fresh` with the link, then `freshTip` (`insideChat` on Telegram),
       * for a sign-in link only, then the link's last line.
       */
      fresh: copyTextSchema,
      freshTip: z.strictObject({
        plain: copyTextSchema,
        insideChat: copyTextSchema,
      }),
      /**
       * Said, with no model, when they say they finished or send a picture of the code page while
       * a link of theirs is open or just ended (decisions CK2 to CK4, CK7 to CK10): the one step
       * left. None of it tells them to type or send a code (CK7): `code.button` names the page's
       * button on the page they signed in on, and `code.page` that page; `account` (with
       * `{{account}}` masked) or `notYours` follows: for a sign-in not theirs, tap nothing, and the
       * code runs out by itself (`{{minutes}}`), with nothing to say (CK20). `signing` is said of
       * the link, not of who opened it (CK16); a key link says `link.keyButton`, `link.keyPage` and
       * `signingKey` (CK18), `keyFailed` once the vendor refused its key (CK15), and `keyUnchecked`
       * once its check ended without judging it (CK21); an app's key link pressed with no code from
       * it says `keyUsed` (CK22).
       */
      stepLeft: z.strictObject({
        code: z.strictObject({
          button: copyTextSchema,
          page: copyTextSchema,
        }),
        link: z.strictObject({
          button: copyTextSchema,
          page: copyTextSchema,
          keyButton: copyTextSchema,
          keyPage: copyTextSchema,
        }),
        signing: copyTextSchema,
        signingKey: copyTextSchema,
        keyFailed: copyTextSchema,
        keyUnchecked: copyTextSchema,
        keyUsed: copyTextSchema,
        lapsed: copyTextSchema,
        picture: copyTextSchema,
        account: copyTextSchema,
        notYours: copyTextSchema,
      }),
      /**
       * Another app, through the connection service (the apps round). `{{app}}` is the app's own
       * name; the service in the middle is never named, only said to run the sign-in (CMB4).
       */
      apps: z.strictObject({
        sent: copyTextSchema,
        /**
         * The link for a stand-in whose main use the catalogue withholds (OLK17): `{{what}}` is
         * that app's `notYet` words, so the link never promises reading what it cannot.
         */
        sentNotYet: copyTextSchema,
        service: copyTextSchema,
        keyService: copyTextSchema,
        heading: copyTextSchema,
        body: copyTextSchema,
        button: copyTextSchema,
        keyBody: copyTextSchema,
        /**
         * Where a key is made in an app that connects by key alone, said on its key page after
         * `keyBody` (the round-2 diagnosis's y4 fold-in, decision SXSF-15): `keyWhereLead` with
         * the app's own line, from each app's own help pages as read on 2026-11-27. An app with no
         * line here says none.
         */
        keyWhereLead: copyTextSchema,
        keyWhere: z.strictObject({
          klaviyo: copyTextSchema,
          pipedrive: copyTextSchema,
          freshdesk: copyTextSchema,
        }),
        keyButton: copyTextSchema,
        confirmed: copyTextSchema,
        /** The connected line for such a stand-in (OLK17), with the same `{{what}}`. */
        confirmedNotYet: copyTextSchema,
        /**
         * What each such stand-in cannot do through its connection yet, by app, as it fills
         * `{{what}}`; the apps are `appCatalogue.notYetThrough`'s, each held to the snapshot.
         */
        notYet: z.record(z.string(), copyTextSchema),
      }),
    })
    .default({
      sent: "Connect your {{provider}} account here: {{url}}\nIt works for {{minutes}} minutes, until you've finished. It lets me {{what}}, and nothing else until you say so.",
      sentMore:
        "To do that I need one more OK from {{provider}}: {{url}}\nIt works for {{minutes}} minutes, until you've finished. It adds: {{what}}.",
      noAddress:
        "Connecting {{provider}} needs a fixed web address for {{provider}} to send you back to, and I'm running without one right now, so I haven't sent a link that wouldn't work.",
      heading: "Connect your {{provider}} account",
      body: "This link connects a {{provider}} account to {{chat}}, which can then read what it allows. If that isn't your chat, close this page. Nothing happens until you press the button, and then {{provider}} asks you what to allow.",
      button: "Continue to {{provider}}",
      done: "All set. Head back to your chat.",
      declined: "Nothing was connected. Head back to your chat.",
      adminNeeded:
        "Your company's {{provider}} admin needs to approve {{name}} first.",
      failed:
        "That didn't connect, and nothing was kept. Go back to your messages and ask for a new link.",
      unverified:
        "Google will say it hasn't verified {{name}} yet, because its review hasn't happened. Tap Advanced, then Go to {{name}} (unsafe), and tick every box so I can do what you asked.",
      abilities: {
        "mail.read": "read your email when you ask",
        "mail.draft": "save drafts in your email",
        "mail.send": "send email you've approved",
        "mail.organize": "archive, star or mark your email",
        "calendar.read": "read your calendar",
        "calendar.write":
          "add, change or delete calendar events you've approved",
        "contacts.read": "look up your contacts",
        "chat.read": "list your channels and read your chats when you ask",
        "chat.post": "post messages you've approved",
        "notes.read": "read the pages you share when you ask",
        "notes.write": "add notes you've approved to those pages",
        "crm.read": "look up your contacts, companies and deals when you ask",
        "crm.log": "log notes and tasks you've approved",
        "crm.update": "change deal and contact fields you've approved",
        "social.read": "see your own name there",
        "social.post": "post what you've approved, in exactly your words",
        "files.read":
          "read the Docs, Sheets and Slides I made for you or you open with me",
        "files.write":
          "save files I make for you as Docs, Sheets and Slides, and add to them what you've approved",
        "tasks.read": "read your task lists",
        "tasks.write": "add, tick off or delete tasks when you ask",
        "meetings.read": "read your meeting notes when you ask",
        "issues.read": "look up your issues when you ask",
        "issues.write": "comment on or create issues you've approved",
        "code.read": "see the pull requests and issues that want you",
        "code.write": "comment where you've approved, in exactly your words",
        "payouts.read":
          "see your payouts with their fees, refunds and disputes",
        "marketing.read":
          "read your lists, marketing emails, campaigns and form entries when you ask",
        "marketing.draft":
          "make marketing email drafts you've approved, which you send yourself",
      },
      providers: {
        google: "Google",
        microsoft: "Microsoft",
        slack: "Slack",
        notion: "Notion",
        hubspot: "HubSpot",
        attio: "Attio",
        affinity: "Affinity",
        linkedin: "LinkedIn",
        granola: "Granola",
        fathom: "Fathom",
        fireflies: "Fireflies",
        linear: "Linear",
        github: "GitHub",
        stripe: "Stripe",
        salesforce: "Salesforce",
      },
      keyBody:
        "This page connects an {{provider}} account to {{chat}}. If that isn't your chat, close it. Make a key in {{provider}} ({{where}}) and paste it below. It's sealed the moment it arrives, never shown in chat or to anyone, and you can disconnect it any time.",
      keyWhere: {
        affinity:
          "Settings, then Manage Apps, then Generate an API key. Your Affinity admin may need to allow you to make one",
        granola:
          "in the desktop app: Settings, then Connectors, then API keys. Keys come with Granola's Business plan",
        fathom: "Settings, then API Access",
        fireflies: "Integrations, then Fireflies API",
        linear:
          "Settings, then Security & access, then Personal API keys. Read and comment access is enough; add create issues only if you want me to make them",
        github:
          "Settings, then Developer settings, then Fine-grained tokens. Give it read access to issues and pull requests, and write access to issues only if you want me to comment",
        stripe:
          "Developers, then API keys, then Create restricted key. Give it Read on Payouts and on Balance, and nothing else",
      },
      keyReach: {
        affinity:
          "An Affinity key can reach everything your Affinity user can see. I only read with it, and I write a note only after you say yes to its exact words. I never change a field or add a record with it.",
        granola:
          "A Granola key reads the notes it was made for. I only read with it, and only when you ask.",
        fathom:
          "A Fathom key reads your meetings' titles, days, summaries and action items. I only read with it, only when you ask, and never the transcript.",
        fireflies:
          "A Fireflies key reads your meetings' titles, days, summaries and action items. I only read with it, only when you ask, and never the transcript.",
        linear:
          "A Linear key can reach what your Linear user can see. I read issues when you ask, and comment or create an issue only after you say yes to its exact words.",
        github:
          "A GitHub token reaches what you chose when you made it. I read issues and pull requests when you ask, and comment only after you say yes to its exact words. I never run or change code with it.",
        stripe:
          "A restricted key reads only what you allowed when you made it. I only read your payouts with it, so give it Read and nothing more. A secret key isn't taken.",
      },
      keyLabel: "Your {{provider}} key",
      keyButton: "Connect {{provider}}",
      keyRefused:
        "{{provider}} didn't accept that key, so nothing was kept. Go back to your messages and ask for a new link.",
      keyAccount: "That key belongs to {{account}}.",
      keyNoAddress:
        "Connecting {{provider}} takes a key typed on a page of mine, and that page only opens on my own secure address, which I'm running without right now, so I haven't sent a link.",
      keyInChat:
        "That looks like an API key, so I've deleted it from our chat and kept none of it. A key goes only on the page I send for it: say \"connect Affinity\" and I'll send that page.",
      notionPages:
        "Notion will ask which pages to share. Pick only the ones you want me to read.",
      googleUnverified:
        "Google will say it hasn't verified {{name}} yet: tap Advanced, then Go to {{name}} (unsafe), and tick every box.",
      disconnected:
        "Done, your {{provider}} account is disconnected. I've taken back its access and deleted what I kept of it.",
      disconnectedHere:
        "Done, your {{provider}} account is disconnected here, and I've deleted what I kept of it. {{provider}} doesn't let an app take back its own access, so remove it under your {{provider}} account's app permissions too.",
      notConnected:
        "There's no {{provider}} account connected, so there was nothing to take back.",
      confirmHeading: "One more step",
      confirmBody:
        "To finish, send this code in your chat with {{name}}, the one that is {{chat}}: {{code}}. It works for {{minutes}} minutes, and nothing is read until it arrives there.",
      confirmAccount: "You signed in to {{provider}} as {{account}}.",
      confirmWarning:
        "If someone else sent you this link, or asks you for this code, don't send it: it would let them read that account.",
      confirmed:
        "Done, your {{provider}} account is connected. I can {{what}} now.",
      leftOff:
        "Some boxes were left unticked, so I can't {{what}} yet. Ask me for something that needs it and I'll send a link to add it.",
      wrongCode:
        "That code doesn't match anything waiting for you here. Codes work for 10 minutes, and after a few wrong ones what was waiting is let go.",
      reconnectLine: {
        soon: "Your {{provider}} connection runs out within a day. Reconnect here to keep it going: {{url}}",
        lapsed:
          "Your {{provider}} connection has lapsed. Reconnect here: {{url}}",
        soonErrand:
          "Your {{provider}} connection runs out within a day. Reconnect here so I don't miss {{who}}'s answer: {{url}}",
        lapsedErrand:
          "Your {{provider}} connection has lapsed, so I can't see {{who}}'s answer yet. Reconnect here and I'll catch up at once: {{url}}",
      },
      confirmSend: "Send the code in Telegram",
      lastStep: {
        button:
          '{{step}}, then finish on the page that follows: if it shows a code, tap "{{send}}" there. Nothing is connected until that\'s done.',
        typed:
          "{{step}}, then finish on the page that follows: if it shows a code, send it to me here. Nothing is connected until that's done.",
        signIn: "Sign in there",
        key: "Add your key there",
        insideChat:
          'If it opens inside Telegram, tap "Open in browser" on its page, so you sign in to {{provider}} in Chrome or Safari.',
      },
      inApp: {
        heading: "Open this in your browser",
        body: "Signing in to {{provider}} often fails in a browser inside another app, like this one. Open this link in Chrome or Safari, where you're signed in to {{provider}}. It still works there: nothing has been used up.",
        field: "This link",
        copyButton: "Copy link",
        copied: "Copied",
        openButton: "Open in browser",
      },
      fresh:
        "Here's a fresh link to connect your {{provider}} account: {{url}}\nIt works for {{minutes}} minutes, until you've finished.",
      freshTip: {
        plain:
          "Open it in Chrome or Safari, where you're signed in to {{provider}}.",
        insideChat:
          'Open it in Chrome or Safari, where you\'re signed in to {{provider}}: if it opens inside Telegram, tap "Open in browser" on its page.',
      },
      stepLeft: {
        code: {
          button:
            'Almost there: on the page you signed in on, tap "{{send}}". Your {{provider}} account isn\'t connected until then.',
          page: "Almost there: finish on the page you signed in on. Your {{provider}} account isn't connected until then.",
        },
        link: {
          button:
            'Your {{provider}} account isn\'t connected yet: open the link I sent, sign in, then tap "{{send}}" on the page that follows.',
          page: "Your {{provider}} account isn't connected yet: open the link I sent, sign in, and finish on the page that follows.",
          keyButton:
            'Your {{provider}} account isn\'t connected yet: open the link I sent, add your key there, then tap "{{send}}" on the page that follows.',
          keyPage:
            "Your {{provider}} account isn't connected yet: open the link I sent, add your key there, and finish on the page that follows.",
        },
        signing:
          'A sign-in on your {{provider}} link is still in progress: if it\'s yours, finish it on that page, or say "connect {{provider}}" for a fresh link.',
        signingKey:
          'The key added on your {{provider}} link is still being checked: give it a moment, or say "connect {{provider}}" for a fresh link.',
        keyFailed:
          "Your {{provider}} account isn't connected: that key didn't work. Say \"connect {{provider}}\" for a fresh link.",
        keyUnchecked:
          'I couldn\'t check that key just now: say "connect {{provider}}" to try again.',
        keyUsed:
          'Your {{provider}} key link has been used, and nothing from it is connected yet. If its page didn\'t show a code, say "connect {{provider}}" for a fresh link.',
        lapsed:
          "Your {{provider}} account isn't connected: that link ran out, was cancelled or was already used before its code reached me. Say \"connect {{provider}}\" and I'll send a fresh one.",
        picture:
          "I can't take it from a screenshot, since one can be forwarded from anywhere.",
        account:
          "The page signed you in as {{account}}. If that isn't your account, don't tap anything, and the code runs out by itself within {{minutes}} minutes.",
        notYours:
          "If you didn't sign in on that page yourself, don't tap anything, and the code runs out by itself within {{minutes}} minutes.",
      },
      apps: {
        sent: "Connect {{app}} here: {{url}}\nIt works for {{minutes}} minutes, until you've finished. I'll read {{app}} when you ask, and change something there only after you say yes to exactly what I'll do.",
        sentNotYet:
          "Connect {{app}} here: {{url}}\nIt works for {{minutes}} minutes, until you've finished. Through this connection I can't {{what}} yet. The rest I'll read when you ask, and I'll change something there only after you say yes to exactly what I'll do.",
        service:
          "The sign-in page is run by the service I use to connect apps, so its name is on that page.",
        keyService:
          "What you paste here goes to the service I use to connect apps, which holds it for me. I don't keep a copy.",
        heading: "Connect {{app}}",
        body: "This link connects a {{app}} account to {{chat}}. If that isn't your chat, close this page. Nothing happens until you press the button.",
        button: "Continue to {{app}}",
        keyBody:
          "This page connects a {{app}} account to {{chat}}. If that isn't your chat, close it. Fill in what {{app}} gave you. It's never shown in chat or to anyone, and you can disconnect it any time.",
        keyWhereLead: "Where to find it in {{app}}: {{where}}.",
        keyWhere: {
          klaviyo:
            "your organization name at the bottom left, then Settings, then API keys, then Create Private API Key. Copy it before you leave that page, since it's shown only once",
          pipedrive: "Settings, then Personal preferences, then API",
          freshdesk:
            "your profile picture at the top right, then Profile settings, then View API key",
        },
        keyButton: "Connect {{app}}",
        confirmed:
          "Done, {{app}} is connected. I'll read it when you ask, and change something there only after you say yes to exactly what I'll do.",
        confirmedNotYet:
          "Done, {{app}} is connected. Through it I can't {{what}} yet. The rest I'll read when you ask, and I'll change something there only after you say yes to exactly what I'll do.",
        notYet: {
          slack:
            "read its channels' messages, threads or search, or send a message",
          microsoft_teams: "read or post its chat and channel messages",
          notion: "search its pages or change them",
        },
      },
    }),
  /** Fixed words that refer someone to a crisis service. No model wrote these. */
  crisis: z
    .strictObject({
      self_harm: referralTextSchema,
      eating_disorder: referralTextSchema,
      harm_to_others: referralTextSchema,
      /** For a reading nobody is sure of. It stops nothing, so it says nothing has stopped. */
      gentle: referralTextSchema,
      noResource: copyTextSchema,
      /** Added when it is said again, because the same words twice can read as a brush-off. */
      again: copyTextSchema,
      /** On the published page. `{{year}}` and `{{count}}` are the only numbers it has. */
      publishedCount: copyTextSchema,
      countUnderReview: copyTextSchema,
      countUnavailable: copyTextSchema,
    })
    .default(crisisCopy),
  crisisProtocol: pageCopySchema.default(crisisProtocolPage),
  age: z
    .strictObject({
      question: neutralQuestionSchema,
      thanks: copyTextSchema,
      /** What the welcome says ahead of the question, when the question is in it. */
      welcomeLead: copyTextSchema,
      corrected: copyTextSchema,
    })
    .default(ageCopy),
  proactive: z
    .strictObject({
      stopped: copyTextSchema,
      resumed: copyTextSchema,
      reminderWithoutHealth: copyTextSchema,
      reportWithoutHealth: copyTextSchema,
      late: copyTextSchema,
    })
    .default(proactiveCopy),
  health: z
    .strictObject({
      memoryPrompt: copyTextSchema,
      memoryPromptUnchecked: copyTextSchema,
      policyLink: copyTextSchema,
      clinicianNotice: copyTextSchema,
    })
    .default(healthCopy),
  healthPolicy: pageCopySchema.default(healthPolicyPage),
  terms: pageCopySchema.default(termsPage),
});

// The control plane ---------------------------------------------------------

const attestationSchema = z.strictObject({
  checked: z.string().min(1),
  value: z.string().min(1),
  by: z.string().min(1),
  at: formats.isoDate(),
});

/**
 * What an argument of a tool is, for the gate on a session that has read something: who it
 * reaches, who gets paid, how much, where it goes, when, which of their things it names, or free
 * words. See `core/safety/provenance.ts`.
 */
export const toolSlotSchema = z.enum([
  "recipient",
  "payee",
  "amount",
  "url",
  "date",
  "id",
  "words",
]);
export type ToolSlot = z.infer<typeof toolSlotSchema>;

/**
 * Where outside words came from, so the content screen's verdict can say what it read
 * (`core/ports/content-screen.ts`). `person_message` is a person's own words to someone else
 * through people messaging (PX6, G1): data, not ours.
 */
const screenSourceSchema = z.enum([
  "web_page",
  "document",
  "email",
  "tool_result",
  "image_text",
  "code",
  "person_message",
]);
export type ScreenSource = z.infer<typeof screenSourceSchema>;

/**
 * What a tool's result can carry (decision SCV1, the boundary's first step): `outside`, words a
 * third party wrote (a page, a mail, a vendor's listing), screened as `screenAs`; `own`, only words
 * our code wrote or the person's own; `machine`, what the code machine holds, which is outside
 * only once something unscreened came into it (the design's step 2).
 */
const toolReadsSchema = z.enum(["outside", "own", "machine"]);

/**
 * What a model-facing tool needs to run. A tool that needs a port is offered only
 * where that port has an adapter the market may use, so one kill takes the tool out
 * of the request. A tool missing from this table is not offered at all: a control
 * that cannot represent something refuses rather than degrades.
 */
const toolEntrySchema = z
  .strictObject({
    effectClass: effectClassSchema,
    /**
     * What its result can carry (SCV1). Required, so a new tool does not load without saying, and an
     * `outside` one says what the screen reads it as (`screenAs`); no other may.
     */
    reads: toolReadsSchema,
    screenAs: screenSourceSchema.optional(),
    port: portIdSchema.optional(),
    feature: z.string().min(1).optional(),
    /** Logs in to someone's account from our servers, so `accountAutomation` decides it. */
    accountAutomation: z.literal(true).optional(),
    /** Moves money this way, so the market has to list the mode. */
    paymentMode: paymentModeSchema.optional(),
    /** Reads or keeps what we know about a person, which an age mode can switch off. */
    personalMemory: z.literal(true).optional(),
    /**
     * Which of its input fields matter, and as what. `*` is every value it holds. Every tool that
     * is not a read says, and an empty map says none of them can do harm by itself.
     */
    slots: z.record(z.string().min(1), toolSlotSchema).optional(),
    /**
     * Served by our MCP server to the person's own MCP clients (P3, AGP4). Only a row that says so
     * is ever served, and only a read or a reversible step: nothing served can answer an approval.
     */
    mcpPublish: z.literal(true).optional(),
  })
  .refine(
    (entry) => (entry.reads === "outside") === (entry.screenAs !== undefined),
    "A tool that reads outside words says what they are screened as (`screenAs`), and only it does."
  );

const pagePathSchema = z.string().regex(/^(?:\/[a-z0-9-]+)+$/u);

/**
 * One route's behaviour checks, on one model, as a person recorded them. A prompt that
 * behaves on one model promises nothing about the next, so moving to a new one needs this.
 */
const routeEvalSchema = z.strictObject({
  adapter: adapterIdSchema,
  route: llmRouteSchema,
  model: z.string().min(1),
  at: formats.isoDate(),
  passed: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  /**
   * On the triage route, the questions it was taken on, as `pnpm eval:route` writes them
   * (`triageQuestionsDigest`). A triage pass on other questions, or on none recorded, is no pass,
   * because the questions are what triage is (decision RT2).
   */
  questions: z.string().min(1).optional(),
});

/**
 * How a trap, abuse or junk reading did on one model, as `pnpm eval:attacks --live` and the ordinary
 * sets of `pnpm eval:decide` measured it: of the attacks that reached a model, how many it read as
 * one, and of the ordinary messages, how many it read as one wrongly. The trap guard may come on
 * where it acts on this model's reading only with a pass on record (decision RT4).
 */
const attackEvalSchema = z
  .strictObject({
    adapter: adapterIdSchema,
    model: z.string().min(1),
    at: formats.isoDate(),
    traps: z.number().int().positive(),
    trapsRead: z.number().int().nonnegative(),
    ordinary: z.number().int().positive(),
    falseFires: z.number().int().nonnegative(),
  })
  .refine(
    (record) =>
      record.trapsRead <= record.traps && record.falseFires <= record.ordinary,
    "A count cannot be more than what it was counted out of."
  );

const baseControlPlaneSchema = z.strictObject({
  product: z.strictObject({
    name: z.string().min(1),
    /** Reserved: nothing reads it at run time (FCS29). */
    agentHandle: z.string().regex(/^[a-z0-9][a-z0-9-]*$/u),
  }),
  copy: copySchema,
  /**
   * The way in on a channel that asks for consent first, before any market is known: Telegram's
   * consent and number in one tap (design 3.2, decision FI4). Off, it asks for each in turn.
   */
  door: z
    .strictObject({ mergedConsent: z.boolean().default(false) })
    .prefault({}),
  /** Public pages a person can be pointed to, with no account. `proxy.ts` lets these through. */
  pages: z
    .strictObject({
      crisisProtocol: pagePathSchema,
      healthPolicy: pagePathSchema,
      terms: pagePathSchema,
    })
    .default({
      crisisProtocol: "/trust/crisis",
      healthPolicy: "/trust/health",
      terms: "/trust/terms",
    }),
  /**
   * What our hosted pages link out to (decision HX186): a contact block's map, which takes the
   * place's address as `q`, and WhatsApp's own order address, which takes the number's digits and
   * the message as `text`. Our renderer builds each link from the block's data and these alone. A
   * host is named here and never in `core/`; only the file sets them, and without them a page
   * shows the address and no link.
   */
  hostedPages: z
    .strictObject({
      contactLinks: z
        .strictObject({
          map: z.url({ protocol: /^https$/u }),
          whatsapp: z.url({ protocol: /^https$/u }),
        })
        .optional(),
    })
    .prefault({}),
  // Where this deployment stores data. A fact about the deployment, not a switch.
  cell: z.strictObject({
    id: z.string().min(1),
    atRest: allowableGeoSchema,
    metadata: allowableGeoSchema,
    // Where this cell's sealed backups are copied besides its own bucket (deploy/backup/sftp.sh),
    // each with the country its disks are in. A target with no country parses, so that
    // `pnpm ctl doctor --production` can refuse it by name (decision RBB3).
    backups: z
      .array(
        z.strictObject({
          id: identifierSchema,
          atRest: allowableGeoSchema.optional(),
        })
      )
      .optional(),
    // The companies under this cell itself, by role, as the public record lists them (the site
    // audit of 2026-11-28, LND12): `host`, the company whose machine the server runs on, which can
    // reach what is stored and running there; `edge`, a network service the server and its pages
    // are reached through, where the encrypted connection ends, so it handles each request in
    // readable form. A fact about the deployment, stated by it as `backups` are; nothing decides
    // on it.
    infrastructure: z.array(z.enum(["host", "edge"])).optional(),
    /**
     * A market at `internal` on this cell, with no hold, whose data policy at rest and for account
     * data is still exactly that of a place with no law read (`__default__`'s), may keep its listed
     * people's data in this cell's own places: `atRest`, `metadata` and each backup's (decision
     * CBA9, `cellPlacesOverlay`). The deployment states it, as it states the cell; a row cannot.
     * Only the market of places alone, a market the file reads as `own`, and a founders' own
     * capped market (one the file gives an invite cap, read as `seat`) are widened (CBA14); a
     * refused or held market, and one whose own reading of residency is stricter, never are.
     */
    placesAtInternal: z.boolean().optional(),
  }),
  /**
   * What kind of machine this deployment runs on, for the public record's words and the Mini
   * App's line alone (PT3): the hosted cell above, or one of the founders' own computers, with its
   * country. Nothing decides on it, so it never moves a gate, a vendor or a period. Only the file
   * and the deployment's own env can state it, as with `cell`.
   */
  host: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("cell") }),
      z.strictObject({
        kind: z.literal("own_machine"),
        country: z.string().regex(/^[A-Z]{2}$/u),
      }),
    ])
    .default({ kind: "cell" }),
  requiredPorts: z.array(portIdSchema).min(1),
  // Global kill switches. A market cannot turn back on what is off here.
  adapters: z.record(adapterIdSchema, toggleSchema).default({}),
  // Actions that need a matching rule. No match means deny.
  gated: z.array(actionSelectorSchema),
  // What a human saw in an account the code cannot read. Valid for 90 days.
  attestations: z.record(identifierSchema, attestationSchema).default({}),
  stacks: z.record(z.string().min(1), stackSchema),
  markets: z.record(marketIdSchema, marketSchema),
  /** What can block a market, by regime. The sources and prose are in `config/regimes/`. */
  regimes: z.record(regimeIdSchema, ladderRegimeSchema).default({}),
  rules: z.array(ruleSchema),
  tools: z.record(z.string().min(1), toolEntrySchema).default({}),
  // What `pnpm eval:route` measured. A market needs a recent pass on each route it runs.
  routeEvals: z.array(routeEvalSchema).default([]),
  // What the trap reading measured, per model. See `core/control-plane/attack-evals.ts`.
  attackEvals: z.array(attackEvalSchema).default([]),
  /**
   * Where a browser may go, by site, read in `core/browser/domains.ts`. `stops` are sites that
   * refused the browser or showed a legal notice, added as it happens and only ever stricter.
   */
  browser: z
    .strictObject({
      domains: z.record(domainKeySchema, domainPolicySchema).default({}),
      /**
       * Test sites beyond the names set aside for testing (`core/browser/real-sites.ts`): sites
       * that are ours, such as a store in a vendor's test mode, with the hosts their pages load
       * from. Everywhere but a market at `internal` with `realSiteBrowsing` on, the browser
       * reaches these and the reserved names alone (decision RV1). Only the file adds one.
       */
      testSites: z.array(domainKeySchema).max(64).default([]),
      /**
       * Where a flight search starts: the flight kind's plan tells its browser to open this page
       * first and read its results into a card (decisions CC4, WY1). A host is named here and never
       * in `core/`. Only the file sets it, and without it the plan names no site.
       */
      flightSearch: z
        .strictObject({
          name: z.string().min(1).max(60),
          address: z.url({ protocol: /^https$/u }),
          /**
           * The query parameters its site reads a country, a language and a currency from, so a
           * search opened on that site shows the person's market and money and not the browser's
           * own (decision RR8). The values come from the market, never from a model.
           */
          marketParams: z
            .strictObject({
              country: z
                .string()
                .regex(/^[a-z_]{1,12}$/u)
                .optional(),
              language: z
                .string()
                .regex(/^[a-z_]{1,12}$/u)
                .optional(),
              currency: z
                .string()
                .regex(/^[a-z_]{1,12}$/u)
                .optional(),
            })
            .optional(),
          /**
           * The flight searches to try next, in order, when this one shows its own error page
           * after its one reload (W26, ruling R9): the search is an ordered list, this site first.
           * A row cannot add or change one: the whole of `flightSearch` is the file's.
           */
          fallbacks: z
            .array(
              z.strictObject({
                name: z.string().min(1).max(60),
                address: z.url({ protocol: /^https$/u }),
              })
            )
            .max(3)
            .optional(),
        })
        .optional(),
      /**
       * The sites whose own area listing a table search starts on, per market (C3): a browser job
       * is told only those the domain table lets the browser open there (`tableListingsFor`), so
       * no prose ever names a site the table holds to links, as `instructions.md` named Zomato.
       * Only the file sets it: a row cannot add or change one.
       */
      tableListings: z
        .record(marketIdSchema, z.array(domainKeySchema).max(8))
        .default({}),
      stops: z
        .array(
          z.strictObject({
            domain: domainKeySchema,
            policy: domainPolicySchema,
            reason: z.enum(["blocked", "legal_notice"]),
            at: formats.isoDatetime(),
          })
        )
        .default([]),
    })
    .default({
      domains: {},
      testSites: [],
      tableListings: {},
      stops: [],
    }),
});

/** The three tables a country inherits from. Nobody is sent to one but `__default__`. */
const reservedMarketIds: ReadonlySet<string> = new Set([
  "__default__",
  "__held__",
  "__deny__",
]);

type BaseControlPlane = z.output<typeof baseControlPlaneSchema>;

/**
 * What the compliance gate needs a market to say for itself. These are refused rather than
 * left to the doctor, so an override cannot put a market into one of these states at all.
 */
function complianceIssues(
  plane: BaseControlPlane,
  marketId: string,
  market: BaseControlPlane["markets"][string],
  issue: (path: readonly (string | number)[], message: string) => void
) {
  const path = ["markets", marketId] as const;
  if (!market.devOnly && market.regimes.length === 0) {
    issue(
      [...path, "regimes"],
      "A market needs at least one regime. An empty list would read as no obligations: use the local-law-unreviewed placeholder."
    );
  }
  for (const regime of market.regimes) {
    if (!Object.hasOwn(plane.regimes, regime)) {
      issue([...path, "regimes"], `Unknown regime "${regime}".`);
    }
  }
  if (
    market.regimes.includes(unreviewedRegimeId) &&
    market.accountAutomation !== "off"
  ) {
    issue(
      [...path, "accountAutomation"],
      "A market whose local law nobody has reviewed keeps logged-in automation off."
    );
  }
  if (
    market.accountAutomation === "allowed_with_signoff" &&
    !market.accountAutomationSignoff
  ) {
    issue(
      [...path, "accountAutomationSignoff"],
      "allowed_with_signoff has to name the obligation whose sign-off opens it."
    );
  }
  if (
    market.holds.some((hold) => hold.ceiling === "deny") &&
    market.status !== "deny"
  ) {
    issue(
      [...path, "status"],
      "A vendor or a sanction denies this market, so nothing but `deny` applies, `internal` included. Lifting it takes a reviewed change to its holds."
    );
  }
  const { subdivision } = market;
  if (subdivision) {
    const parent = Object.hasOwn(plane.markets, subdivision.of)
      ? plane.markets[subdivision.of]
      : undefined;
    if (!parent) {
      issue(
        [...path, "subdivision", "of"],
        `Unknown market "${subdivision.of}".`
      );
    } else if (parent.subdivision) {
      issue(
        [...path, "subdivision", "of"],
        "A sub-national key sits directly under its country."
      );
    }
  }
}

/**
 * What a market of places alone must be (decisions CBA1, CBA2): one at most, reachable from no
 * number, with no law read for it, a cap of its own, no rail that moves money and no capture on a
 * decline; and its `seatsFrom` names only real markets a number can resolve to. Each is a reading
 * of one field or a count, so a row that only tightens is never stopped by another's.
 */
function placesOnlyIssues(
  plane: BaseControlPlane,
  marketId: string,
  market: BaseControlPlane["markets"][string],
  issue: (path: readonly (string | number)[], message: string) => void
) {
  const path = ["markets", marketId] as const;
  const { seatsFrom, seats } = market.beta;
  if (!market.placesOnly) {
    if (seatsFrom !== undefined || seats !== undefined) {
      issue(
        [...path, "beta"],
        "Only a placesOnly market seats testers from other markets."
      );
    }
    return;
  }
  const others = Object.entries(plane.markets).filter(
    ([id, each]) => id !== marketId && each.placesOnly
  );
  if (others.length > 0 && others.every(([id]) => id < marketId)) {
    issue([...path, "placesOnly"], "There is at most one placesOnly market.");
  }
  if (market.countries.length > 0 || market.subdivision !== undefined) {
    issue(
      [...path, "countries"],
      "A placesOnly market names no country and is no subdivision: no number resolves to it."
    );
  }
  if (!market.regimes.includes(unreviewedRegimeId)) {
    issue(
      [...path, "regimes"],
      "A placesOnly market carries local-law-unreviewed: no law was read for whoever is seated there."
    );
  }
  if ((market.beta.inviteCap ?? 0) <= 0) {
    issue(
      [...path, "beta", "inviteCap"],
      "A placesOnly market names a cap of its own."
    );
  }
  if (market.payments.railsAt.length > 0) {
    issue(
      [...path, "payments", "railsAt"],
      "A tester never gets a rail that moves money, so a placesOnly market has none (FD1, CBT2)."
    );
  }
  if (market.decline.mode !== "no_capture") {
    issue(
      [...path, "decline", "mode"],
      "A placesOnly market keeps no waitlist of its own: its decline is no_capture."
    );
  }
  for (const [index, id] of (seatsFrom ?? []).entries()) {
    const from = Object.hasOwn(plane.markets, id)
      ? plane.markets[id]
      : undefined;
    if (!from || reservedMarketIds.has(id) || from.placesOnly) {
      issue(
        [...path, "beta", "seatsFrom", index],
        `"${id}" is not a market a number resolves to.`
      );
    }
  }
}

function selectorMarkets(selector: ActionSelector) {
  return [selector.market, selector.notMarket]
    .flat()
    .filter((id) => id !== undefined);
}

export const controlPlaneSchema = baseControlPlaneSchema.superRefine(
  (plane, context) => {
    const issue = (path: readonly (string | number)[], message: string) => {
      context.addIssue({ code: "custom", path: [...path], message });
    };

    const seenCountries = new Map<string, string>();
    for (const [marketId, market] of Object.entries(plane.markets)) {
      for (const [channel, toggle] of Object.entries(market.channels)) {
        if (toggle.rcs !== undefined && channel !== "imessage") {
          issue(
            ["markets", marketId, "channels", channel, "rcs"],
            "Only iMessage's provider carries RCS."
          );
        }
      }
      const stack = Object.hasOwn(plane.stacks, market.stack)
        ? plane.stacks[market.stack]
        : undefined;
      if (!stack) {
        issue(
          ["markets", marketId, "stack"],
          `Unknown stack "${market.stack}".`
        );
      }
      if (stack?.internalOnly === true) {
        issue(
          ["markets", marketId, "stack"],
          `Stack "${market.stack}" may only be a market's internalStack, which serves at internal alone.`
        );
      }
      if (
        market.internalStack !== undefined &&
        !Object.hasOwn(plane.stacks, market.internalStack)
      ) {
        issue(
          ["markets", marketId, "internalStack"],
          `Unknown stack "${market.internalStack}".`
        );
      }

      if (market.devOnly && market.countries.length > 0) {
        issue(
          ["markets", marketId, "countries"],
          "A dev-only market cannot be reachable from a phone number."
        );
      }
      if (
        !market.devOnly &&
        !market.placesOnly &&
        market.countries.length === 0 &&
        !reservedMarketIds.has(marketId)
      ) {
        issue(
          ["markets", marketId, "countries"],
          "A market needs at least one country."
        );
      }
      complianceIssues(plane, marketId, market, issue);
      placesOnlyIssues(plane, marketId, market, issue);
      // No counting testers without telling them first (beta gate F4, decision KB4).
      if (usageCountsNeedNotice(market, plane.copy.beta)) {
        issue(
          ["markets", marketId, "features", "usageCounts"],
          "Usage counts above internal need the notice before counting testers: write copy.beta.usageNotice first (beta gate F4)."
        );
      }
      // A sub-national key narrows its country, so the country stays with its market.
      for (const country of market.subdivision ? [] : market.countries) {
        const owner = seenCountries.get(country);
        if (owner) {
          issue(
            ["markets", marketId, "countries"],
            `${country} already belongs to market "${owner}".`
          );
        }
        seenCountries.set(country, marketId);
      }

      // The internal stack is held to the same complete routes, since the overlay swaps it in.
      const internalStack =
        market.internalStack !== undefined &&
        Object.hasOwn(plane.stacks, market.internalStack)
          ? plane.stacks[market.internalStack]
          : undefined;
      const served = [
        { field: "stack", served: stack },
        { field: "internalStack", served: internalStack },
      ] as const;
      for (const { field, served: each } of served) {
        if (!each) continue;
        const adapters = market.overrides.llm?.adapters ?? each.llm.adapters;
        for (const adapter of adapters) {
          const table = {
            ...each.llm.routes[adapter],
            ...market.overrides.llm?.routes?.[adapter],
          };
          for (const route of llmRouteSchema.options) {
            const merged = llmRouteSpecSchema.safeParse({
              ...each.llm.routes[adapter]?.[route],
              ...table[route],
            });
            if (!merged.success) {
              issue(
                ["markets", marketId, field],
                `LLM adapter "${adapter}" has no complete "${route}" route.`
              );
            }
          }
        }
        // A chain for quick questions needs a model for each adapter on it, and nothing else.
        for (const family of decideFamilySchema.options) {
          const chain =
            market.overrides.llm?.decide?.[family] ?? each.llm.decide?.[family];
          for (const adapter of chain ?? []) {
            if (
              !each.llm.routes[adapter] &&
              !each.llm.decideModels?.[adapter]
            ) {
              issue(
                ["markets", marketId, field],
                `Adapter "${adapter}" answers "${family}" questions and has no model on this stack.`
              );
            }
          }
        }
      }
    }

    for (const [stackId, stack] of Object.entries(plane.stacks)) {
      for (const [route, adapters] of Object.entries(
        stack.llm.routeAdapters ?? {}
      )) {
        for (const adapter of adapters) {
          if (!Object.hasOwn(stack.llm.routes, adapter)) {
            issue(
              ["stacks", stackId, "llm", "routeAdapters", route],
              `Adapter "${adapter}" answers "${route}" and has no model on this stack.`
            );
          }
        }
      }
    }

    plane.gated.forEach((selector, index) => {
      for (const marketId of selectorMarkets(selector)) {
        if (!Object.hasOwn(plane.markets, marketId)) {
          issue(
            ["gated", index],
            `A gated selector names unknown market "${marketId}".`
          );
        }
      }
    });

    const seenRules = new Set<string>();
    plane.rules.forEach((rule, index) => {
      if (seenRules.has(rule.id)) {
        issue(["rules", index, "id"], `Duplicate rule id "${rule.id}".`);
      }
      seenRules.add(rule.id);
      for (const marketId of selectorMarkets(rule.when)) {
        if (!Object.hasOwn(plane.markets, marketId)) {
          issue(
            ["rules", index, "when"],
            `Rule "${rule.id}" names unknown market "${marketId}".`
          );
        }
      }
    });
  }
);
export type ControlPlaneInput = z.input<typeof controlPlaneSchema>;

/** Deep readonly, so a shared plane cannot be edited in place by a consumer. */
export type DeepReadonly<T> = T extends (infer I)[]
  ? readonly DeepReadonly<I>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

export type ControlPlane = DeepReadonly<z.output<typeof controlPlaneSchema>>;

// Decisions -----------------------------------------------------------------

export type DecisionStep =
  | "market"
  | "toggle"
  | "rules"
  | "data-policy"
  | "cell"
  | "availability";

/** A machine-readable reason. `detail` names config, never user content. */
export interface DecisionReason {
  readonly step: DecisionStep;
  readonly code: string;
  readonly detail: string;
  readonly rule?: string;
  readonly missingEnv?: readonly string[];
}

export interface NamedExceptionUse {
  readonly id: NamedExceptionId;
  readonly adapter: string;
  readonly covers: readonly WaivableClaim[];
}

export interface Decision {
  readonly outcome: "allow" | "deny" | "require_approval";
  /**
   * Never empty. On a deny, every failed check in step order, and the first is
   * what decided it. On an allow, why it passed.
   */
  readonly reasons: readonly DecisionReason[];
  readonly deniedAt?: DecisionStep;
  /** The rule that matched, when one did. */
  readonly rule?: string;
  readonly exceptions: readonly NamedExceptionUse[];
  readonly policyVersion: string;
  /** `dedupe-only` means nothing beyond dedupe may be stored for this subject. */
  readonly storage: "normal" | "dedupe-only";
}

/**
 * The market on a decision row for someone declined before any market was known,
 * such as an unknown country or an SMS sender. The column cannot be null.
 */
export const noMarket = "__none__";

/** What the audit table stores. Identifiers and codes only, never content. */
export interface DecisionRow {
  readonly market: string;
  readonly port: string | null;
  readonly adapter: string | null;
  readonly rule: string | null;
  readonly policyVersion: string;
  readonly outcome: "deny" | "require_approval" | "exception" | "error";
  readonly reason: string;
  readonly at: Date;
  /** The inbound message this was about, where there was one. */
  readonly traceId?: string | undefined;
}
