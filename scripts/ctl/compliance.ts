/**
 * `pnpm ctl compliance`, `signoff`, `incident` and `rollout`. Everything here prints names,
 * dates and sources. Nothing sends anything. What it shows are research readings for counsel
 * and not legal advice, and it says so wherever it prints them.
 */
import {
  dayOf,
  ceilingOf,
  marketBlockers,
  marketStanding,
} from "@core/compliance/ladder";
import { incidentClocks, whoMustBeTold } from "@core/compliance/incident";
import type { IncidentClock } from "@core/compliance/incident";
import { obligationLines, rolloutLines } from "@core/compliance/report";
import type { ObligationLine } from "@core/compliance/report";
import { obligationKey, unreviewedRegimeId } from "@core/compliance/regime";
import {
  attestationExpiresAt,
  attestationProblems,
  chainCandidates,
  ownEntry,
} from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { retentionGaps } from "@core/control-plane/chain";
import { marketForCountry } from "@core/control-plane/market-resolution";
import { portIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { regimeTable } from "@config/regimes";
import { isAuditCode } from "@core/audit/events";
import type { AuditEventInput } from "@core/audit/events";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import {
  closeIncident,
  listIncidents,
  noteIncidentNotified,
  openIncident,
  recordSignoff,
  revokeSignoffs,
} from "@db/services/compliance";
import type { ComplianceAfterWrite } from "@db/services/compliance";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

const notAdvice =
  "These are research readings for counsel, not legal advice. Nothing here says a law is satisfied.";

/** What "met" means on a control. A person reading this could take it for something stronger. */
const automatedMeans =
  "An obligation met by a control means its named test passed when `pnpm check:controls` last ran in CI. This report reads the config and runs nothing, so it is not a live check.";

const dayMs = 24 * 60 * 60 * 1000;

/** How long a sign-off can run. Longer than a year and nobody will remember giving it. */
const longestSignoffDays = 366;

export interface ComplianceContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly actor: string;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly now: () => number;
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
}

function isWebAddress(text: string) {
  try {
    const { protocol, hostname } = new URL(text);
    return (protocol === "https:" || protocol === "http:") && hostname !== "";
  } catch {
    return false;
  }
}

/** What a row on the ledger can hold of a name: a code, with no slash and no spaces. */
function ledgerCode(value: string) {
  const code = value.replaceAll("/", ":");
  return isAuditCode(code) ? code : "unspecified";
}

/**
 * The same change on the ledger, in the same transaction. A sign-off or an incident is what an
 * auditor asks to see, and without the ledger's key the rows still say what happened, as a
 * config change's do: `control_plane_override_audit`, written with them, says who and why.
 */
function onTheLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: ComplianceContext<TQuery, TSchema>,
  events: (written: {
    readonly id: string;
  }) => readonly Omit<AuditEventInput, "actor" | "target">[],
  withTarget = false
): ComplianceAfterWrite<TQuery, TSchema> {
  return async (transaction, written) => {
    const { keyring } = readAuditKeyring(context.readEnv, context.production);
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (const event of events(written)) {
      await appendAuditEvent(
        transaction,
        {
          ...event,
          actor: { kind: "operator", id: keyring ? context.actor : undefined },
          ...(withTarget && keyring
            ? { target: { kind: "incident", id: written.id } }
            : undefined),
        },
        { keyring, now: context.now }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
}

function needsDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: ComplianceContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "No database is configured, so nothing can be recorded. Set DATABASE_URL."
    );
  }
  return context.database;
}

/** A market by its id, or a country by its code, which is what people tend to type. */
function marketIdFrom(plane: ControlPlane, given: string | undefined) {
  if (!given) throw new UsageError("This needs --market.");
  const lower = given.toLowerCase();
  if (ownEntry(plane.markets, lower)) return lower;
  const viaCountry = /^[A-Za-z]{2}$/u.test(given)
    ? marketForCountry(plane, given.toUpperCase())
    : undefined;
  if (viaCountry) return viaCountry;
  throw new UsageError(
    `Unknown market "${given}". pnpm ctl rollout lists them.`
  );
}

// compliance ------------------------------------------------------------------

/** Every adapter a market lists, and each attestation one of them rests on. */
function attestationsFor(world: PolicyWorld, marketId: string) {
  const seen = new Set<string>();
  return portIdSchema.options.flatMap((port) =>
    chainCandidates(world.plane, marketId, port).flatMap(({ adapter }) => {
      const handling = world.catalog.get(adapter)?.handling;
      if (!handling) return [];
      const problems = attestationProblems(
        handling,
        world.plane.attestations,
        world.now
      );
      return handling.requiredAttestations.flatMap((required) => {
        if (seen.has(required.id)) return [];
        seen.add(required.id);
        const recorded = ownEntry(world.plane.attestations, required.id);
        return [
          {
            id: required.id,
            check: required.check,
            expected: required.expected,
            recorded: recorded?.value ?? null,
            by: recorded?.by ?? null,
            at: recorded?.at ?? null,
            // Stops counting at the end of this day. The check is due by then.
            due: recorded ? dayOf(attestationExpiresAt(recorded.at)) : null,
            problem:
              problems.find((problem) => problem.id === required.id)?.code ??
              null,
            denies: adapter,
          },
        ];
      });
    })
  );
}

const standingWords: Readonly<Record<ObligationLine["standing"], string>> = {
  met: "met",
  blocks_beta_and_live: "BLOCKS beta and live",
  blocks_live: "BLOCKS live",
  blocks_nothing_yet: "blocks nothing yet",
  open_not_blocking: "open, not blocking",
  proposed: "proposed",
};

function printObligation(print: (line: string) => void, line: ObligationLine) {
  print(
    `  ${line.key} [${line.category}]: ${standingWords[line.standing]}${line.waitsOn ? `, waits on ${line.waitsOn}` : ""}`
  );
  print(`      ${line.evidence}`);
  print(
    `      source ${line.source}, read ${line.retrieved}, review by ${line.reviewBy}, confidence ${line.confidence}${line.needsCounsel ? ", needs counsel" : ""}`
  );
}

export async function runCompliance<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: ComplianceContext<TQuery, TSchema>,
  world: PolicyWorld,
  options: {
    readonly market: string | undefined;
    readonly json: boolean;
    readonly forStatus: string | undefined;
  }
) {
  const marketId = marketIdFrom(world.plane, options.market);
  const market = ownEntry(world.plane.markets, marketId);
  if (!market) throw new UsageError(`Unknown market "${marketId}".`);
  if (
    options.forStatus !== undefined &&
    options.forStatus !== "beta" &&
    options.forStatus !== "live"
  ) {
    throw new UsageError("--for takes beta or live.");
  }

  const blockers = marketBlockers(world, marketId);
  const ceiling = ceilingOf(blockers);
  const standing = marketStanding(world, marketId);
  const lines = obligationLines(world, regimeTable, market);
  const signoffs = (world.signoffs ?? []).filter((signoff) =>
    lines.some((line) => line.key === signoff.obligation)
  );
  const attestations = attestationsFor(world, marketId);
  const retention = retentionGaps(world, marketId);
  const today = dayOf(world.now);
  const allows = {
    beta: ceiling !== "waitlist",
    live: ceiling === "live",
  };
  const report = {
    market: marketId,
    status: market.status,
    standing: standing.status,
    heldBecause: standing.heldBecause ?? null,
    wave: market.wave,
    target: market.target ?? null,
    reviewBy: market.reviewBy ?? null,
    countries: market.countries,
    regimes: market.regimes,
    holds: market.holds,
    allows,
    blocks: {
      betaAndLive: blockers.inForce.map((entry) => entry.key),
      live: blockers.dueSoon.map((entry) => entry.key),
      later: blockers.later.map((entry) => entry.key),
    },
    obligations: lines,
    waitingOn: {
      code: lines
        .filter(
          (line) =>
            line.standing === "blocks_beta_and_live" && line.waitsOn === "code"
        )
        .map((line) => line.key),
      founder: lines
        .filter(
          (line) =>
            line.standing === "blocks_beta_and_live" &&
            line.waitsOn === "founder"
        )
        .map((line) => line.key),
      counsel: lines
        .filter(
          (line) =>
            line.standing === "blocks_beta_and_live" &&
            line.waitsOn === "counsel"
        )
        .map((line) => line.key),
    },
    signoffs: signoffs.map((signoff) => ({
      ...signoff,
      inForce: signoff.expiresOn >= today,
    })),
    attestations,
    vendorRetentionGaps: retention,
    blocksInConfig: {
      accountAutomation: market.accountAutomation,
      payments: market.payments.modes,
      retention: market.retention,
      age: market.age,
      proactive: market.proactive,
      disclosure: market.disclosure,
      decline: market.decline,
      crisisResource: market.safety.crisisResource,
    },
    note: notAdvice,
    automatedMeans,
  };

  if (options.json) {
    context.print(JSON.stringify(report, null, 2));
  } else {
    const { print } = context;
    print(
      `market ${marketId}: set to ${market.status}, standing at ${standing.status}, wave ${String(market.wave ?? "none")}${market.target ? `, going to ${market.target} first` : ""}, review by ${market.reviewBy ?? "never"}`
    );
    print(notAdvice);
    print(automatedMeans);
    if (standing.heldBecause) print(`held because ${standing.heldBecause}.`);
    if (market.regimes.includes(unreviewedRegimeId)) {
      print(
        "Nobody has reviewed this market's local law, and it cannot leave waitlist until real regimes replace that placeholder. A sign-off cannot do it."
      );
    }
    for (const hold of market.holds) {
      print(`held: ${hold.reason}${hold.source ? ` (${hold.source})` : ""}`);
    }
    print(
      `can be beta today: ${allows.beta ? "yes" : "no"}. can be live today: ${allows.live ? "yes" : "no"}.`
    );
    print(
      `blocks beta and live: ${String(blockers.inForce.length)}. blocks live: ${String(blockers.dueSoon.length)}. blocks nothing yet: ${String(blockers.later.length)}. met and blocking: ${String(blockers.met.length)}.`
    );
    // What stands between this market and the status asked for, by who has to act (decision LB9).
    const asked = options.forStatus ?? "beta";
    const inTheWay = lines.filter(
      (line) =>
        line.standing === "blocks_beta_and_live" ||
        (asked === "live" && line.standing === "blocks_live")
    );
    const count = (who: string) =>
      String(inTheWay.filter((line) => line.waitsOn === who).length);
    print(
      `for ${asked}, left for code: ${count("code")}. left for the founder: ${count("founder")}. left for counsel: ${count("counsel")}.`
    );
    print("");
    const order: readonly ObligationLine["standing"][] = [
      "blocks_beta_and_live",
      "blocks_live",
      "blocks_nothing_yet",
      "open_not_blocking",
      "met",
      "proposed",
    ];
    for (const group of order) {
      const inGroup = lines.filter((line) => line.standing === group);
      if (inGroup.length === 0) continue;
      print(`${standingWords[group]} (${String(inGroup.length)}):`);
      for (const line of inGroup) printObligation(print, line);
    }
    print("");
    print(`sign-offs: ${signoffs.length === 0 ? "none" : ""}`);
    for (const signoff of signoffs) {
      print(
        `  ${signoff.obligation}: ${signoff.by}, ${signoff.expiresOn < today ? "EXPIRED on" : "until"} ${signoff.expiresOn}, evidence ${signoff.evidence}`
      );
    }
    print(
      `attestations this market rests on: ${attestations.length === 0 ? "none" : ""}`
    );
    for (const attestation of attestations) {
      print(
        `  ${attestation.id}: ${attestation.recorded ?? "not recorded"}${attestation.at ? `, checked ${attestation.at} by ${attestation.by ?? "nobody"}, due again by ${attestation.due ?? ""}` : ""}${attestation.problem ? `, ${attestation.problem}: denies ${attestation.denies}` : ""}`
      );
      print(
        `      check ${attestation.check}. It must read "${attestation.expected}".`
      );
    }
    print(
      `vendors with no limit on what they keep: ${retention.length === 0 ? "none here" : ""}`
    );
    for (const gap of retention) {
      print(
        gap.standing === "on_exception"
          ? `  ${gap.adapter}: a person's words go to it for ${gap.families.join(", ")}, on the open-retention exception, at status internal only. No zero-retention agreement is recorded.`
          : `  ${gap.adapter}: kept off a person's words for ${gap.families.join(", ")}, and the next on the chain answers. No zero-retention agreement is recorded.`
      );
    }
    print("in config:");
    print(`  accountAutomation ${market.accountAutomation}`);
    print(`  payments ${market.payments.modes.join(", ")}`);
    print(
      `  retention ${market.retention.mode}, messages ${String(market.retention.messagesDays)} days${market.retention.basis ? ` (${market.retention.basis})` : ""}`
    );
    print(
      `  age ${String(market.age.legal)}+, ${market.age.assurance}, unverified ${market.age.unverifiedMode}${market.age.effectiveFrom ? ` from ${market.age.effectiveFrom}` : ""}`
    );
    print(
      `  proactive promotional ${market.proactive.promotional}, quiet ${market.proactive.quietHours.start} to ${market.proactive.quietHours.end}`
    );
    print(`  disclosure "${market.disclosure}"`);
    print(`  decline ${market.decline.mode}`);
    print(`  crisis ${market.safety.crisisResource ?? "nobody confirmed yet"}`);
  }

  const setAbove =
    (market.status === "beta" && !allows.beta) ||
    (market.status === "live" && !allows.live);
  const wanted = options.forStatus;
  if (
    setAbove ||
    (wanted === "beta" && !allows.beta) ||
    (wanted === "live" && !allows.live)
  ) {
    throw new RefusedError("");
  }
}

// signoff ---------------------------------------------------------------------

function obligationFrom(key: string | undefined) {
  if (!key)
    throw new UsageError("signoff needs --obligation <regime/obligation>.");
  const [regimeId, obligationId] = key.split("/");
  const regime = regimeTable.find((candidate) => candidate.id === regimeId);
  const obligation = regime?.obligations.find(
    (candidate) => candidate.id === obligationId
  );
  if (!regime || !obligation) {
    throw new UsageError(
      `"${key}" is not an obligation. pnpm ctl compliance --market <id> lists them.`
    );
  }
  return { key: obligationKey(regime.id, obligation.id), regime, obligation };
}

function checkedExpiry(raw: string | undefined, now: number) {
  if (!raw) throw new UsageError("signoff needs --expires YYYY-MM-DD.");
  const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(raw)
    ? Date.parse(`${raw}T00:00:00Z`)
    : Number.NaN;
  if (Number.isNaN(parsed) || dayOf(parsed) !== raw) {
    throw new UsageError("--expires takes a real date, as YYYY-MM-DD.");
  }
  const today = dayOf(now);
  if (raw <= today) {
    throw new RefusedError(
      `A sign-off that ends by ${today} would count for nothing.`
    );
  }
  if (parsed - now > longestSignoffDays * dayMs) {
    throw new RefusedError(
      `A sign-off can run for at most ${String(longestSignoffDays)} days, so someone looks at it again.`
    );
  }
  return raw;
}

export async function runSignoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: ComplianceContext<TQuery, TSchema>,
  options: {
    readonly obligation: string | undefined;
    readonly by: string | undefined;
    readonly evidence: string | undefined;
    readonly expires: string | undefined;
    readonly reason: string | undefined;
    readonly revoke: boolean;
  }
) {
  const { key } = obligationFrom(options.obligation);
  if (options.revoke) {
    const reason = options.reason?.trim();
    if (!reason) throw new UsageError("--revoke needs --reason.");
    const { revoked } = await refusedIfUnreachable(
      revokeSignoffs(
        needsDatabase(context),
        {
          obligation: key,
          actor: context.actor,
          reason,
        },
        onTheLedger(context, () => [
          {
            type: "signoff.expired",
            rule: ledgerCode(key),
            reasonCode: "withdrawn",
          },
        ])
      )
    );
    if (revoked === 0) throw new RefusedError(`Nothing is signed on ${key}.`);
    context.print(`${key}: ${String(revoked)} sign-off(s) withdrawn.`);
    return;
  }
  // It is a placeholder for work nobody did, so no signature can stand in for the work.
  if (key.startsWith(`${unreviewedRegimeId}/`)) {
    throw new RefusedError(
      "local-law-unreviewed cannot be signed off. Replace it on the market with real regimes, which takes a reviewed change."
    );
  }
  const by = options.by?.trim();
  const evidence = options.evidence?.trim();
  if (!by) throw new UsageError("signoff needs --by, naming who signed.");
  if (!evidence) {
    throw new UsageError(
      "signoff needs --evidence: where someone can read it."
    );
  }
  if (!isWebAddress(evidence)) {
    throw new UsageError(
      "signoff needs --evidence to be a link, with http or https, so someone can go and read it."
    );
  }
  const expiresOn = checkedExpiry(options.expires, context.now());
  const reason = options.reason?.trim();
  // A sign-off opens a market, so unlike a kill it waits for the key that says it is real.
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  if (!keyring?.signingKey) {
    throw new RefusedError(
      "A sign-off has to be signed, and there is no AUDIT_SIGNING_KEY here, so nothing was recorded."
    );
  }
  await refusedIfUnreachable(
    recordSignoff(
      needsDatabase(context),
      {
        obligation: key,
        by,
        evidence,
        expiresOn,
        actor: context.actor,
        keyring,
        reason:
          reason === undefined || reason === ""
            ? `Signed off by ${by}`
            : reason,
      },
      onTheLedger(context, () => [
        {
          type: "signoff.recorded",
          rule: ledgerCode(key),
          decision: ledgerCode(`until:${expiresOn}`),
        },
      ])
    )
  );
  context.print(
    `${key}: signed off by ${by} until ${expiresOn}. Recorded by ${context.actor}, with an audit row.`
  );
}

// incident --------------------------------------------------------------------

/** A short note about what happened, and never anyone's words or address. */
function checkedSummary(raw: string | undefined) {
  const summary = raw?.trim();
  if (!summary) {
    throw new UsageError("incident open needs --summary, in your own words.");
  }
  if (summary.length > 500) {
    throw new UsageError("--summary is at most 500 characters.");
  }
  if (/\d[\d\s().-]{6,}\d|[^\s@]+@[^\s@]+\.[^\s@]+/u.test(summary)) {
    throw new RefusedError(
      "A summary names no person: leave out phone numbers, email addresses and long numbers."
    );
  }
  return summary;
}

function checkedNoticedAt(raw: string | undefined, now: number) {
  if (raw === undefined) return now;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    throw new UsageError("--noticed takes a time, as 2026-11-05T09:30:00Z.");
  }
  if (parsed > now + 60_000) {
    throw new RefusedError(
      "An incident cannot have been noticed in the future."
    );
  }
  return parsed;
}

function clocksFor(
  plane: ControlPlane,
  markets: readonly string[],
  noticedAt: number
) {
  return incidentClocks({
    regimes: regimeTable,
    markets: markets.flatMap((id) => {
      const market = ownEntry(plane.markets, id);
      return market ? [{ id, regimes: market.regimes }] : [];
    }),
    noticedAt,
  });
}

function whenWords(clock: IncidentClock, now: number) {
  if (clock.deadlineAt === null) return "no fixed figure";
  const left = clock.deadlineAt - now;
  const iso = new Date(clock.deadlineAt).toISOString();
  return left < 0 ? `${iso} OVERDUE` : iso;
}

function printClocks(
  print: (line: string) => void,
  clocks: readonly IncidentClock[],
  now: number
) {
  print("  who must be told, soonest first. Nothing is sent from here.");
  print(`  ${notAdvice}`);
  if (clocks.length === 0) {
    print("  no regime on these markets states a clock.");
  }
  for (const clock of clocks) {
    print(`  ${whenWords(clock, now)}: ${clock.to}`);
    print(
      `      ${clock.words} [${clock.obligation}, ${clock.markets.join(", ")}], ${clock.source}`
    );
  }
}

export async function runIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: ComplianceContext<TQuery, TSchema>,
  plane: ControlPlane,
  action: string | undefined,
  options: {
    readonly id: string | undefined;
    readonly markets: string | undefined;
    readonly noticed: string | undefined;
    readonly summary: string | undefined;
    readonly reason: string | undefined;
    readonly to: string | undefined;
    readonly json: boolean;
  }
) {
  const now = context.now();
  const database = needsDatabase(context);
  switch (action) {
    case "open": {
      const markets = [
        ...new Set(
          (options.markets ?? "")
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry !== "")
            .map((entry) => marketIdFrom(plane, entry))
        ),
      ];
      if (markets.length === 0) {
        throw new UsageError("incident open needs --markets us,in.");
      }
      const summary = checkedSummary(options.summary);
      const noticedAt = checkedNoticedAt(options.noticed, now);
      const clocks = clocksFor(plane, markets, noticedAt);
      const row = await refusedIfUnreachable(
        openIncident(
          database,
          {
            markets,
            noticedAt: new Date(noticedAt),
            summary,
            actor: context.actor,
          },
          onTheLedger(
            context,
            () => [
              {
                type: "incident.opened",
                itemCount: markets.length,
                market: markets.length === 1 ? markets[0] : undefined,
              },
              ...clocks.map((clock) => ({
                type: "incident.clock_set" as const,
                rule: ledgerCode(clock.obligation),
                decision:
                  clock.deadlineAt === null
                    ? "no_number"
                    : ledgerCode(new Date(clock.deadlineAt).toISOString()),
              })),
            ],
            true
          )
        )
      );
      if (options.json) {
        context.print(
          JSON.stringify(
            {
              ...row,
              clocks,
              whoMustBeTold: whoMustBeTold(clocks),
              note: notAdvice,
            },
            null,
            2
          )
        );
        return;
      }
      context.print(
        `incident ${row.id}: open, noticed ${new Date(noticedAt).toISOString()}, markets ${markets.join(", ")}`
      );
      printClocks(context.print, clocks, now);
      return;
    }
    case "list": {
      const rows = await refusedIfUnreachable(listIncidents(database));
      const incidents = rows.map((row) => ({
        row,
        // A vendor's account is nobody's data, so no regime's clock runs on it.
        clocks:
          row.closedAt || row.kind !== "breach"
            ? []
            : clocksFor(plane, row.markets, row.noticedAt.getTime()),
      }));
      if (options.json) {
        context.print(
          JSON.stringify(
            incidents.map(({ row, clocks }) => ({
              id: row.id,
              markets: row.markets,
              noticedAt: row.noticedAt,
              summary: row.summary,
              openedBy: row.openedBy,
              openedAt: row.openedAt,
              closedAt: row.closedAt,
              closedBy: row.closedBy,
              closedReason: row.closedReason,
              clocks,
              whoMustBeTold: whoMustBeTold(clocks),
            })),
            null,
            2
          )
        );
        return;
      }
      if (incidents.length === 0) context.print("no incidents on record.");
      for (const { row, clocks } of incidents) {
        context.print(
          `incident ${row.id}: ${row.closedAt ? `closed ${row.closedAt.toISOString()} by ${row.closedBy ?? "nobody"}` : "OPEN"}, noticed ${row.noticedAt.toISOString()}, markets ${row.markets.join(", ")}, by ${row.openedBy}: ${row.summary}`
        );
        if (!row.closedAt) printClocks(context.print, clocks, now);
      }
      return;
    }
    case "close": {
      if (!options.id) throw new UsageError("incident close needs its id.");
      if (!/^[0-9a-f-]{36}$/u.test(options.id)) {
        throw new UsageError(`"${options.id}" is not an incident's id.`);
      }
      const reason = options.reason?.trim();
      if (!reason) throw new UsageError("incident close needs --reason.");
      const row = await refusedIfUnreachable(
        closeIncident(
          database,
          {
            id: options.id,
            actor: context.actor,
            reason,
          },
          onTheLedger(context, () => [{ type: "incident.closed" }], true)
        )
      );
      if (!row) {
        throw new RefusedError(`No open incident has the id ${options.id}.`);
      }
      context.print(`incident ${row.id}: closed.`);
      return;
    }
    case "notified": {
      if (!options.id) throw new UsageError("incident notified needs its id.");
      if (!/^[0-9a-f-]{36}$/u.test(options.id)) {
        throw new UsageError(`"${options.id}" is not an incident's id.`);
      }
      const to = options.to?.trim();
      if (!to) throw new UsageError("incident notified needs --to <who>.");
      const reason = options.reason?.trim();
      if (!reason) throw new UsageError("incident notified needs --reason.");
      const rows = await refusedIfUnreachable(listIncidents(database));
      const incident = rows.find((row) => row.id === options.id);
      if (!incident || incident.closedAt) {
        throw new RefusedError(`No open incident has the id ${options.id}.`);
      }
      const clocks = clocksFor(
        plane,
        incident.markets,
        incident.noticedAt.getTime()
      );
      const clock = clocks.find((entry) => entry.to === to);
      if (!clock) {
        throw new RefusedError(
          `Nobody called "${to}" is on this incident's list. It lists: ${whoMustBeTold(clocks).join(", ")}.`
        );
      }
      const noted = await refusedIfUnreachable(
        noteIncidentNotified(
          database,
          { id: incident.id, actor: context.actor, to, reason },
          onTheLedger(
            context,
            () => [
              {
                type: "incident.notified",
                rule: ledgerCode(clock.obligation),
                decision: ledgerCode(new Date(now).toISOString()),
              },
            ],
            true
          )
        )
      );
      if (!noted) {
        throw new RefusedError(`No open incident has the id ${options.id}.`);
      }
      context.print(
        `incident ${incident.id}: ${to} told. On the record, and nothing was sent from here.`
      );
      return;
    }
    default:
      throw new UsageError("incident takes open, list, notified or close.");
  }
}

// rollout ---------------------------------------------------------------------

export function runRollout<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: ComplianceContext<TQuery, TSchema>,
  world: Pick<PolicyWorld, "plane" | "now" | "signoffs">,
  json: boolean
) {
  const lines = rolloutLines(world);
  if (json) {
    context.print(JSON.stringify(lines, null, 2));
    return;
  }
  context.print(notAdvice);
  let wave: number | null | undefined;
  for (const line of lines) {
    if (line.wave !== wave) {
      wave = line.wave;
      context.print(
        wave === null ? "no wave planned:" : `wave ${String(wave)}:`
      );
    }
    const heldAt =
      line.standing === line.status
        ? ""
        : `, held at ${line.standing} because ${line.heldBecause ?? "of its country"}`;
    const countries =
      line.countries.length > 1
        ? ` (${String(line.countries.length)} countries)`
        : "";
    const between =
      line.next === null
        ? "nothing is planned past this"
        : line.standingBetween.length === 0
          ? `nothing stands between it and ${line.next}`
          : `to ${line.next}: ${line.standingBetween.join("; ")}`;
    context.print(
      `  ${line.market}${countries}: ${line.status}${heldAt}. ${between}`
    );
  }
}
