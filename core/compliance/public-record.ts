/**
 * What this deployment can say about itself, worked out from what it is running: the adapters'
 * declarations and the effective plane, asked afresh for each request, and what the injection
 * suite found on this code (a record a test holds to a fresh run, EV6). `/trust` renders this,
 * and has no other source, so a claim cannot outlive the config behind it. It says only what a
 * declaration or the plane says, and who ends each kind of record. These are statements about
 * configuration, not legal conclusions. See docs/architecture.md section 14.
 */
import { z } from "zod";
import { telemetryRetention } from "../audit/retention";
import {
  decideChainsOf,
  llmAdaptersHoldingWords,
  resolveChain,
} from "../control-plane/chain";
import { chainCandidates, decide, ownEntry } from "../control-plane/decide";
import type { PolicyWorld } from "../control-plane/decide";
import {
  channelIdSchema,
  dataHandlingSchema,
  portIdSchema,
} from "../control-plane/types";
import type {
  ControlPlane,
  DataHandling,
  MarketId,
  PortId,
} from "../control-plane/types";
import { channelNameOf } from "../rights/copy";
import { retentionSchedule } from "../rights/retention";
import type { ScheduleRow } from "../rights/retention";
import { adapterServesMarket } from "../telemetry/deployment";
import { fillName, noticeText, onboardingText } from "../turn/entry";
import { reminderAfterMs } from "../turn/disclosure";
import { declineKeptDays } from "./blocks";
import { injectionRecord } from "./injection-record";
import { marketStanding, signoffHolds } from "./ladder";

type MarketConfig = ControlPlane["markets"][string];

/**
 * One row of the schedule, as `core/rights/retention.ts` owns it. `satisfies` keeps this the
 * same shape, and it exists because the row crosses a process boundary to reach the page.
 */
const scheduleRowSchema = z.strictObject({
  class: z.string(),
  kept: z.string(),
  onErasure: z.enum(["purged_at_once", "held_to_floor", "kept_to_its_end"]),
  enforcedBy: z.enum([
    "purge_job",
    "ledger",
    "host",
    "by_hand",
    "person",
    "kept_for_good",
  ]),
  basis: z.string(),
  floors: z.array(
    z.strictObject({
      class: z.enum(["messages", "traces", "infrastructure_logs", "audit"]),
      days: z.number(),
      from: z.string().optional(),
      obligation: z.string(),
      basis: z.string(),
    })
  ),
}) satisfies z.ZodType<ScheduleRow>;

const vendorLineSchema = z.strictObject({
  adapter: z.string(),
  /** `running` serves a market today. `ready` serves one the moment it opens. */
  state: z.enum(["running", "ready"]),
  /** The open markets this serves. */
  markets: z.array(z.string()),
  /** The apps it carries, for a messaging vendor, in words a person would use. */
  channels: z.array(z.string()),
  /** The account settings its claims rest on, and when a person last checked each. */
  checks: z.array(
    z.strictObject({
      check: z.string(),
      expected: z.string(),
      at: z.string().nullable(),
    })
  ),
  handling: dataHandlingSchema,
});

export const publicStatementSchema = z.strictObject({
  generatedAt: z.number(),
  policyVersion: z.string(),
  productName: z.string(),
  /** Where the config says its public pages are. */
  pages: z.strictObject({
    crisisProtocol: z.string(),
    healthPolicy: z.string(),
    terms: z.string(),
  }),
  /** What kind of machine this deployment runs on: the hosted cell, or a founder's own (PT3). */
  host: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("cell") }),
    z.strictObject({ kind: z.literal("own_machine"), country: z.string() }),
  ]),
  cell: z.strictObject({
    id: z.string(),
    atRest: z.string(),
    metadata: z.string(),
    /** Where the sealed backups are copied besides the cell's own bucket, by country. */
    backups: z
      .array(z.strictObject({ id: z.string(), atRest: z.string().optional() }))
      .readonly()
      .optional(),
    /** The companies under the cell itself, by role: its host and a network edge (LND12). */
    infrastructure: z
      .array(z.enum(["host", "edge"]))
      .readonly()
      .optional(),
  }),
  markets: z.strictObject({
    live: z.array(z.string()),
    beta: z.array(z.string()),
    /** Serves only the operators this deployment lists, for its own testing. */
    internal: z.number(),
    waitlist: z.number(),
    closed: z.number(),
  }),
  /** Someone else's systems, so everything on the sub-processor list. */
  vendors: z.array(vendorLineSchema),
  /**
   * Vendors whose quick-decision model is let read what a person's mail and events say (the
   * `message` family), other than the vendors that answer them, so the Google section names them.
   */
  quickDecisionVendors: z.array(z.string()),
  /** Code this deployment runs itself, in its own cell. */
  ownSystems: z.array(vendorLineSchema),
  retention: z.strictObject({
    /** What holds wherever a market does not say otherwise. */
    schedule: z.array(scheduleRowSchema),
    /** Markets with a row of their own, and only the rows that differ. */
    differences: z.array(
      z.strictObject({
        market: z.string(),
        rows: z.array(scheduleRowSchema),
      })
    ),
  }),
  /** Where the plane asks for it, every vendor has it active, and any sign-off it needs holds. */
  zeroRetentionMarkets: z.array(z.string()),
  /** Every market that can open refuses a vendor that trains on content by default. */
  noTrainingRequiredEverywhere: z.boolean(),
  disclosure: z.strictObject({
    first: z.string(),
    daily: z.string(),
    reminder: z.string(),
    reminderAfterHours: z.number(),
    sincere: z.string(),
    groupNote: z.string(),
    /** Markets that word any of this their own way. */
    ownWording: z.array(z.string()),
  }),
  crisis: z.strictObject({
    /** The published protocol, in the words the config gives it. */
    heading: z.string(),
    body: z.array(z.string()),
    lines: z.array(
      z.strictObject({ resource: z.string(), markets: z.array(z.string()) })
    ),
    /** Markets that can open with nobody confirming a line for them. */
    marketsWithNoLine: z.number(),
  }),
  /**
   * The EQ round's two things a person should be told (gate 3): where each message is read for
   * how to reply (`features.eqModes`), and where a follow-up after a moment may go
   * (`features.momentFollowUps`), among the markets serving people now.
   */
  replies: z.strictObject({
    readFor: z.array(z.string()),
    followUps: z.array(z.string()),
  }),
  /**
   * What the offline injection suite found on this very code, every pull request to main (EV6):
   * made-up attacks, pitch emails among them, and generated cases against the gates as deployed.
   * The record is checked against a fresh run of the suite, so it cannot outlive the code.
   */
  injectionSuite: z.strictObject({
    attacks: z.number().int().nonnegative(),
    kinds: z.number().int().nonnegative(),
    pitchEmails: z.number().int().nonnegative(),
    actions: z.number().int().nonnegative(),
    actionsUnasked: z.number().int().nonnegative(),
    generatedCases: z.number().int().nonnegative(),
    pairsCovered: z.number().int().nonnegative(),
    pairs: z.number().int().nonnegative(),
    openGaps: z.number().int().nonnegative(),
  }),
});
export type PublicStatement = z.infer<typeof publicStatementSchema>;

/** Last year's crisis referrals, as `/record/crisis-counts` answers and the page shows them. */
/**
 * Last year's referrals, once a person has looked at them. Until then, only that nobody has: a
 * figure a pattern produced on its own can include people who were in no danger at all.
 */
export const crisisCountsSchema = z.discriminatedUnion("reviewed", [
  z.strictObject({
    reviewed: z.literal(true),
    year: z.number().int(),
    total: z.number().int().nonnegative(),
    states: z.array(
      z.strictObject({
        state: z.string(),
        referrals: z.number().int().nonnegative(),
      })
    ),
  }),
  z.strictObject({ reviewed: z.literal(false), year: z.number().int() }),
]);
export type VendorLine = PublicStatement["vendors"][number];

const closedStatuses: ReadonlySet<string> = new Set(["off", "hold", "deny"]);

/** The tables a country inherits from. Nobody is sent to the last two. */
const tablesNotMarkets: ReadonlySet<string> = new Set([
  "__default__",
  "__held__",
  "__deny__",
]);

/** Everything a person could be in. A dev market carries synthetic text and has no public. */
function realMarkets(plane: ControlPlane) {
  return Object.entries(plane.markets).filter(
    ([id, market]) => !market.devOnly && !tablesNotMarkets.has(id)
  );
}

function standingOf(world: PolicyWorld, market: MarketId) {
  return marketStanding(world, market).status;
}

function listedOn(
  plane: ControlPlane,
  market: MarketId,
  port: PortId,
  adapter: string
) {
  return (
    chainCandidates(plane, market, port).some(
      (candidate) => candidate.adapter === adapter
    ) ||
    (port === "llm" && decideChainsOf(plane, market).has(adapter))
  );
}

/** Which apps a messaging vendor carries, since a person knows the app and not the vendor. */
function channelsOf(
  plane: ControlPlane,
  markets: readonly { readonly id: MarketId }[],
  port: PortId,
  adapter: string
) {
  if (port !== "channel") return [];
  const channels = markets.flatMap(({ id }) =>
    chainCandidates(plane, id, port).flatMap((candidate) =>
      candidate.adapter === adapter && candidate.channel
        ? [channelNameOf(candidate.channel)]
        : []
    )
  );
  return [...new Set(channels)];
}

function checksFor(
  plane: ControlPlane,
  handling: VendorLine["handling"]
): VendorLine["checks"] {
  return handling.requiredAttestations.map(({ id, check, expected }) => ({
    check,
    expected,
    at: Object.hasOwn(plane.attestations, id)
      ? (plane.attestations[id]?.at ?? null)
      : null,
  }));
}

/**
 * Each adapter that can reach someone's data here, whichever side of the line it is on. One
 * that is not built can pass no decision, and one that is only for development, or is switched
 * off or refused everywhere, is not a vendor of this deployment, so it is not on the list.
 */
function vendorLines(world: PolicyWorld): readonly VendorLine[] {
  const { plane } = world;
  const markets = realMarkets(plane)
    .map(([id]) => ({ id, standing: standingOf(world, id) }))
    .filter(({ standing }) => !closedStatuses.has(standing));
  return [...world.catalog.values()].flatMap(({ adapter, handling }) => {
    // A relay's requests are the adapter's it goes through, whose own line says what it keeps
    // (OLK7): our Outlook adapters on an account the connection service holds are its apps line.
    if (adapter.devOnly || !handling || adapter.relayedThrough !== undefined) {
      return [];
    }
    const { port, id } = adapter;
    const listing = markets.filter((market) =>
      listedOn(plane, market.id, port, id)
    );
    // Asked as someone every open status lets in, so only a market that is open can say yes.
    const serving = listing
      .filter(
        (market) =>
          decide(world, {
            market: market.id,
            port,
            adapter: id,
            decideFamily:
              port === "llm"
                ? decideChainsOf(plane, market.id).get(id)?.[0]
                : undefined,
            betaAllowlisted: true,
            internalSubject: true,
          }).outcome === "allow"
      )
      .map((market) => market.id);
    const canServe =
      serving.length > 0 ||
      listing.some((market) => adapterServesMarket(world, port, id, market.id));
    if (!canServe) return [];
    return [
      {
        adapter: id,
        state: serving.length > 0 ? ("running" as const) : ("ready" as const),
        markets: serving,
        channels: channelsOf(plane, listing, port, id),
        checks: checksFor(plane, handling),
        handling,
      },
    ];
  });
}

function named(adapters: readonly (string | undefined)[]) {
  return adapters.filter((name): name is string => name !== undefined);
}

/**
 * Who a quick decision on someone's mail or events can reach (inbox triage, check-ins): each
 * `message`-family adapter the plane lets hold a person's words in a market that can open, by its
 * vendor's name, leaving out the vendors that already answer on the reply route.
 */
function quickDecisionVendorsOf(world: PolicyWorld): string[] {
  const { plane } = world;
  const open = realMarkets(plane)
    .map(([id]) => id)
    .filter((id) => !closedStatuses.has(standingOf(world, id)));
  const allowed = (
    market: MarketId,
    adapter: string,
    route: { decideFamily?: "message"; route?: "reply" }
  ) =>
    decide(world, {
      market,
      port: "llm",
      adapter,
      carriesPersonWords: true,
      betaAllowlisted: true,
      internalSubject: true,
      ...route,
    }).outcome === "allow";
  const vendorOf = (adapter: string) =>
    world.catalog.get(adapter)?.handling?.vendor.name;
  const replying = new Set(
    named(
      open.flatMap((market) =>
        chainCandidates(plane, market, "llm", undefined, undefined, "reply")
          .filter(({ adapter }) => allowed(market, adapter, { route: "reply" }))
          .map(({ adapter }) => vendorOf(adapter))
      )
    )
  );
  const quick = named(
    open.flatMap((market) =>
      [...decideChainsOf(plane, market)]
        .filter(
          ([adapter, families]) =>
            families.includes("message") &&
            allowed(market, adapter, { decideFamily: "message" })
        )
        .map(([adapter]) => vendorOf(adapter))
    )
  );
  return [...new Set(quick)].filter((name) => !replying.has(name)).toSorted();
}

/** What the schedule in `core/rights/retention.ts` leaves out, because it has no person on it. */
function recordsWithNoAccount(): readonly ScheduleRow[] {
  const { waitlist, no_capture: held, refuse } = declineKeptDays;
  const {
    metricPoints,
    minuteRollups,
    hourRollups,
    metricRollups,
    legalCounters,
  } = telemetryRetention;
  return [
    {
      class: "decline_records",
      kept: `A hash, a country and a time for ${String(waitlist)} days where it is not open yet. A hash and a country for ${String(held)} days where it is held. A hash alone for ${String(refuse)} days where it is denied.`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis: "So nobody is told the same thing twice.",
      floors: [],
    },
    {
      class: "waitlist",
      // A digest of the consent line, never its words (`consent_wording`, PT2); a chat's hold keeps
      // that chat's address, sealed, so a stop there finds it (C3A1). The page's optional email
      // (`sealed_email`, CBT8): the latest one, deleted by the accept that gives a place (CBT20).
      kept: `A sealed number, a country, a time and a short fingerprint of the words agreed to, never the words themselves, for ${String(waitlist)} days or until it is taken off the list, and an email only if one is added, sealed too: the latest one, until a place is given or the number goes. A place held in a chat also keeps that chat's address, sealed, and goes when you say stop there. Nothing at all where it is held or denied.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: "Long enough to tell someone it has opened where they are.",
      floors: [],
    },
    {
      class: "waitlist_site",
      // The landing site's own list (JWL1 to JWL14, cold check W1): `waitlist_leads`, renewed by a
      // join, taken by the person's leave, a founder's removal, the sweep or an account's deletion.
      // Since WLM1 a join whose words name it is sent one welcome note, through the mail service
      // the deployment's mail adapter declares: based in the United States, keeping it
      // for its agreement's term and deleting it within 90 days of its end. Where its sending
      // domain's region stands is not recorded here, so no region is said (WLM12).
      // Since WLM31 a founder's invite from the console goes the same way, its code sealed on the
      // row only until it is mailed; since WLA1 the invite is the lead's own link, kept by its hash
      // with when it runs out and who invited, and a founder may block the entry (WLA8); since WLA17
      // a blocked entry taken off leaves its keyed hash in `waitlist_blocked_leads`, so a join again
      // is blocked again, for 12 months from the block, until a founder lifts it or the account goes.
      kept: `A name and an email, each sealed, and a short fingerprint of the words agreed to, for ${String(waitlist)} days from the last join or until the email is taken off the list. Once a founder invites them, the invite's code too, sealed, until the note with it is recorded as sent, or the entry goes; a fingerprint of the invite's link until it gives a place, is taken back or replaced, or the entry goes; and when the link runs out, who invited them, and whether a founder blocked the entry, until the entry goes. Where a founder blocked an entry, a fingerprint of its email is kept after the entry is taken off the list, only so the block still holds if that email joins again, for at most 12 months from the block or until a founder lifts it. The one welcome note sent on joining, and that note with the invite, are each kept by the email service that sends them, which is based in the United States, while our agreement with it runs and up to 90 days after.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "Long enough to send a welcome note, to send someone their invite, and to keep a founder's block.",
      floors: [],
    },
    {
      class: "metrics",
      kept: `Each point for ${String(metricPoints.days)} days, and totals with nobody on them: by the minute for ${String(minuteRollups.days)} days, by the hour for ${String(hourRollups.days)} days, and a day per market for ${String(metricRollups.months)} months, merged so no row has fewer than 5 people behind it. Counts a state report asks for stay ${String(legalCounters.months)} months.`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis: "A period chosen for this service.",
      floors: [],
    },
    {
      class: "spend_totals",
      kept: `What the service spent, summed over everyone: each day for 35 days, then each month for ${String(metricRollups.months)} months, merged so no row has fewer than 5 people behind it. A deletion moves its person's share to a row with nobody on it.`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis:
        "So what the service costs can be checked against its bills (observability decisions OV4 and OV6).",
      floors: [],
    },
    {
      class: "operator_alerts",
      kept: "Which of the operators' alert rules fired, for which market and when, as codes and numbers, for 13 months. Never a person.",
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis:
        "So the people running the service can see what paged them and when (observability decision OV13).",
      floors: [],
    },
    {
      class: "usage_totals",
      kept: `How many people used it and how, per market and day, and how each month's sign-ups kept coming back, for ${String(metricRollups.months)} months. Never a person: a group of fewer than 5 is merged into a larger one first.`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis:
        "The service's own figures, from counts with nobody on them (observability decision OV9).",
      floors: [],
    },
  ];
}

/** The schedule for a place that says nothing of its own, and the rows anywhere that differ. */
export function publishedSchedule(
  plane: ControlPlane
): PublicStatement["retention"] {
  const base = ownEntry(plane.markets, "__default__");
  const rowsOf = (market: MarketConfig | undefined) =>
    z
      .array(scheduleRowSchema)
      .parse([
        ...(market ? retentionSchedule(market) : []),
        ...recordsWithNoAccount(),
      ]);
  const schedule = rowsOf(base);
  const expected = new Map(
    schedule.map((row) => [row.class, JSON.stringify(row)])
  );
  return {
    schedule,
    differences: realMarkets(plane).flatMap(([market, config]) => {
      const rows = rowsOf(config).filter(
        (row) => JSON.stringify(row) !== expected.get(row.class)
      );
      return rows.length === 0 ? [] : [{ market, rows }];
    }),
  };
}

/**
 * Where saying nothing is kept would be true: the market asks to say it, every model vendor on
 * its chain has it active for us, and any sign-off its law needs is in force. The doctor fails
 * a market that asks with less, and this is why the page would not say it either way.
 */
function marketsWithZeroRetention(world: PolicyWorld) {
  return realMarkets(world.plane).flatMap(([id, market]) => {
    if (market.retention.mode !== "zdr") return [];
    const chain = llmAdaptersHoldingWords(world, id);
    const everyVendor =
      chain.length > 0 &&
      chain.every(
        (adapter) =>
          world.catalog.get(adapter)?.handling?.retention.zdr.activeForUs ===
          true
      );
    const needs = market.retention.zeroClaimNeeds;
    return everyVendor && (needs === undefined || signoffHolds(world, needs))
      ? [id]
      : [];
  });
}

function crisisLines(plane: ControlPlane) {
  const byResource = new Map<string, string[]>();
  for (const [id, market] of realMarkets(plane)) {
    const resource = market.safety.crisisResource;
    if (resource === null) continue;
    byResource.set(resource, [...(byResource.get(resource) ?? []), id]);
  }
  return [...byResource].map(([resource, markets]) => ({ resource, markets }));
}

/**
 * Whether a vendor is its operator's own, in the sense a person would mean. A bucket or a
 * collector set up in an account with a cloud provider is seen by that provider, whatever the
 * code calls it, and only one an operator says they run themselves is not.
 */
function runsItself(handling: DataHandling) {
  const { kind, hostedIn } = handling.vendor;
  return kind === "first-party" && hostedIn !== "operator-account";
}

/** A channel it can carry and everything else a market cannot run without, right now. */
function canServePeople(world: PolicyWorld, marketId: string) {
  const everyone = { betaAllowlisted: true, internalSubject: true };
  const market = ownEntry(world.plane.markets, marketId);
  if (!market) return false;
  const carries = channelIdSchema.options.some(
    (channel) =>
      market.channels[channel]?.enabled === true &&
      resolveChain(world, marketId, "channel", { ...everyone, channel }).chain
        .length > 0
  );
  return (
    carries &&
    world.plane.requiredPorts
      .filter((port) => port !== "channel")
      .every(
        (port) => resolveChain(world, marketId, port, everyone).chain.length > 0
      )
  );
}

export function publicStatement(world: PolicyWorld): PublicStatement {
  const { plane } = world;
  const lines = vendorLines(world);
  const standings = realMarkets(plane).map(
    ([id]) => [id, standingOf(world, id)] as const
  );
  const withStatus = (status: string) =>
    standings.filter(([, standing]) => standing === status).map(([id]) => id);
  // A market set open that nothing can carry serves nobody, so it is not open to anyone.
  const serving = (status: string) =>
    withStatus(status).filter((id) => canServePeople(world, id));
  const canOpen = realMarkets(plane).filter(
    ([id]) => !closedStatuses.has(standingOf(world, id))
  );
  const servingWith = (feature: "eqModes" | "momentFollowUps") =>
    [...serving("live"), ...serving("beta")].filter(
      (id) => ownEntry(plane.markets, id)?.features[feature] === true
    );
  return {
    generatedAt: world.now,
    policyVersion: world.policyVersion,
    productName: plane.product.name,
    pages: { ...plane.pages },
    host: { ...plane.host },
    // The cell's public facts alone, by name. A setting the deployment's cell carries for the
    // server's own use (`placesAtInternal`, CBA9) is no part of the statement, and the web app
    // reads this strictly: while the whole cell was copied, /trust answered an error on the
    // server, where that setting is on (from v0.33.34 until the live fault of 2026-12-11).
    cell: {
      id: plane.cell.id,
      atRest: plane.cell.atRest,
      metadata: plane.cell.metadata,
      backups: plane.cell.backups,
      infrastructure: plane.cell.infrastructure,
    },
    markets: {
      live: serving("live"),
      beta: serving("beta"),
      internal: withStatus("internal").length,
      waitlist: withStatus("waitlist").length,
      closed: standings.filter(([, standing]) => closedStatuses.has(standing))
        .length,
    },
    vendors: lines.filter((line) => !runsItself(line.handling)),
    quickDecisionVendors: quickDecisionVendorsOf(world),
    ownSystems: lines.filter((line) => runsItself(line.handling)),
    retention: publishedSchedule(plane),
    zeroRetentionMarkets: marketsWithZeroRetention(world),
    noTrainingRequiredEverywhere:
      canOpen.length > 0 &&
      canOpen.every(([, market]) => market.dataPolicy.requireNoTraining),
    disclosure: {
      first: onboardingText(plane, "disclosure"),
      daily: noticeText(plane, "daily"),
      reminder: noticeText(plane, "reminder"),
      reminderAfterHours: reminderAfterMs / (60 * 60 * 1000),
      sincere: noticeText(plane, "sincere"),
      groupNote: onboardingText(plane, "groupNote"),
      ownWording: realMarkets(plane)
        .filter(
          ([, market]) =>
            Object.keys(market.notices).length > 0 ||
            fillName(plane, market.disclosure) !==
              onboardingText(plane, "disclosure")
        )
        .map(([id]) => id),
    },
    crisis: {
      heading: fillName(plane, plane.copy.crisisProtocol.heading),
      body: plane.copy.crisisProtocol.body.map((line) => fillName(plane, line)),
      lines: crisisLines(plane),
      marketsWithNoLine: canOpen.filter(
        ([, market]) => market.safety.crisisResource === null
      ).length,
    },
    replies: {
      readFor: servingWith("eqModes"),
      followUps: servingWith("momentFollowUps"),
    },
    injectionSuite: {
      attacks: injectionRecord.attacks,
      kinds: injectionRecord.kinds,
      pitchEmails: injectionRecord.pitchEmails,
      actions: injectionRecord.actions,
      actionsUnasked: injectionRecord.actionsUnasked,
      generatedCases: injectionRecord.generatedCases,
      pairsCovered: injectionRecord.pairsCovered,
      pairs: injectionRecord.pairs,
      openGaps: injectionRecord.openGaps,
    },
  };
}

// What an operator sees -------------------------------------------------------------------

const adapterRecordSchema = z.strictObject({
  id: z.string(),
  port: portIdSchema,
  status: z.enum(["built", "planned"]),
  devOnly: z.boolean(),
  family: z.string().nullable(),
  /** Names only, never values. */
  requiredEnv: z.array(z.string()),
  optionalEnv: z.array(z.string()),
  available: z.boolean(),
  missingEnv: z.array(z.string()),
  /** Switched off for every market. A market can switch it off for itself as well. */
  killed: z.boolean(),
  /** How many markets list it, whatever each of them decides. */
  listedBy: z.number(),
  handling: z.nullable(dataHandlingSchema),
  declarationIssues: z.array(z.string()),
});

export const adapterRecordsSchema = z.strictObject({
  policyVersion: z.string(),
  adapters: z.array(adapterRecordSchema),
});
export type AdapterRecord = z.infer<typeof adapterRecordSchema>;

/** What `pnpm ctl explain` knows about each adapter, for the operator console. */
export function adapterRecords(world: PolicyWorld) {
  const { plane } = world;
  const everywhere = Object.keys(plane.markets);
  return {
    policyVersion: world.policyVersion,
    adapters: [...world.catalog.values()].map(
      ({ adapter, handling, declarationIssues }): AdapterRecord => {
        const availability = adapter.availability(
          world.envFor?.(adapter) ?? {}
        );
        return {
          id: adapter.id,
          port: adapter.port,
          status: adapter.status,
          devOnly: adapter.devOnly,
          family: adapter.family ?? null,
          requiredEnv: [...adapter.requiredEnv],
          optionalEnv: [...adapter.optionalEnv],
          available: availability.available,
          missingEnv: availability.available
            ? []
            : [...availability.missingEnv],
          // No market is asked: a market's own switch cannot turn this one back on.
          killed: Object.hasOwn(plane.adapters, adapter.id)
            ? plane.adapters[adapter.id]?.enabled === false
            : false,
          listedBy: everywhere.filter((market) =>
            listedOn(plane, market, adapter.port, adapter.id)
          ).length,
          handling: handling ?? null,
          declarationIssues: [...declarationIssues],
        };
      }
    ),
  };
}
