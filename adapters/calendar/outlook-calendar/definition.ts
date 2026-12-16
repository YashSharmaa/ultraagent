import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOutlookCalendarPort } from "./port";

/**
 * Outlook calendar on the person's own Microsoft account, through Microsoft Graph and our own
 * client. What it reads is the person's own data, and nothing read is kept here. Off unless a
 * market turns on `outlookConnector`.
 */
export const outlookCalendarDefinition: AdapterFor<"calendar"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
  create: createOutlookCalendarPort,
  handling: {
    adapterId: "outlook-calendar",
    port: "calendar",
    vendor: {
      kind: "third-party",
      name: "Microsoft",
      legalEntity: "Microsoft Corporation",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The person's own account. We read on demand and keep nothing here.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-08",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: { outlookConnector: {} },
    evidence: [
      {
        claim:
          "An event created with a transactionId is made once however often the call is retried",
        url: "https://learn.microsoft.com/en-us/graph/api/user-post-events",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});

/**
 * Outlook calendar on an account the person connected through the app-connection service, while our
 * own Microsoft app is not registered here (OLK1, OLK2): the same adapter and the same Graph
 * requests, each carried by the gate's relay through that service on their account, never with a
 * token of ours. It has no wire of its own (its own fetch refuses everything), so its data
 * handling is the connection service's own, copied from `adapters/apps/composio/definition.ts` and
 * held equal to it by `tests/compose/outlook-relay.test.ts`: the service keeps each request and
 * answer in its logs, a year by default, so only the founders' testing at `internal` may use it.
 * Off unless a market turns on both `outlookConnector` and `outlookThroughApps`.
 */
export const outlookCalendarRelayDefinition: AdapterFor<"calendar"> =
  defineAdapter({
    probe: noFreeProbe.relayed,
    requiredEnv: [],
    // The same code as `outlook-calendar`, in its folder, with a declaration of its own.
    family: "outlook-calendar",
    relayedThrough: "composio",
    create: (deps) =>
      createOutlookCalendarPort({
        ...deps,
        // Every request goes through the relay; nothing of this adapter's own reaches the network.
        fetch: () =>
          Promise.reject(
            new TypeError(
              "This adapter reaches Outlook only through its relay."
            )
          ),
      }),
    handling: {
      adapterId: "outlook-calendar-relay",
      port: "calendar",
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
      features: { outlookConnector: {}, outlookThroughApps: {} },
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
