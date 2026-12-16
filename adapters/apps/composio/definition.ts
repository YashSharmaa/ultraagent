import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { appCallPricing } from "./prices";
import { createComposioAppsPort } from "./port";
import { composioBase } from "./wire";

/**
 * A person's other apps through Composio's catalogue (apps plan 3.2; rulings CMB1a, CMB3, CMB5, CMB9,
 * CMB10). Composio holds each app's sign-in, encrypted, and passes each request on; we keep no
 * token. Every call names our opaque owner ref, never a number, an address or our own id, and the
 * one account it may use.
 *
 * Zero retention (CMB1a): for everyone but the two founders at status `internal`, a call is sent
 * only while the proof in `proof.ts` holds, and never through Composio's shared one-tap sign-in,
 * which its zero retention covers only on Enterprise. At `internal`, on the founders' own test
 * accounts, calls run without the proof, shared sign-ins included, and Composio keeps the request
 * and response of each one in its logs, a year by default. Zero retention is not declared active
 * here (the free plan has none at all), so `activeForUs` is false: a market that needs
 * zero retention denies this adapter by itself (`policy.zdr_not_active`), and the proof cannot
 * pass until a paid plan with zero retention is on and a no-content log has been recorded.
 *
 * Firewall hooks (CMB9) are built and off: they need a paid plan ("Firewall hooks require a paid
 * plan.", seen live 2026-11-21), and they are never in place of our own approval or our own screen.
 * What the hooks' classifier sees is payload, and how long it is kept is not stated.
 */
export const composioAppsDefinition: AdapterFor<"apps"> = defineAdapter({
  requiredEnv: ["COMPOSIO_API_KEY"],
  // A second project with zero retention off, used only for the proof's control call.
  optionalEnv: ["COMPOSIO_CONTROL_API_KEY"],
  create: createComposioAppsPort,
  pricing: appCallPricing,
  // OLK4: a 401, 402 or 403 on the relay route refuses the relay alone (`apps.proxy_refused`,
  // `apps.plan_limit`), never our key, so it opens no account incident for the whole catalogue.
  routeOnlyRefusals: (url) =>
    /^\/api\/v3\.1\/tool_router\/session\/[^/]+\/proxy_execute$/u.test(
      url.pathname
    ),
  probe: {
    kind: "status-call",
    proves: ["COMPOSIO_API_KEY"],
    // A list of one auth config: free, and nobody's data (apps plan 3.2).
    request: (env) => ({
      url: `${composioBase}/auth_configs?limit=1`,
      headers: { "x-api-key": env.COMPOSIO_API_KEY ?? "" },
    }),
  },
  handling: {
    adapterId: "composio",
    port: "apps",
    vendor: {
      kind: "third-party",
      name: "Composio",
      legalEntity: "Sampark Inc, doing business as Composio",
      parentJurisdiction: "US",
      // A receipt names no company since LPX3: a service in the middle is "a service provider" there
      // with its period, never by name (CMB4; B2BM1 retired the `receiptAs` this carried).
    },
    // No region is stated anywhere Composio publishes, so each place is GLOBAL (it may be
    // anywhere), as Attio's and GitHub's are, never a region; who may read it is unknown, which a
    // market with a minimum enforcement refuses (decision CML10).
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Holds each sign-in, encrypted (AES-256-GCM, its token custody page); no storage region is stated. At status internal it also keeps each call's request and response in its logs, a year by default.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
      contractRef:
        "composio.dev/terms section 9, effective 2026-10-17: Payload Data is not used to develop, train or improve AI or ML models; Execution Metadata may be used to train ML models after it is de-identified",
    },
    retention: {
      defaultContentDays: 365,
      zdr: {
        available: true,
        // Not active here: the free plan offers none, and a deployment with it on a paid plan
        // records that itself; and at `internal` calls run without the proof by design (CMB1a).
        activeForUs: false,
        carveOuts: [
          "status internal: the founders' own test calls run without the proof, and the request and response are kept in the logs, a year by default",
          "shared one-tap sign-ins outside Enterprise",
          "Instant tools",
          "triggers",
          "the sandbox (Workbench and remote Bash)",
          "files staged up to 24 hours",
          "the tool search query cache",
          "audit logs and telemetry, which may include error text an app sends back",
          "Firewall hooks' classifier: how long what it sees is kept is not stated",
        ],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://composio.dev/legal/dpa",
      signed: false,
      transferMechanisms: ["SCC", "UK-Addendum"],
    },
    subProcessors: {
      listUrl: "https://trust.composio.dev/subprocessors",
      noticeDays: null,
      lastReviewed: "2026-11-21",
    },
    // Its DPA of 2026-10-17 and its pages name no storage region, so what it holds is somewhere
    // unstated, which no launch market allows at rest. Only the founders' own testing at
    // `internal` may use it so (the engine applies this nowhere else), until it states a region
    // (CMB1a, decision CML10).
    namedExceptions: [
      {
        id: "founders-test",
        covers: ["atRest"],
        note: "Holds each connected app's sign-in, and at status internal each call's request and response for a year by default, in a region it does not state. Our own testing only.",
      },
    ],
    features: { appCatalogue: {} },
    evidence: [
      {
        claim:
          "Sampark Inc, doing business as Composio, is the contracting entity; section 9: Payload Data is not used to train models, and de-identified Execution Metadata may be",
        url: "https://composio.dev/terms",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "ZDR is per project, is not available on the Hobby plan, and covers Composio Managed apps only on Enterprise; Instant tools, triggers, the sandbox, staged files and tool search are outside it",
        url: "https://docs.composio.dev/docs/security/zero-data-retention",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Without ZDR, request and response logs are kept for up to a year",
        url: "https://docs.composio.dev/docs/security/data-retention",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Seen live: a session readback echoes every default as sent; an unknown key on session create is refused (10400); a session pinned to an account another owner holds is refused (4306); a tool outside the session's list is refused (4310); hooks are refused on the free plan (4300); a tool log holds the request payload and response body under data",
        url: "https://backend.composio.dev/api/v3.1/tool_router/session",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Every tool carries readOnlyHint, createHint, updateHint or destructiveHint, assigned on a best-effort basis",
        url: "https://docs.composio.dev/docs/governance/tool-hints",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Per-call prices: own-app or key calls 0.0003 USD after 100K free, managed groups 0.002, 0.01 and 0.0005, ZDR add-on 0.0001",
        url: "https://composio.dev/pricing/platform",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "A session's proxy execute route (POST /tool_router/session/{id}/proxy_execute) calls an app's own API on the session's connected account, with Composio adding the sign-in; it takes toolkit_slug, endpoint, method, body and parameters (header or query), sends each call exactly once, answers result_type, status, data, headers and, for a file, binary_data, and refuses a session with a tool list or hint filter (403 ToolRouterV2_ProxyExecutionDisabled); an endpoint must be on the connected account's own domain",
        url: "https://docs.composio.dev/docs/proxy-execute",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
      {
        claim:
          "The session proxy route accepts a project key with Session tool execution or Proxy execute (Legacy), and a full-access key covers both",
        url: "https://docs.composio.dev/docs/proxy-execute",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
      {
        claim:
          "In a ZDR project Composio does not store payloads for Proxy Execute requests; Composio Managed apps are covered only on Enterprise, and proxy execute binary responses are staged files kept up to 24 hours",
        url: "https://docs.composio.dev/docs/security/zero-data-retention",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
      {
        claim:
          "Proxy execute: 1K / month on Hobby and on Pro (29 USD a month), counting toward the 100K tool calls, then 0.0002 USD per call; billed as one tool call at the base rate plus the proxy add-on, the managed rate replacing the base rate on Composio-managed apps",
        url: "https://composio.dev/pricing/platform",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
    ],
    reviewBy: "2027-02-19",
  },
});
