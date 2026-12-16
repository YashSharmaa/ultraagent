/**
 * Doing what "delete everything" says. It runs outside the session it was asked in, because that
 * session is one of the things it deletes, and it has a lease and can be started over, because
 * the process running it can die. So every step finds what is left, and the database goes
 * last, since that is what says where everything else is.
 *
 * In order: on the ledger first or not at all, stop what is running, the framework's rows, the
 * bytes, what a vendor holds, then ours. What a law says must stay moves out under its own key,
 * and the key linking the ledger to this person goes at the latest floor, or as soon as they
 * have their receipt if there is none. What is left is a record, and the receipt says so plainly
 * and says until when. See section 14.
 */
import { ledgerKeyring, productionComposition } from "@compose/production";
import type { SessionEnder } from "@compose/production";
import controlPlane from "@config/control-plane";
import { llmAdaptersOf } from "@core/control-plane/chain";
import { storePeriods } from "@core/rights/store-periods";
import { chainCandidates, ownEntry } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { channelIdSchema, vendorIsChosen } from "@core/control-plane/types";
import type { PortId } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { ConnectorProvider } from "@core/ports/connector";
import { channelNameOf } from "@core/rights/copy";
import {
  receiptAddress,
  receiptSchema,
  receiptSignedText,
  receiptSummary,
} from "@core/rights/receipt";
import type { ErasureReceipt, ReceiptHeld } from "@core/rights/receipt";
import {
  addMonths,
  erasureFloors,
  floorInForce,
  floorsHeld,
} from "@core/rights/retention";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { signReceipt } from "@db/services/audit/keys";
import { destroyDueSubjectKeys } from "@db/services/audit/retention";
import { scheduleSubjectKeyDestruction } from "@db/services/audit/ledger";
import {
  adaptersThatServed,
  deleteRunTrees,
  eraseSubjectRows,
  latestLedgerEnd,
  ledgerTypesOf,
  noteLateRowSubjects,
  readErasureScope,
  runTreesOf,
  runTreesStillOpen,
  sessionsOfWorkspace,
} from "@db/services/erasure";
import { accountHeld, legalHoldCovers } from "@db/services/retention";
import {
  claimDueErasures,
  claimReceiptsOwed,
  closeRightsRequest,
  listConsent,
  markReceiptOwed,
  readErasureReceipt,
  saveErasureReceipt,
  setErasureStatus,
} from "@db/services/rights";
import { appendErasureEntry } from "@db/services/erasure-list";
import { identitiesOfPerson } from "@db/services/proactive";
import { departAllTeams } from "@db/services/teams";
import { freeAtNameOf } from "@db/services/people";
import { publicOrigin } from "@shared/environment/origin";
import { subjectHash } from "@agent/lib/messaging/subject";
import {
  during,
  logFailure,
  newTraceId,
  traceMetric,
  withTrace,
} from "@agent/lib/messaging/trace";
import { attachmentPrefixOf } from "@agent/lib/media/blob-sandbox";
import { madePrefixOf } from "@agent/lib/documents/files";
import { uploadPrefixOf } from "@agent/lib/media/uploads";
import { eraseBrowserVendorData } from "@agent/subagents/browser-agent/lib/vendor-erasure";
import {
  endMachinesOf,
  shredProjectsOf,
  workspacePrefixesOf,
} from "@agent/lib/compute/snapshot";
import { forgetUploadLinksOf } from "@agent/lib/compute/large-intake/links";
import { endWorkOf } from "@agent/lib/orchestration/ending";
import {
  deleteReleasedCopies,
  disconnectAccounts,
} from "@agent/lib/google-workspace/connect";
import { forgetCircleCopiesOf } from "@agent/lib/circles/forget";
import { noteConsent, tellPerson } from "./desk";
import { endSessionsOwed } from "./disconnect";
import { deleteReleasedIncognito, endLapsedIncognito } from "./incognito";

export type { SessionEnder };

const leaseMs = 5 * 60 * 1000;
/** How long one send gets before another replica can try the same receipt. */
const receiptLeaseMs = 60 * 1000;
/** Someone who blocked us never hears it. Past this it is kept for them and not sent. */
const receiptTriesMs = 7 * 24 * 60 * 60 * 1000;
/** A vendor being down holds a deletion up this long, and then the receipt says what is left. */
const vendorRetriesMs = 60 * 60 * 1000;
/** The process that took the yes runs it. Anything still here after this, the sweep does. */
const sweepAfterMs = 20_000;
const stopWaitMs = 10_000;
const stopPollMs = 100;
const batch = 5;
/** A receipt names nobody, and stays as long as the request it answers does, or what it holds. */
const receiptKeptMonths = storePeriods.receiptMonths;
const moneyEventMonths = 60;
const dayMs = 24 * 60 * 60 * 1000;

type Claimed = Awaited<ReturnType<typeof claimDueErasures>>[number];

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function dayOf(at: number | Date) {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * Which adapters handled something of theirs (decision Y2). The record first: what they were
 * billed for, what the ledger names and the spans of their turns. Then what the record does not
 * price: the channel they wrote on, a browser profile, files, and a connected account. A message
 * reached a model, so with no billed call on record the first on the market's chain is named.
 * Nothing they never touched is, however many vendors the market lists.
 */
function adaptersOfTheirs(input: {
  readonly world: PolicyWorld;
  readonly market: string;
  readonly served: readonly string[];
  readonly channels: readonly string[];
  readonly browser: boolean;
  readonly files: boolean;
  readonly connected: boolean;
  /** They connected another app through the connection service (the apps round). */
  readonly apps: boolean;
  readonly wrote: boolean;
}) {
  const { world, market } = input;
  const onChain = (port: PortId) =>
    chainCandidates(world.plane, market, port).map(({ adapter }) => adapter);
  const theirs = new Set(input.served);
  for (const channel of input.channels) {
    const id = channelIdSchema.safeParse(channel);
    if (id.success) {
      for (const { adapter } of chainCandidates(
        world.plane,
        market,
        "channel",
        id.data
      )) {
        theirs.add(adapter);
      }
    }
  }
  const ports: readonly PortId[] = [
    ...(input.browser ? (["browser"] as const) : []),
    ...(input.files ? (["blob"] as const) : []),
    ...(input.connected
      ? (["connector", "mail", "calendar", "contacts"] as const)
      : []),
    ...(input.apps ? (["apps"] as const) : []),
  ];
  for (const port of ports) {
    for (const adapter of onChain(port)) theirs.add(adapter);
  }
  const modelOnRecord = [...theirs].some(
    (adapter) => world.catalog.get(adapter)?.handling?.port === "llm"
  );
  const first = llmAdaptersOf(world.plane, market)[0];
  if (input.wrote && !modelOnRecord && first) theirs.add(first);
  return theirs;
}

/**
 * The ports of a service a person connects to their own account there: a CRM and a team chat they
 * connected are theirs too, never a provider of ours (B2BM1). The connection service in the middle
 * (`apps`) is a provider.
 */
const connectedPorts: ReadonlySet<string> = new Set([
  "connector",
  "mail",
  "calendar",
  "contacts",
  "crm",
  "team-chat",
  "marketing",
]);

/**
 * Who keeps a copy we cannot reach, of the adapters that handled something of theirs, read from
 * their declarations so this cannot drift from what runs. Each vendor once, at the longest it
 * states, and not at all if it states none is kept. The signed receipt names none of them, since
 * its page and its JSON go to anyone holding its id (the founders, 2026-11-21; LPX3): each is a
 * service provider, or a service they connected themselves, with its period.
 */
function vendorTails(world: PolicyWorld, adapters: ReadonlySet<string>) {
  // By kind and name: a company that is both a connected service and a provider is each.
  const tails = new Map<
    string,
    { kind: "provider" | "connected"; days: number | null }
  >();
  for (const adapter of adapters) {
    const entry = world.catalog.get(adapter);
    const handling = entry?.handling;
    // A slot with no vendor chosen has handled nothing of anyone's, whatever a stray row says, so
    // it is never named (decisions Y2 and VD3).
    if (
      handling?.vendor.kind === "third-party" &&
      vendorIsChosen(handling.vendor) &&
      entry?.adapter.status === "built"
    ) {
      const days = handling.retention.defaultContentDays;
      if (days !== 0) {
        const stated =
          days === "until-deleted" ||
          days === "unknown" ||
          days === "no-fixed-limit"
            ? null
            : days;
        const kind = connectedPorts.has(handling.port)
          ? ("connected" as const)
          : ("provider" as const);
        const key = JSON.stringify([kind, handling.vendor.name]);
        const seen = tails.get(key)?.days;
        tails.set(key, {
          kind,
          days:
            seen === undefined
              ? stated
              : seen === null || stated === null
                ? null
                : Math.max(seen, stated),
        });
      }
    }
  }
  return [...tails.values()];
}

function identityOf(row: Claimed) {
  const channel = channelIdSchema.safeParse(row.channel);
  if (!channel.success || !row.userId || !row.subjectHash || !row.workspaceId) {
    return undefined;
  }
  return {
    channel: channel.data,
    userId: row.userId,
    subject: row.subjectHash,
    workspaceId: row.workspaceId,
  };
}

/** Everything running for them stops, as far as it can be told to, then a little time for it. */
async function stopRunningWork(input: {
  readonly conversations: readonly {
    readonly id: string;
    readonly channel: string;
  }[];
  readonly end: SessionEnder;
  readonly roots: () => Promise<readonly string[]>;
}) {
  await Promise.all(
    input.conversations.map(({ id, channel }) =>
      input.end(channel, id).catch(() => undefined)
    )
  );
  const deadline = Date.now() + stopWaitMs;
  /* oxlint-disable eslint/no-await-in-loop -- Watching something stop, so this has to look again. */
  while (Date.now() < deadline) {
    if ((await runTreesStillOpen(db, await input.roots())) === 0) return;
    await sleep(stopPollMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function deleteBytes(input: {
  readonly market: string;
  readonly conversations: readonly { readonly id: string }[];
  readonly sessions: readonly string[];
}) {
  // As a deletion reads the store: a closed market still finds and takes out what is theirs (A2G3).
  const store = productionComposition.stackFor(input.market, {
    asDeployment: true,
  }).blobForDeletion;
  const ctl: Ctl = {
    market: input.market,
    signal: AbortSignal.timeout(60_000),
  };
  const prefixes = [
    ...input.conversations.map(({ id }) => uploadPrefixOf(id)),
    // What was made for them goes too. Its rows go with the conversation.
    ...input.conversations.map(({ id }) => madePrefixOf(id)),
    ...input.sessions.map((id) => attachmentPrefixOf(id)),
    // Their code workspaces: every sealed copy of a project, and the originals kept for code (HX67).
    ...input.conversations.flatMap(({ id }) => workspacePrefixesOf(id)),
  ];
  // A hold's `held/` copies of these files (C3A5) go with them: this runs only once no hold covers
  // them, and the receipt says the files are gone. They are copies, so they are not counted again.
  await Promise.all(
    prefixes.map((prefix) => store.deletePrefix(`held/${prefix}`, ctl))
  );
  const counts = await Promise.all([
    ...prefixes.map((prefix) => store.deletePrefix(prefix, ctl)),
    // An upload link's state names their conversation for up to a day (HX19, HX67).
    forgetUploadLinksOf(
      input.conversations.map(({ id }) => id),
      store,
      ctl
    ),
  ]);
  return counts.reduce((sum, count) => sum + count, 0);
}

/**
 * How many files there are, ahead of anything that takes them. A session ending removes its own,
 * so what `deleteBytes` finds afterwards is only what was left, and a receipt counts them all. A
 * store that cannot say costs the count and stops nothing.
 */
async function countBytes(input: Parameters<typeof deleteBytes>[0]) {
  const { plane } = await productionComposition.source.effective();
  if (chainCandidates(plane, input.market, "blob").length === 0) return 0;
  const store = productionComposition.stackFor(input.market, {
    asDeployment: true,
  }).blobForDeletion;
  const ctl: Ctl = {
    market: input.market,
    signal: AbortSignal.timeout(10_000),
  };
  const found = await Promise.all(
    [
      ...input.conversations.map(({ id }) => uploadPrefixOf(id)),
      ...input.conversations.map(({ id }) => madePrefixOf(id)),
      ...input.sessions.map((id) => attachmentPrefixOf(id)),
      ...input.conversations.flatMap(({ id }) => workspacePrefixesOf(id)),
    ].map((prefix) => store.list(prefix, ctl))
  ).catch((cause: unknown) => {
    logFailure("erasure count", cause);
    return undefined;
  });
  // A store that could not say is not a store holding none (finding 61).
  return found?.reduce((sum, entries) => sum + entries.length, 0);
}

/**
 * A store a market has none of holds nothing. A listed one is always reached for deletion,
 * whatever the market now allows (the store's deletes go through `gate.release`, finding 83);
 * one that is down throws, and the deletion is tried again (finding 61).
 */
async function deleteBytesIfThereIsAStore(
  input: Parameters<typeof deleteBytes>[0]
) {
  const { plane } = await productionComposition.source.effective();
  const hasStore = chainCandidates(plane, input.market, "blob").length > 0;
  return hasStore ? deleteBytes(input) : 0;
}

/**
 * Their code machines, ended before anything else of theirs goes (HX22, HX67): each takes its
 * kernel, its scratch and whatever it was running with it. A market with no machine runner holds
 * none to end. One that could not be ended is named on the receipt, and its runner's own deadline
 * still ends it.
 */
async function endTheirMachines(input: {
  readonly market: string;
  readonly conversations: readonly { readonly id: string }[];
}) {
  const compute = productionComposition.stackFor(input.market, {
    asDeployment: true,
  }).compute;
  const { failed } = await endMachinesOf({
    conversationIds: input.conversations.map(({ id }) => id),
    destroyMachine: async (name) => {
      const ctl: Ctl = {
        market: input.market,
        signal: AbortSignal.timeout(30_000),
      };
      const machine = await compute.find(name, ctl);
      if (machine) await compute.destroy(machine.id, ctl);
    },
  });
  return failed > 0 ? ["workspace_machine"] : [];
}

/**
 * What a disconnect inside an erasure could not take back, for the receipt (finding 63): each
 * provider whose grant may still stand at the vendor, by the name they know it by, and the
 * accounts themselves when their rows could not be removed.
 */
function accountsNotTakenBack(accounts: {
  readonly failedProviders: readonly ConnectorProvider[];
  readonly incomplete: readonly string[];
}) {
  const names = controlPlane.copy.connect.providers;
  return [
    ...accounts.failedProviders.map((provider) => `${names[provider]} access`),
    ...(accounts.incomplete.includes("grant") ? ["connected accounts"] : []),
    // Call digests and tracker rows the disconnect could not trash in a team's Drive before the
    // grant went: what was here goes with them, but those stay there (finding 130's sibling).
    ...(accounts.incomplete.includes("team_items")
      ? ["call notes in a team's Drive"]
      : []),
  ];
}

/** The latest date anything still has to tie these ledger rows to this person. */
function linkEndsAt(input: {
  readonly now: number;
  readonly market: string;
  readonly types: readonly string[];
  readonly consentUntil: number | undefined;
}) {
  const { now, types, consentUntil } = input;
  const retention = ownEntry(controlPlane.markets, input.market)?.retention;
  // Where a floor on the ledger is in force, it holds the link to a day and is also its end.
  const ledgerFloor = retention && floorInForce(retention, "audit", now);
  const ledgerUntil = ledgerFloor ? now + ledgerFloor.days * dayMs : undefined;
  const moneyUntil = types.some((type) => type.startsWith("purchase."))
    ? (ledgerUntil ?? addMonths(now, moneyEventMonths))
    : undefined;
  const age =
    retention && types.some((type) => type.startsWith("age."))
      ? floorInForce(retention, "age", now)
      : undefined;
  const ageUntil = age ? now + age.days * dayMs : undefined;
  return Math.max(
    now,
    consentUntil ?? 0,
    moneyUntil ?? 0,
    ageUntil ?? 0,
    ledgerUntil ?? 0
  );
}

async function signedReceipt(body: ErasureReceipt) {
  const keyring = ledgerKeyring();
  if (!keyring?.keyId) throw new Error("No signing key is available here.");
  const parsed = receiptSchema.parse(body);
  return {
    body: parsed,
    keyId: keyring.keyId,
    signature: signReceipt(keyring, receiptSignedText(parsed)),
  };
}

async function runOne(row: Claimed, end: SessionEnder) {
  const person = identityOf(row);
  if (!person) throw new Error("This deletion has lost who it is for.");
  const { channel, userId, subject, workspaceId } = person;
  const { market } = row;
  const startedAt = Date.now();

  // Every hash they are known by: the asking handle, every chat on the account, and the number
  // each verified phone left on the waitlist page. Read first, and it reads nothing it deletes.
  const scope = await readErasureScope(db, { userId });
  const subjects = [
    ...new Set([
      subject,
      ...scope.identities.map((identity) =>
        subjectHash(identity.channel, identity.externalId)
      ),
      // A number they left on the waitlist page, before this could reach them.
      ...scope.identities.flatMap((identity) =>
        identity.phone ? [subjectHash("waitlist", identity.phone)] : []
      ),
    ]),
  ];

  // Counsel holding this person's data outranks their asking, whichever chat the hold names.
  // They are told, once, and it stays on the list until the hold ends, when this runs again and
  // they get their receipt.
  if ((await legalHoldCovers(db, subject)) || (await accountHeld(db, userId))) {
    await setErasureStatus(db, row.id, "held");
    if (row.outcome !== "legal_hold" && row.providerConversationId) {
      await tellPerson(
        {
          channel,
          market,
          subject,
          conversation: {
            channel,
            conversationId: row.providerConversationId,
            deliveryHint: row.deliveryHint ?? undefined,
          },
        },
        `erasure-hold:${row.id}`,
        fillName(controlPlane, controlPlane.copy.rights.eraseOnHold)
      );
    }
    return "held" as const;
  }
  await productionComposition.ledger.require({
    type: "erasure.started",
    actor: { kind: "user" },
    subject,
    market,
    channel,
    target: { kind: "rights_request", id: row.id },
    dedupeKey: `erasure:${row.id}:started`,
  });

  // Read before anything goes: the cost rows and the spans that say who served them go too.
  const served = await adaptersThatServed(db, {
    userId,
    subjectHashes: subjects,
  });
  const roots = () =>
    runTreesOf(db, { workspaceId, conversations: scope.conversations });
  const filesThere = await countBytes({
    market,
    conversations: scope.conversations,
    sessions: [
      ...new Set([
        ...(await sessionsOfWorkspace(db, workspaceId)),
        ...(await roots()),
      ]),
    ],
  });
  // A connected account is taken back at its vendor while its keys still exist here. Its rows
  // would go with the account anyway. Rows that could not be removed are tried again for a while
  // (no revoke was tried); a revoke that failed is on the ledger and named on the receipt.
  const accounts = await disconnectAccounts({
    userId,
    subjectHash: subject,
    reason: "erased",
  });
  const accountsLeft = accountsNotTakenBack(accounts);
  if (
    (accounts.incomplete.includes("grant") || accounts.apps.failed > 0) &&
    startedAt - row.openedAt.getTime() < vendorRetriesMs
  ) {
    throw new Error("A vendor could not be reached. This is tried again.");
  }
  // What their research read in this process, cached for a few minutes, goes now too, under
  // every hash it may have been cached under.
  for (const one of subjects) productionComposition.forgetResearchOf(one);
  // Lines about them in their circle's chats go too, before the rows that find them (9A, CR12).
  // One that could not go is tried again for a while, while the rows that find it are still
  // here, and after that the receipt says so (finding 205).
  const circles = await forgetCircleCopiesOf(userId);
  if (circles.failed && startedAt - row.openedAt.getTime() < vendorRetriesMs) {
    throw new Error(
      "Their circle copies could not all go. This is tried again."
    );
  }
  // Their name here starts its hold now, kept with no user so nobody can pose as them (PXL3).
  await freeAtNameOf(db, userId, Date.now());
  // Out of every team, with what they added, so a kit left with no admin goes too (B9, TMK9).
  await departAllTeams(db, userId, "forgotten");
  // Work of theirs ends first, in its row, so nothing starts up again while this goes.
  await endWorkOf({
    conversationIds: scope.conversations.map(({ id }) => id),
    reason: "erased",
  });
  await stopRunningWork({
    conversations: scope.conversations,
    end,
    roots,
  });
  const machinesLeft = await endTheirMachines({
    market,
    conversations: scope.conversations,
  });
  // Before the rows that say where these are, and before the run trees and bytes, so a retry
  // repeats nothing already deleted and the receipt's counts stay true (finding 72). An outage
  // gets a while to pass, and after that the rest goes ahead and the receipt says what could not
  // be reached.
  const { plane } = await productionComposition.source.effective();
  const vendor = await eraseBrowserVendorData({
    workspaceId,
    hadSessions: scope.browserProfiles > 0,
    imagePaths: scope.imagePaths,
    kernelListed: chainCandidates(plane, market, "browser").some(
      (candidate) => candidate.adapter === "kernel"
    ),
    signal: AbortSignal.timeout(60_000),
  });
  if (
    vendor.failed.length > 0 &&
    startedAt - row.openedAt.getTime() < vendorRetriesMs
  ) {
    throw new Error("A vendor could not be reached. This is tried again.");
  }
  const sessions = await sessionsOfWorkspace(db, workspaceId);
  const trees = await roots();
  const runs = await deleteRunTrees(db, trees);
  // A store that is down is tried again for a while; after that the rest goes ahead and the
  // receipt names the files as not done (finding 61).
  const files = await deleteBytesIfThereIsAStore({
    market,
    conversations: scope.conversations,
    sessions: [...new Set([...sessions, ...trees])],
  }).catch((cause: unknown) => {
    if (startedAt - row.openedAt.getTime() < vendorRetriesMs) throw cause;
    logFailure("erasure bytes", cause);
    return undefined;
  });
  // Their projects' private keys go before the rows that say where the copies were, so a copy
  // anywhere, a backup's included, can never be opened again (HX24).
  await shredProjectsOf(scope.conversations.map(({ id }) => id));
  if (scope.browserProfiles > 0 && !vendor.failed.includes("browser profile")) {
    await productionComposition.ledger.record({
      type: "browser.profile_deleted",
      actor: { kind: "system" },
      subject,
      market,
      channel,
      dedupeKey: `erasure:${row.id}:browser_profile`,
    });
  }

  // Who else this number reaches. Theirs to delete from there, by decision V10.
  const phone = scope.identities.find((identity) => identity.phone)?.phone;
  const others = await identitiesOfPerson(db, { userId, phoneE164: phone });
  const elsewhere = [
    ...new Set(
      others
        .filter((identity) => identity.userId !== userId)
        .map((identity) => identity.channel)
    ),
  ];

  const at = Date.now();
  const retention = ownEntry(controlPlane.markets, market)?.retention;
  // The same floors the replay after a restore keeps (cold audit 151).
  const { messageFloor, traceFloor } = erasureFloors(retention, at);
  // What they agreed to under any hash of theirs, each withdrawn under the hash it was given under.
  const standing = (
    await Promise.all(
      subjects.map(async (hash) =>
        (await listConsent(db, hash)).map((given) => ({
          scope: given.scope,
          action: given.action,
          channel: given.channel,
          market: given.market,
          hash,
        }))
      )
    )
  ).flat();
  // What the second pass takes again, kept on the request before the rows go (finding 132).
  await noteLateRowSubjects(db, {
    requestId: row.id,
    userId,
    subjectHashes: subjects,
  });
  const counts = await eraseSubjectRows(db, {
    userId,
    workspaceId,
    subjectHashes: subjects,
    market,
    now: new Date(at),
    messageFloor,
    traceFloor,
    keyring: ledgerKeyring(),
  });

  // Asking for everything to go takes back everything they agreed to. Stays narrow on purpose.
  // Rows come oldest first per hash, so the last one per hash and scope is the standing one.
  const newest = new Map(
    standing.map((row2) => [`${row2.hash}\u0000${row2.scope}`, row2])
  );
  await Promise.all(
    [...newest.values()]
      .filter((row2) => row2.action === "given")
      .map((row2) =>
        noteConsent({
          subject: row2.hash,
          channel: row2.hash === subject ? channel : row2.channel,
          market: row2.market ?? market,
          scope: row2.scope,
          action: "withdrawn",
          source: "erasure",
        }).catch((cause: unknown) => {
          logFailure("erasure consent", cause);
        })
      )
  );

  if (counts.cases > 0) {
    await productionComposition.ledger.record({
      type: "case.closed",
      actor: { kind: "system" },
      subject,
      market,
      channel,
      reasonCode: "subject_erased",
      itemCount: counts.cases,
      dedupeKey: `erasure:${row.id}:cases`,
    });
  }

  const held: ReceiptHeld[] = [];
  const consentMonths = retention?.consentKeptMonths ?? 60;
  const consentUntil =
    standing.length > 0 ? addMonths(at, consentMonths) : undefined;
  const types = await ledgerTypesOf(db, subjects);
  const linkEnds = linkEndsAt({ now: at, market, types, consentUntil });
  const ledgerEnds = await latestLedgerEnd(db, subjects);
  // Every hash of theirs ties ledger rows to them, so each key goes at the one date.
  await Promise.all(
    subjects.map((hash) =>
      scheduleSubjectKeyDestruction(db, {
        subjectHash: hash,
        destroyAt: new Date(linkEnds),
      })
    )
  );
  held.push({
    kind: "ledger",
    until: dayOf(Math.max(ledgerEnds?.getTime() ?? at, linkEnds)),
    linkedUntil: dayOf(linkEnds),
  });
  if (consentUntil) held.push({ kind: "consent", until: dayOf(consentUntil) });
  held.push(
    ...floorsHeld({
      messageFloor,
      traceFloor,
      sealedUntil: counts.sealedUntil,
      at,
    })
  );
  /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
  for (const item of held) {
    await productionComposition.ledger.record({
      type: "erasure.carve_out_held",
      actor: { kind: "system" },
      subject,
      market,
      channel,
      reasonCode: item.kind === "floor" ? item.class : item.kind,
      dedupeKey: `erasure:${row.id}:held:${item.kind}:${item.kind === "floor" ? item.class : ""}`,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */

  const world = await productionComposition.world();
  const receiptId = row.id;
  const receipt = await signedReceipt({
    version: 1,
    id: receiptId,
    requestedAt: row.openedAt.toISOString(),
    completedAt: new Date(at).toISOString(),
    market,
    deleted: [
      { class: "messages", count: counts.messages },
      { class: "memory", count: counts.memory },
      { class: "profile", count: counts.profile },
      { class: "work", count: counts.work },
      { class: "sessions", count: runs.runs },
      { class: "attachments", count: Math.max(filesThere ?? 0, files ?? 0) },
      { class: "vault", count: counts.vault },
      { class: "traces", count: counts.traces },
      { class: "spend", count: counts.spend },
      // Their usage counts: lifetime totals and days, by identity and by person (OV8).
      { class: "usage", count: counts.usage },
      { class: "account", count: counts.account },
    ],
    held,
    outside: vendorTails(
      world,
      adaptersOfTheirs({
        world,
        market,
        served,
        channels: [
          channel,
          ...scope.identities.map((identity) => identity.channel),
        ],
        browser: scope.browserProfiles > 0,
        files:
          Math.max(filesThere ?? 0, files ?? 0) > 0 ||
          scope.imagePaths.length > 0,
        connected: types.some((type) => type.startsWith("connector.")),
        apps:
          accounts.apps.accounts > 0 ||
          types.some((type) => type.startsWith("apps.")),
        wrote: counts.messages > 0 || runs.runs > 0,
      })
    ),
    channel,
    incomplete: [
      ...vendor.failed,
      ...machinesLeft,
      ...accountsLeft,
      // Accounts at the connection service it did not confirm deleted; the sweep keeps at them.
      ...(accounts.apps.failed > 0 ? ["your other connected apps"] : []),
      ...(circles.failed ? ["what you sent others"] : []),
      // A store that could not be reached after its while, or could not be counted and gave
      // back none: they may have had files there.
      ...(files === undefined || (filesThere === undefined && files === 0)
        ? ["files"]
        : []),
    ],
    elsewhere,
  });
  await saveErasureReceipt(db, {
    id: receiptId,
    body: receipt.body,
    keyId: receipt.keyId,
    signature: receipt.signature,
    keepUntil: new Date(
      Math.max(
        addMonths(at, receiptKeptMonths),
        ...held.map(({ until }) => Date.parse(`${until}T23:59:59Z`))
      )
    ),
  });
  // On the list kept outside the database, so a backup taken before now cannot bring them back
  // for good (decisions RBA1 to RBA6). A store that is down holds nothing up: the nightly
  // `rights erasure-list ship` puts it there, and a replay refuses to pass until it has.
  await listTheDeletion({
    requestId: row.id,
    receiptId,
    userId,
    workspaceId,
    market,
    channel,
    subjectHashes: subjects,
    at,
  }).catch((cause: unknown) => {
    logFailure("erasure list", cause);
  });
  await markReceiptOwed(db, row.id, { receiptId });

  traceMetric("erasure.duration", Date.now() - startedAt, { market });
  return "done" as const;
}

/** One deletion, on the list that outlives a restore, in the deployment's write-once store. */
async function listTheDeletion(
  listed: Parameters<typeof appendErasureEntry>[0]["listed"]
) {
  const keyring = ledgerKeyring();
  const store = await productionComposition.anchor();
  if (!keyring || !store) {
    throw new Error(
      "No write-once store or signing key here for the list of deletions."
    );
  }
  await appendErasureEntry({
    anchor: store.port,
    keyring,
    cell: controlPlane.cell.id,
    listed,
    now: Date.now(),
    ctl: { market: "deployment", signal: AbortSignal.timeout(20_000) },
  });
}

/** Only an address a phone can open (LK1). On this machine alone they are told to ask for it. */
export function receiptUrl(id: string) {
  return receiptAddress(publicOrigin(), id);
}

/** The data has gone and only telling them is left. A send that fails is tried again. */
async function deliverReceipt(row: {
  readonly id: string;
  readonly receiptId: string | null;
  readonly channel: string;
  readonly market: string;
  readonly subjectHash: string | null;
  readonly providerConversationId: string | null;
  readonly deliveryHint: string | null;
}) {
  const channel = channelIdSchema.safeParse(row.channel);
  const receiptId = row.receiptId;
  if (!channel.success || !receiptId) return false;
  const saved = await readErasureReceipt(db, receiptId);
  if (!saved) return false;
  const subject = row.subjectHash ?? "";
  /**
   * These rows go on the system's chain, with the request and nobody's name: the link to this
   * person may have gone already, and writing to their chain would make a new one. The key due
   * now goes last, once what it was linked to has been told, or the nightly job takes it.
   */
  const closeOut = async (reasonCode: string) => {
    await productionComposition.ledger.record({
      type: "rights.request_closed",
      actor: { kind: "system" },
      market: row.market,
      channel: row.channel,
      reasonCode,
      decision: "completed",
      target: { kind: "rights_request", id: row.id },
      dedupeKey: `rights:${row.id}:closed`,
    });
    await closeRightsRequest(db, row.id, {
      outcome: "completed",
      at: new Date(),
      receiptId,
    });
    // The row saying so goes with them, in one transaction.
    await destroyDueSubjectKeys(db, new Date());
  };
  if (!row.providerConversationId) {
    await closeOut("erase");
    return true;
  }
  const lines = receiptSummary({
    copy: controlPlane.copy.rights,
    receipt: saved.body,
    channelName: channelNameOf(channel.data),
    url: receiptUrl(receiptId),
  });
  const told = await tellPerson(
    {
      channel: channel.data,
      market: row.market,
      subject,
      conversation: {
        channel: channel.data,
        conversationId: row.providerConversationId,
        deliveryHint: row.deliveryHint ?? undefined,
      },
    },
    `receipt:${receiptId}`,
    fillName(controlPlane, lines.join("\n"))
  );
  if (!told.landed) {
    if (Date.now() - Date.parse(saved.body.completedAt) > receiptTriesMs) {
      await closeOut("erase_receipt_undelivered");
      return true;
    }
    return false;
  }
  await closeOut("erase");
  return true;
}

/**
 * Whatever deletions are due, one at a time, on any replica. `onlyId` is the one this process
 * was just told to do. Anything that fails stays on the list, on its clock, and is tried again.
 * The sweep calls this each minute, so a disconnect's sessions and a lapsed incognito window are
 * ended here too.
 */
export async function runDueErasures(input: {
  readonly end: SessionEnder;
  readonly onlyId?: string | undefined;
}) {
  const now = new Date();
  const due = await claimDueErasures(db, {
    now,
    leaseMs,
    limit: batch,
    approvedBefore: new Date(now.getTime() - sweepAfterMs),
    onlyId: input.onlyId,
  });
  let done = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each is a lot of work on one person. */
  for (const row of due) {
    try {
      // A trace of its own, tied to nobody: what is being deleted is the turn it came from.
      const outcome = await withTrace({ traceId: newTraceId() }, () =>
        during(
          "erasure.run",
          { market: row.market, channel: row.channel },
          () => runOne(row, input.end)
        )
      );
      if (outcome === "done") done += 1;
    } catch (cause) {
      logFailure("erasure", cause);
      await setErasureStatus(db, row.id, "approved").catch(() => undefined);
    }
  }
  const owed = await claimReceiptsOwed(db, {
    now: new Date(),
    leaseMs: receiptLeaseMs,
    limit: batch,
  });
  for (const row of owed) {
    await deliverReceipt(row).catch((cause: unknown) => {
      logFailure("erasure receipt", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // The narrower deletions that need a session ended, with the same way to end one (RR12, RR13):
  // a disconnect's sessions, and an incognito window gone a day without a message. Only on the
  // sweep, so one person's own deletion never waits behind them.
  if (input.onlyId === undefined) {
    // What a legal hold kept goes once it ends, before the sessions owed an end are read, so a
    // released disconnect's sessions end on this same sweep (finding 120).
    await deleteReleasedCopies().catch((cause: unknown) => {
      logFailure("held copies", cause);
    });
    await deleteReleasedIncognito().catch((cause: unknown) => {
      logFailure("held incognito", cause);
    });
    await endSessionsOwed(input.end).catch((cause: unknown) => {
      logFailure("disconnect sessions", cause);
    });
    await endLapsedIncognito(input.end).catch((cause: unknown) => {
      logFailure("incognito lapse", cause);
    });
  }
  return done;
}

/** For a door that can be sure the channel it holds is the one a request came in on. */
export function endWith(
  sender: (conversationId: string) => { restart(): Promise<void> }
): SessionEnder {
  return (_channel, conversationId) => sender(conversationId).restart();
}
