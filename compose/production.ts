/**
 * The composition this deployment actually runs on. One per process: it holds the
 * adapter instances and the cached control plane, so everything shares them.
 * Creating it reads nothing. The first call loads the control plane.
 */
import { accountAlarm, alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import { costs } from "@config/costs";
import { featureOnIn, ownEntry, railsOpenIn } from "@core/control-plane/decide";
import { auditEndsAt } from "@core/rights/retention";
import { populationOf } from "@core/telemetry/population";
import { failureTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import {
  insertControlPlaneDecisions,
  listControlPlaneOverrides,
} from "@db/services/control-plane";
import {
  listSignoffs,
  openVendorAccountIncident,
} from "@db/services/compliance";
import { readConversationActivity } from "@db/services/messaging";
import { recordPromptSet } from "@db/services/registry";
import { readRegistryRows } from "@db/services/registry-read";
import { knownSessionDigests } from "@db/services/session-words";
import { DbPaymentBook } from "@db/services/pay-mandates";
import { DbTravelBookings } from "@db/services/bookings";
import { travelPartners } from "@config/settings";
import { createTravelDesk } from "@core/travel-partners/lifecycle";
import { travelPartnersSchema } from "@core/travel-partners/settings";
import type { Ctl } from "@core/ports/common";
import type { AccountFailureKind } from "@core/ports/llm";
import { applyUsage } from "@db/services/usage";
import { confirmedOperatorAddresses, statusQueries } from "@db/services/status";
import { accountAlarmClaims, alertQueries } from "@db/services/alerts";
import { anchorStanding } from "@db/services/audit/checkpoint";
import { ledgerQueries } from "@db/services/audit/jobs";
import { rotatingRef, readAuditKeyring } from "@db/services/audit/keys";
import { newestVerify } from "@db/services/audit/verify";
import {
  appendAuditEvent,
  scheduleSubjectKeyDestruction,
} from "@db/services/audit/ledger";
import { readSpendWindow, recordCost } from "@db/services/cost";
import { createQuotaLedger } from "@db/services/quota-ledger";
import {
  markMemoryEnds,
  noteAlive,
  noteStopped,
  readDatabase,
  readLoad,
  readQueue,
  recordBoot,
} from "@db/services/resources";
import { browserPodDefinition } from "@adapters/browser/browser-pod/definition";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import {
  recordDeliveredMessages,
  recordMessageSources,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";
import { deploymentEnvIssues } from "@shared/environment/deployment";
import { checkControlPlaneAtBoot } from "./boot";
import {
  egressFetch,
  egressSocket,
  helperEgress,
  keepConnectionsOpen,
  pinnedEgress,
} from "./egress";
import { probeFlowRoute } from "./flow-route";
import { operatorAccountAlarm } from "./account-alarm";
import { createAlertJobs } from "./alerts";
import { createComputeSampler } from "./gated-ports/compute";
import { createLedgerJobs } from "./ledger-jobs";
import { createUsageMeter } from "./usage";
import { closedListsFor, createObservabilityJobs } from "./observability";
import {
  createMemoryEndMarker,
  instanceCodeOf,
  startClusterSampler,
  startResourceSampler,
} from "./resources";
import type { ServiceClass } from "./resources";
import { createStatusJobs, signupProbe } from "./status";
import { adapterRegistry } from "./registry";
import { afterSaleEnvNames, parcelsFor, storeOrdersFor } from "./after-sale";
import { createComposition } from "./stack";
import {
  clearingLimitsOfSettings,
  createVendorItemJobs,
  elevenlabsForgetters,
  vendorItemQueries,
  vendorItemSink,
} from "./vendor-items";
import {
  agentCommerceSchemes,
  composePaymentDesk,
  paymentCrypto,
  sharedTokenCountries,
  sharedTokenEnvNames,
  withPaymentSwitches,
} from "./pay-mandates";
import { readAgentIdentity } from "./agent-identity";
import { fetchClientDocument } from "@core/agent-protocols/oauth";

export type { SessionEnder } from "./retention-schedule";
export { mcpCatalogOf, mcpEndpointOf } from "./mcp-servers";

const production = isProductionEnvironment();

const { identity: agentIdentityKey, issues: agentIdentityIssues } =
  readAgentIdentity(readEnvironmentVariable, production);
if (agentIdentityIssues.length > 0) {
  console.error("[agent-card] signing_key_unreadable");
}

/** The key our agent card is signed with, or nothing where this process holds none (P2). */
export function agentIdentity() {
  return agentIdentityKey;
}

/** The way out for reading an MCP client's metadata document: its name resolved once, pinned. */
const clientDocumentEgress = pinnedEgress({
  production,
  traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
  fetch,
});

/**
 * An MCP client's metadata document, read from its id (P3, AGB-p3-3): a public address only, no
 * redirect, no cookie, within the size and time the settings give.
 */
export function readClientDocument(
  clientId: string,
  limits: { readonly maxBytes: number; readonly timeoutMs: number },
  signal: AbortSignal
) {
  return fetchClientDocument(clientDocumentEgress, clientId, limits, signal);
}

keepConnectionsOpen(
  new Map(
    adapterRegistry.flatMap(({ keepsIdleConnection }) =>
      keepsIdleConnection
        ? [[keepsIdleConnection.origin, keepsIdleConnection.ms] as const]
        : []
    )
  )
);

const { keyring, issues: auditKeyIssues } = readAuditKeyring(
  readEnvironmentVariable,
  production
);

/** The ledger's keys, for what a person's own export and receipt are read or signed with. */
export function ledgerKeyring() {
  return keyring;
}

/**
 * The payment desk for one call (PY-3, decision R2X8): the processors this market may charge
 * through now, each call pinned and decided by the gate, the database book, and the ledger's own
 * Ed25519 key for the signed records. Undefined where this process cannot sign, so nothing is paid
 * without its record. The desk answers "off" until `payments.enabled` in `config/settings.ts`, and
 * each tool that reaches it is behind `features.paymentRails`, off everywhere (BK13).
 */
export async function paymentDeskFor(
  stack: Pick<
    ReturnType<typeof productionComposition.stackFor>,
    "mandatePayments"
  >,
  ctl: Ctl
) {
  // The market's own switch, read here and not only by each tool's row, so no other way in can
  // build a desk where real money is off (PY-3, BK13; decision WTP6).
  // At a status the founders named, too: rails turned on at internal stay shut at beta (finding 86).
  // Its country's switch is read too (finding 105).
  const plane = productionComposition.source.latest?.plane;
  if (!plane || !railsOpenIn(plane, ctl.market)) return undefined;
  const crypto = deskCrypto();
  if (crypto === undefined) return undefined;
  return composePaymentDesk({
    book: new DbPaymentBook(db),
    providers: await stack.mandatePayments(ctl),
    crypto,
    now: Date.now,
  });
}

/** The desk's cryptography under the ledger's key, or none where this process cannot sign. */
function deskCrypto() {
  const signingKey = keyring?.signingKey;
  const verifyKey = keyring?.verifyKey;
  const keyId = keyring?.keyId;
  if (!signingKey || !verifyKey || keyId === undefined) return undefined;
  return paymentCrypto({
    signingKey,
    verifyKeys: new Map([[keyId, verifyKey]]),
    keyId,
  });
}

/**
 * What signs and checks a mandate page's link (P6, AGB-p6-p7-3): the desk's own key, under a text
 * of its own (`mandate-page-v1`), so a link can never pass for a record. None where nothing signs.
 */
export function mandatePageCrypto() {
  return deskCrypto();
}

/**
 * A market's feature as it is running now, overrides and all; unknown is off, and so is every
 * feature before this process has read the plane, never the file's value (control-plane-10).
 */
function marketFeatureOn(market: string, feature: string) {
  const plane = productionComposition.source.latest?.plane;
  // Its country's switch off turns it off in a sub-national key too (finding 105).
  return plane !== undefined && featureOnIn(plane, market, feature);
}

/** A partner's travel orders, their handles sealed under the deployment's key (BT item 3). */
export async function travelBookingsBook() {
  // Read only when a desk is built: `@shared/environment` validates everything on import (above).
  const secrets = await import("@db/services/installation-secrets");
  const { secretEncryptionKey } = await secrets.getInstallationSecrets();
  return new DbTravelBookings(db, secretEncryptionKey);
}

/**
 * The travel desk for one call (BT item 2; decision WTP2): the partners this market's chains let
 * through now, each call pinned and decided by the gate (R2X4), the database book, and the
 * switches in `config/settings.ts`. Undefined while the desk is off there, as it ships. Paying a
 * fare from our balance needs the market's `bookingFromBalance` as well (BK4, off everywhere).
 * Without a stack it is the desk the hold sweep needs, which reaches no partner.
 */
export async function travelDeskFor(
  input: {
    readonly stack?: Pick<
      ReturnType<typeof productionComposition.stackFor>,
      "travelPartners"
    >;
    readonly ctl?: Ctl;
  } = {}
) {
  const settings = travelPartnersSchema.parse(travelPartners);
  if (!settings.enabled) return undefined;
  const partners =
    input.stack && input.ctl
      ? await input.stack.travelPartners(input.ctl)
      : { flights: [], stays: [] };
  const fromBalance =
    input.ctl !== undefined &&
    marketFeatureOn(input.ctl.market, "bookingFromBalance");
  const desk = createTravelDesk({
    flights: partners.flights,
    stays: partners.stays,
    bookings: await travelBookingsBook(),
    settings: {
      ...settings,
      payFromBalance: settings.payFromBalance && fromBalance,
    },
    now: Date.now,
    newId: () => crypto.randomUUID(),
  });
  return { desk, partners };
}

/**
 * The purchase follow-up ports for a market (field round 2, C3, decision AST5): its parcel chain
 * and the store interfaces it may use, each adapter with only its own variables and the egress
 * path. Only what `afterSale.on` in `config/settings.ts` switches on serves, which ships as the
 * courier's own link alone. Until PU-3 puts `parcels` and `store-orders` on the gated stack.
 */
export function afterSalePortsFor(market: string) {
  const deps = {
    env: Object.fromEntries(
      afterSaleEnvNames().map((name) => [name, readEnvironmentVariable(name)])
    ),
    fetch: egressFetch({
      production,
      traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
      fetch,
    }),
    now: Date.now,
    routeFor: () => {
      throw new Error("A follow-up adapter has no model route.");
    },
  };
  return {
    parcels: parcelsFor(market, deps),
    storeOrders: storeOrdersFor(market, deps),
  };
}

/**
 * Stripe's shared payment tokens for one market (P6; AGP9, AGB-p6-p7-4), for the desk's
 * `issueSharedToken`: only where the market's rails are open at its status and `agentCheckout` is
 * on, only in a country the adapter's data policy names, with its own variables read through the
 * payment switches (so a live key reads as unset while its switch is off) and the egress path.
 */
export function sharedTokenSchemeFor(market: string) {
  const plane = productionComposition.source.latest?.plane;
  const entry =
    plane === undefined ? undefined : ownEntry(plane.markets, market);
  const allowed = sharedTokenCountries();
  if (
    plane === undefined ||
    entry === undefined ||
    !railsOpenIn(plane, market) ||
    !featureOnIn(plane, market, "agentCheckout") ||
    entry.countries.length === 0 ||
    !entry.countries.every((country) => allowed.has(country))
  ) {
    return undefined;
  }
  const read = withPaymentSwitches(readEnvironmentVariable);
  return agentCommerceSchemes({
    env: Object.fromEntries(
      sharedTokenEnvNames().map((name) => [name, read(name)])
    ),
    fetch: egressFetch({
      production,
      traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
      fetch,
    }),
    now: Date.now,
    routeFor: () => {
      throw new Error("A payment scheme has no model route.");
    },
  }).get("stripe-shared-tokens");
}

/** Long enough that a flood of failing calls asks the database once in a while. */
const accountCheckEveryMs = 60_000;
const accountChecked = new Map<string, number>();

/**
 * The vendor account alarm (decisions BAL1 to BAL6, RAP1 to RAP4): one mail to
 * `accountAlarm.mailTo` when a vendor says our own account is out of credit, or refuses our key or
 * our calls, and one when it answers again, each claimed in the database so every process sends it
 * once. Empty, it sends nothing. Never a chat.
 */
const accountAlarmOfProcess = operatorAccountAlarm({
  mailTo: accountAlarm.mailTo,
  quietMinutes: accountAlarm.quietMinutes,
  claims: accountAlarmClaims(db),
  registry: adapterRegistry,
  plane: () => productionComposition.source.latest?.plane,
  mail: () => productionComposition.statusMail(),
  productName: controlPlane.product.name,
  now: Date.now,
  log: (line) => {
    console.error(line);
  },
});

/**
 * A vendor says this account has nothing left, so every model on it is down, and nobody finds out
 * by waiting. It goes on the incident list and on the ledger at once, and `pnpm ctl doctor` fails
 * until someone closes it. The operator hears by the account alarm's one mail, where the settings
 * name an address (BAL1), and never in a chat.
 */
function tellOperatorsOfAccount(
  adapter: string,
  market: string,
  kind?: AccountFailureKind,
  host?: string
) {
  accountAlarmOfProcess.failed(adapter, kind, host);
  const now = Date.now();
  const last = accountChecked.get(adapter);
  if (last !== undefined && now - last < accountCheckEveryMs) return;
  accountChecked.set(adapter, now);
  void openVendorAccountIncident(db, {
    adapter,
    market,
    noticedAt: new Date(now),
  })
    .then(async (id) => {
      if (!id) return undefined;
      console.error(`vendor account: ${adapter} has refused this account`);
      await appendAuditEvent(
        db,
        {
          type: "incident.opened",
          actor: { kind: "system" },
          adapter,
          reasonCode: "vendor_account",
          target: { kind: "incident", id },
        },
        { keyring, now: Date.now }
      );
      return undefined;
    })
    .catch(() => {
      console.error("vendor account: could not record it");
    });
}

/**
 * What an adapter made at a vendor that keeps it, recorded by the vendor's id as it comes back so
 * the clearing job deletes it there (decision DVC1). A failed write says so in a fixed line, never
 * an id (F54: a console line is codes).
 */
const madeAtVendor = vendorItemSink({
  record: vendorItemQueries(db).record,
  onError: () => {
    console.error("[vendor items] could not record an item");
  },
});

/** The agent layer's way in. */
export const productionComposition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production,
  fetch: egressFetch({
    production,
    traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
    fetch,
  }),
  // A test lane's helper jobs through its relay, so its guard asks the vendor real people's reads
  // are screened by while its other calls stay on its fakes (decisions LHG1, LHG2). Production
  // ignores it, as it ignores the trace proxy.
  helperFetch: helperEgress({
    production,
    helperProxy: readEnvironmentVariable("EGRESS_HELPER_PROXY"),
    fetch,
  }),
  pinnedEgress: pinnedEgress({
    production,
    traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
    fetch,
  }),
  // A vendor's socket, the speech model's (FI8), the same way out as fetch.
  openSocket: egressSocket({
    production,
    traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
  }),
  conversationActivity: (conversation) =>
    readConversationActivity(db, {
      channel: conversation.channel,
      providerConversationId: conversation.conversationId,
      now: Date.now(),
    }),
  readDbOverrides: () => listControlPlaneOverrides(db),
  readSignoffs: () => listSignoffs(db, keyring),
  // The prompt registry's rows, read every 5 s off the hot path, and each version set it serves.
  readRegistryRows: () => readRegistryRows(db),
  recordPromptSet: (set, members) => recordPromptSet(db, set, members),
  // The ledger at the model's door, read on each session's call for its own conversation (PRG246,
  // PRG257, PRG261).
  knownSessionWords: (digests, conversationId) =>
    knownSessionDigests(db, { conversationId, digests }),
  onAccountFailure: (adapter, market, kind, host) => {
    tellOperatorsOfAccount(adapter, market, kind, host);
  },
  onAccountAnswered: (adapter, sentAt, host) => {
    accountAlarmOfProcess.answered(adapter, sentAt, host);
  },
  // A person's browser time, open to close, for their own usage counts (OV8). The meter writes
  // only where the market's `usageCounts` is on.
  onBrowserClosed: ({ subject, market, ms }) => {
    usageMeter.note({
      subject,
      market,
      event: { type: "browser", at: Date.now(), ms },
    });
  },
  decisionSink: (rows) => insertControlPlaneDecisions(db, rows),
  onRecordError: () => {
    // The message can name internals, and rows must not hold up a user's turn.
    console.error("control plane: could not write decision rows");
  },
  ledgerWriter: {
    append: async (event) => {
      await appendAuditEvent(db, event, {
        keyring,
        now: Date.now,
        endsAt: (market, at, tierEnd) =>
          auditEndsAt(
            market === undefined
              ? undefined
              : ownEntry(controlPlane.markets, market)?.retention,
            at,
            tierEnd
          ),
      });
    },
    afterPurchase: () => {
      void ledgerJobs.checkpoint().catch((cause: unknown) => {
        console.error(
          `[audit] checkpoint after a purchase: ${failureTagOf(cause)}`
        );
      });
    },
    forgetSubject: async (subject, at) => {
      await scheduleSubjectKeyDestruction(db, {
        subjectHash: subject,
        destroyAt: at,
      });
    },
    traceRef: (kind, value) =>
      keyring ? rotatingRef(keyring, kind, value, Date.now()) : undefined,
  },
  vendorItems: madeAtVendor,
  // One account's Gmail minute kept with every process of the server (GQS1, GQS6): an outage of
  // the store is said once each way, with no account named.
  quotaLedger: createQuotaLedger(db, {
    onOutage: (state) => {
      if (state === "down") {
        console.error(
          "[quota] the shared store did not answer: background reads wait, a person's own goes on this process's own record"
        );
        return;
      }
      console.error("[quota] the shared store answers again");
    },
  }),
  telemetrySink: {
    writeSpans: (spans) => writeSpans(db, spans),
    writeMetrics: (points) => writeMetricPoints(db, points),
  },
  // A row whose trace carried no population is read here, where INTERNAL_SUBJECTS and each
  // market's standing are known, rather than counted as a tester's (OV26).
  writeCost: (row) =>
    recordCost(db, row, {
      populationOf: async (subject, market) => {
        const { plane } = await productionComposition.source.effective();
        return populationOf({
          subject,
          standing: ownEntry(plane.markets, market)?.status,
          internal: productionComposition.internalSubjects().hashes,
        });
      },
    }),
  readSpend: (input) => readSpendWindow(db, input),
  writeDelivered: (rows) => recordDeliveredMessages(db, rows),
  writeSources: (rows) => recordMessageSources(db, rows),
});

/**
 * The usage meter (OV8, built by OB-A in `compose/usage.ts`): counts per identity at the existing
 * chokepoints, written only where the market's effective `features.usageCounts` is on, which is
 * off in `launchFeatures` and on for the founders at `internal` (FD1). Deny by default: a market
 * that does not list it, or a plane that cannot be read, writes nothing.
 */
export const usageMeter = createUsageMeter({
  telemetry: productionComposition.telemetry,
  countsIn: async (market) => {
    const { plane } = await productionComposition.world();
    const entry = ownEntry(plane.markets, market);
    return (
      entry !== undefined && ownEntry(entry.features, "usageCounts") === true
    );
  },
  write: async (rows) => {
    await applyUsage(db, rows);
  },
  onError: () => {
    console.error("[usage] usage rows could not be written");
  },
});

/** This replica's own measuring, once it has started (see `startServiceMonitoring`). */
let monitoring: Promise<{ readonly stopped: () => Promise<void> }> | undefined;

declare global {
  /** Every copy of this module's buffers. See below. */
  var flushEveryComposition: (() => Promise<void>) | undefined;
}

/**
 * A built server loads this module more than once, for its routes and for the framework's own
 * instrumentation, and each copy holds its own buffers. So each adds itself on the process,
 * and whichever one hears a stop writes out everything still held by any of them.
 */
const flushEarlierCopies = globalThis.flushEveryComposition;
globalThis.flushEveryComposition = async () => {
  await Promise.allSettled([
    flushEarlierCopies?.(),
    productionComposition.flushObservability(),
    usageMeter.flush(),
    // Heard only on the way out: the boot row says this stop was clean (OV28).
    monitoring?.then((running) => running.stopped()),
  ]);
};

export async function flushObservabilityEverywhere() {
  await globalThis.flushEveryComposition?.();
}

/**
 * The telemetry's own jobs (observability plan 3.2 to 3.8): the minute rollup, the nightly merge
 * past 35 days with its drift checks, and the KPI fold, each checking every code against the
 * closed lists built here from the file's plane, the tools and the registry (OV19).
 * See `agent/schedules/telemetry-rollups.ts` and `agent/schedules/usage-fold.ts`.
 */
export const observabilityJobs = createObservabilityJobs({
  database: db,
  telemetry: productionComposition.telemetry,
  lists: closedListsFor({
    plane: controlPlane,
    registry: adapterRegistry,
    running: () => productionComposition.source.latest?.plane,
  }),
  now: Date.now,
});

/** The hourly checkpoint, the nightly verify and the retention job. See `agent/schedules`. */
/**
 * Deleting what we made at ElevenLabs within a day, by each item's own id, and never anything else
 * in the account (decisions DVC1 to DVC3; `agent/schedules/vendor-items.ts`). It goes out the same
 * way every adapter's calls do.
 */
export const vendorItemJobs = createVendorItemJobs({
  queries: vendorItemQueries(db),
  forgetters: {
    elevenlabs: elevenlabsForgetters({
      readEnv: readEnvironmentVariable,
      fetch: egressFetch({
        production,
        traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
        fetch,
      }),
      now: Date.now,
    }),
  },
  limits: clearingLimitsOfSettings,
  now: Date.now,
});

export const ledgerJobs = createLedgerJobs({
  // The retention job's own catch-up checks codes against the same lists the minute job does.
  queries: ledgerQueries(db, () => observabilityJobs.settings()),
  composition: productionComposition,
  keyring,
  production,
  now: Date.now,
  declarations: adapterRegistry,
});

/**
 * Our own status page's minute (decisions MS2 to MS8). See `agent/schedules/status-checks.ts`.
 * It reads the file's plane for what is in service and the running one for what is up now.
 */
function statusOrigin() {
  const origin = readEnvironmentVariable("BETTER_AUTH_URL");
  if (!origin)
    throw new Error(
      "The application origin is unavailable. Set BETTER_AUTH_URL."
    );
  return new URL(origin).origin;
}

export const statusJobs = createStatusJobs({
  queries: statusQueries(db),
  file: controlPlane,
  world: () => productionComposition.world(),
  mail: () => productionComposition.statusMail(),
  // These read the environment only when a mail is built or a probe sent: this module is loaded before the
  // deployment's own checks run, and `@shared/environment` validates everything on import.
  origin: statusOrigin,
  secretKey: async () => {
    const { getInstallationSecrets } =
      await import("@db/services/installation-secrets");
    return (await getInstallationSecrets()).secretEncryptionKey;
  },
  now: Date.now,
  // The sign-up page, fetched as a phone's first visit, each minute (decision KI1).
  probes: { signup: signupProbe({ origin: statusOrigin }) },
});

/**
 * The operators' alerts AL1 to AL21, each minute (decision OV13; `agent/schedules/ops-alerts.ts`).
 * Chat lines reuse the incident path a refused account already takes, and mail goes only to the
 * founders' confirmed alert list, through the status page's own mail port where one serves.
 */
export const alertJobs = createAlertJobs({
  queries: alertQueries(db),
  rules: alertRules,
  plane: async () => (await productionComposition.world()).plane,
  budgets: costs.markets,
  onAccountFailure: (adapter, market) => {
    tellOperatorsOfAccount(adapter, market);
  },
  mail: () => productionComposition.statusMail(),
  operatorAddresses: async () => {
    const { getInstallationSecrets } =
      await import("@db/services/installation-secrets");
    return confirmedOperatorAddresses(
      db,
      (await getInstallationSecrets()).secretEncryptionKey
    );
  },
  // `/ops` opens on a phone only on a deployment's public host; elsewhere mail says `pnpm ctl`. Read
  // when a page is mailed and not as this module loads: the web app's environment checks every
  // variable as it loads, which took a server's own refusal at boot, naming what is missing, away
  // (decision B2X7).
  opsOrigin: async () =>
    production
      ? (await import("@shared/environment/origin")).publicWebOrigin()
      : undefined,
  productName: controlPlane.product.name,
  now: Date.now,
  // AL9's newest verify and copies outside, read from the ledger's own tables (decision OPH4).
  ledgerProof: async () => ({
    anchors: await anchorStanding(db),
    lastVerify: await newestVerify(db),
  }),
});

/**
 * What a production deployment needs that no config can state. Each is a stopped server rather
 * than a degraded one, and `shared/environment/deployment.ts` says what each is for.
 */
function deploymentIssues() {
  const { issues } = productionComposition.internalSubjects();
  if (!production) return issues;
  return [
    ...deploymentEnvIssues(readEnvironmentVariable),
    ...issues,
    // Without these nothing irreversible can get its row, so nothing irreversible can run.
    ...auditKeyIssues,
  ];
}

/** Which service this process is (3.6): the web app says so; an Eve server is an agent, or the one scheduler. */
function serviceClassOf(declared: "web" | undefined): ServiceClass {
  if (declared) return declared;
  return readEnvironmentVariable("EVE_SCHEDULES_DISABLED") === "1"
    ? "agent"
    : "scheduler";
}

/** The browser service's health, for the scheduler's minute: counts and bytes, never whose. */
function browserServiceHealth() {
  const url = readEnvironmentVariable("BROWSER_POD_URL");
  const secret = readEnvironmentVariable("BROWSER_POD_SECRET");
  if (!url || !secret) return undefined;
  const pod = browserPodDefinition.create({
    env: { BROWSER_POD_URL: url, BROWSER_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
  return async () =>
    pod.health?.({ market: "deployment", signal: AbortSignal.timeout(5000) });
}

/**
 * The machine runners' health, for the scheduler's minute (observability plan 6.4): machines by
 * state and the kills since the last reading, counts and never whose. Read from the runners'
 * own service, as the browser service's is, so it needs no market to have code on.
 */
function computeRunnerHealth() {
  const url = readEnvironmentVariable("COMPUTE_POD_URL");
  const secret = readEnvironmentVariable("COMPUTE_POD_SECRET");
  if (!url || !secret) return undefined;
  const pod = computePodDefinition.create({
    env: { COMPUTE_POD_URL: url, COMPUTE_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
  return () =>
    pod.health({ market: "deployment", signal: AbortSignal.timeout(5000) });
}

/** `compute.machines` and `compute.kill` once a minute, where a runner is set up. */
function startComputeSampling() {
  const health = computeRunnerHealth();
  if (!health) return undefined;
  const sampler = createComputeSampler(productionComposition.telemetry);
  const timer = setInterval(() => {
    void (async () => {
      try {
        sampler.record(await health());
      } catch (cause) {
        console.error(`[resources] compute reading: ${failureTagOf(cause)}`);
      }
    })();
  }, 60_000);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}

/**
 * This replica's own resources, every 15 seconds and once a minute in writing, and its boot row
 * (OV28, OV30): the start before it is read for how it ended, so a crash is counted from outside
 * the process that died, from its last look 15 seconds before at most (RLY43). The scheduler also
 * samples the database, the queue, the disk, the browser service and the `postgres` and `ingress`
 * slices, and each Node service's slice for kills the kernel made for memory, which classes the
 * start after one as a memory end (RLY42). Nothing here ever holds up a boot.
 */
async function startServiceMonitoring(serviceClass: ServiceClass) {
  const instance = instanceCodeOf(serviceClass);
  const emit = (
    ...args: Parameters<typeof productionComposition.telemetry.metric>
  ) => {
    productionComposition.telemetry.metric(...args);
  };
  const boot = await recordBoot(db, {
    serviceClass,
    instance,
    at: new Date(),
  });
  if (boot.previousEnd !== "first") {
    emit("resource.restarts", 1, {
      class: serviceClass,
      instance,
      kind: boot.previousEnd,
    });
  }
  const sampler = startResourceSampler({
    serviceClass,
    instance,
    emit,
    onLook: (ratios) => {
      void noteAlive(db, boot.id, {
        at: new Date(),
        heapRatio: ratios.heapRatio,
        memoryRatio: ratios.memoryRatio,
      }).catch(() => {
        console.error("[resources] the boot row's heartbeat was not written");
      });
    },
  });
  const memoryEnds =
    serviceClass === "scheduler"
      ? createMemoryEndMarker({
          mark: (input) => markMemoryEnds(db, input),
          onError: (cause) => {
            console.error(
              `[resources] a memory end was not marked: ${failureTagOf(cause)}`
            );
          },
        })
      : undefined;
  const cluster =
    serviceClass === "scheduler"
      ? startClusterSampler({
          emit,
          readings: {
            database: () => readDatabase(db),
            queue: () => readQueue(db),
            load: (now) => readLoad(db, now),
            browser: browserServiceHealth(),
          },
          onMemoryKills: (killed, kills) => {
            memoryEnds?.noteKills(killed, kills);
          },
          onLook: () => memoryEnds?.settle(),
          onError: (where, cause) => {
            console.error(
              `[resources] ${where} reading: ${failureTagOf(cause)}`
            );
          },
        })
      : undefined;
  const compute =
    serviceClass === "scheduler" ? startComputeSampling() : undefined;
  let marked: Promise<void> | undefined;
  const stopped = () => {
    marked ??= (async () => {
      sampler.stop();
      cluster?.stop();
      compute?.stop();
      await noteStopped(db, boot.id, new Date());
    })();
    return marked;
  };
  // First among the listeners, so the mark is on its way before anything exits the process.
  process.prependListener("SIGTERM", () => {
    void stopped().catch(() => undefined);
  });
  return { stopped };
}

/** Called once as the server starts. Throws if a live market cannot be served. */
export async function bootControlPlane(
  input: {
    readonly promptVersion?: string | undefined;
    /** The web app says it is the web app; an Eve server is told by its schedules. */
    readonly serviceClass?: "web" | undefined;
  } = {}
) {
  const diagnosis = await checkControlPlaneAtBoot(
    productionComposition,
    (line) => {
      console.error(line);
    },
    deploymentIssues()
  );
  // It never holds up the boot, and a ledger that is down says so loudly by itself.
  void ledgerJobs.recordDeploymentFacts(input.promptVersion);
  // The prompt registry's first read, so a turn rarely waits for it. Until one succeeds, nothing
  // registered is served, and what asks for it falls back as its own failure does.
  void productionComposition.prompts.refresh().catch(() => {
    console.error("[registry] could not read the prompt registry at boot");
  });
  if (production && !monitoring) {
    monitoring = startServiceMonitoring(serviceClassOf(input.serviceClass));
    monitoring.catch((cause: unknown) => {
      console.error(
        `[resources] not measuring this replica: ${failureTagOf(cause)}`
      );
    });
  }
  return diagnosis;
}

/** A server is listening well inside this, or something else has already gone wrong. */
const flowProbeWindowMs = 30_000;
const flowProbePauseMs = 250;

/**
 * Whether this server's queue route answers from outside. Run behind the boot, once a
 * server is up to ask. A route that answers in production stops the server, because anyone
 * who reaches it can run anything.
 */
export async function checkFlowRouteShut() {
  // A built server listens on 3000 when it is told nothing. A development one may be anywhere.
  const port =
    readEnvironmentVariable("PORT") ?? (production ? "3000" : undefined);
  if (!port) return;
  const deadline = Date.now() + flowProbeWindowMs;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe waits between attempts. */
  while (Date.now() < deadline) {
    const state = await probeFlowRoute(`http://127.0.0.1:${port}`, fetch);
    if (state === "shut") return;
    if (state === "open") {
      console.error(
        "deployment.flow_route_open: the workflow queue route answered a request from outside this process."
      );
      if (production) process.exit(1);
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, flowProbePauseMs);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Listening on an address this cannot reach. That is no reason to stop, and worth saying.
  console.error(
    "deployment.flow_route_unknown: the workflow queue route could not be asked from this process. Run pnpm ctl doctor --public-url."
  );
}
