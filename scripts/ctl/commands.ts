/**
 * The operator's view of the control plane. Everything here prints names and
 * machine codes, never a secret value. Exit codes: 0 fine, 1 refused or unhealthy,
 * 2 bad usage.
 */
import { overridesWithLocalHelpers } from "@config/stacks";
import { workingDays } from "@config/trips";
import { parseArgs } from "node:util";
import { z } from "zod";
import { subjectHash } from "@agent/lib/messaging/subject";
import { cacheUseOf } from "@compose/cache-terms";
import { probeFlowRoute } from "@compose/flow-route";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import { linqOperator } from "@compose/linq-operator";
import { appendFileSync } from "node:fs";
import { linqWebhookVersion } from "@compose/linq-operator";
import { BotApiError, telegramOperator } from "@compose/telegram-operator";
import type { TelegramBotProfile } from "@compose/telegram-operator";
import { isEphemeralOrigin, publicOriginsOf } from "@core/net/origin";
import { holidaysKnownThrough } from "@core/safety/when-promised";
import { ladderBreaches, marketStanding } from "@core/compliance/ladder";
import type { Signoff } from "@core/compliance/ladder";
import { unmeasuredTrapReading } from "@core/control-plane/attack-evals";
import { resolveChain } from "@core/control-plane/chain";
import type { ChainEntry } from "@core/control-plane/chain";
import { buildAdapterCatalog, ownEntry } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import {
  controlPlaneReferenceIssues,
  runDoctor,
} from "@core/control-plane/doctor";
import type { DoctorReport } from "@core/control-plane/doctor";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  getAtPath,
  overridePathIssue,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import type {
  EffectiveControlPlane,
  OverrideEntry,
} from "@core/control-plane/overrides";
import {
  channelIdSchema,
  jsonObjectSchema,
  jsonValueSchema,
  llmRouteSchema,
  portIdSchema,
  decideFamilySchema,
} from "@core/control-plane/types";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { agentDisplayName, botProfile } from "@core/turn/entry";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import { readAuditKeyring } from "@db/services/audit/keys";
import { inviteCounts, underPlacesLock } from "@db/services/beta";
import {
  listSignoffs,
  openVendorAccountIncidents,
} from "@db/services/compliance";
import {
  listControlPlaneOverrides,
  setControlPlaneOverride,
  unsetControlPlaneOverride,
} from "@db/services/control-plane";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { ageUsage, runAge } from "./age";
import { betaUsage, runBeta } from "./beta";
import { runVendorCountries, vendorCountriesUsage } from "./vendor-countries";
import { addsToAllowlist, allowlistMarketOf } from "@core/beta/invite";
import { runCases } from "./cases";
import { runVendorItems, vendorItemJobsFor } from "./vendor-items";
import { runWaitlistNotify } from "./waitlist";
import { doorIsOpen, openDoor } from "@compose/door";
import { everyBubbleLanded } from "@core/ports/channel";
import { runStatus, statusUsage } from "./status";
import { promptUsage, runPrompt } from "./prompts";
import { statusListCounts } from "@db/services/status";
import { deploymentAdapters } from "@core/telemetry/deployment";
import {
  runCompliance,
  runIncident,
  runRollout,
  runSignoff,
} from "./compliance";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";
import {
  ledgerLines,
  preflightData,
  preflightItems,
  preflightLines,
} from "./preflight";
import { guardSlotsProblem, localGuardUnnamed } from "./guard-slots";
import { probeReach, reachLines } from "./reach";
import {
  rightsUsage,
  runBreakGlass,
  runRightsList,
  runRightsReceipt,
  runErasureList,
  runRightsReplay,
  runRightsSchedule,
} from "./rights";
import {
  runFieldsDrop,
  runFieldsStanding,
  runFieldsUnseal,
  runVaultReseal,
  vaultUsage,
} from "./vault";
import { envFileLines } from "@shared/environment/layers";
import type { EnvFileReport } from "@shared/environment/layers";
import { keysUsage, runKeys } from "./keys";
import {
  costUsage,
  runCostFixed,
  runCostFold,
  runCostInvoice,
  runCostReconcile,
} from "./costs";
import { economicsUsage, runEconomics } from "./economics";
import { alertsUsage, runAlerts } from "./alerts";
import { kpisUsage, runKpis, runKpisExport } from "./kpis";
import {
  exportItems,
  operatorApiItems,
  pagingItems,
  priceItems,
  backupPlaceItems,
  regionItems,
  usageCountItems,
} from "./observability-checks";
import { resourcesUsage, runResources } from "./resources";
import {
  ledgerUsage,
  recordConfigChange,
  runAuditAnchorGap,
  runAuditAnchorImport,
  runAuditCellMove,
  runAuditCheckpoint,
  runAuditExport,
  runAuditVerify,
  runCost,
  runCostTurns,
  runCrisisReport,
  runLegalHold,
  runProvenance,
  runRetention,
  runPortalFunnel,
  runSlo,
  runTrace,
  writeOnTheLedger,
} from "./ledger";

export interface CtlContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly file: ControlPlane;
  readonly registry: readonly AnyAdapterDefinition[];
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
  readonly actor: string;
  /**
   * The actor is the login's own name, as no CTL_ACTOR named one (cold audit 347). On a
   * development machine that is the operator; in a production container it is the image's user
   * ("node"), so a command there that records who ran it is refused until CTL_ACTOR names them
   * (`actorUnnamed`).
   * Absent, as in a test that names its operator, the actor was named.
   */
  readonly actorFromLogin?: boolean | undefined;
  /** Absent when no DATABASE_URL is set. Reads then use the file and env layers. */
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly now: () => number;
  /** How a command reaches a vendor's account API. */
  readonly fetch?: typeof fetch;
  /**
   * The env files' shape and the shell's copies over them, by line number and name only (GDB1,
   * GDB2). Absent, as in a test or a deployment with no env files, the doctor says nothing of them.
   */
  readonly envFiles?: (() => EnvFileReport) | undefined;
}

/**
 * The commands, and their sub-commands, that record nobody as having run them, so they run in
 * production with no CTL_ACTOR (cold audit 347): reads that put no row of an operator on the
 * ledger, the setups a deployment runs on its own, and the nightly backup's list of deletions.
 * Each was read for `context.actor` and holds none. Every other command records who ran it (a set,
 * a sign-off, a hold, an audited read of counts, money or a trace), or may come to, so it fails
 * closed: a new command needs a name until it is read and listed here. `undefined` stands for the
 * command given with no sub-command.
 */
const recordsNobody: ReadonlyMap<
  string,
  ReadonlySet<string | undefined> | "all"
> = new Map<string, ReadonlySet<string | undefined> | "all">([
  ["get", "all"],
  ["explain", "all"],
  ["doctor", "all"],
  ["keys", "all"],
  ["list-markets", "all"],
  ["compliance", "all"],
  ["rollout", "all"],
  ["subject-hash", "all"],
  ["internal", "all"],
  ["telegram", "all"],
  ["imessage", "all"],
  ["audit", new Set(["verify", "checkpoint"])],
  ["rights", new Set(["list", "schedule", "receipt", "erasure-list"])],
  ["incident", new Set(["list"])],
  ["cases", new Set([undefined, "list"])],
  // Where the fields kept at rest stand: counts read from their stored form, nothing written (DAR8).
  ["vault", new Set(["fields"])],
  // The prompt registry's reads write no row; every change it makes names who made it.
  ["prompt", new Set([undefined, "list", "show", "diff"])],
]);

/**
 * The login names nobody: no CTL_ACTOR, in a deployment that says it is production (cold audit
 * 347). The image, `compose.yaml` and the cluster set NODE_ENV=production, and their login is the
 * image's user ("node"). A machine with no NODE_ENV also counts as production for the plane (fail
 * closed), but there, as on a developer's own machine, the login is the operator's own name, so a
 * command runs as it did before this check.
 */
function actorUnnamed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  return (
    context.production &&
    context.actorFromLogin === true &&
    context.readEnv("NODE_ENV") === "production"
  );
}

/** The command names an operator it cannot know: refused before anything is read or written. */
function refuseUnnamedActor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  command: string | undefined,
  first: string | undefined
) {
  if (!actorUnnamed(context)) return;
  const runs = command === undefined ? undefined : recordsNobody.get(command);
  if (runs === "all" || runs?.has(first) === true) return;
  throw new RefusedError(
    `Set CTL_ACTOR to your own name first, so the record says who ran this: docker compose run --rm -e CTL_ACTOR=<your name> ctl ${command ?? "<command>"} ... Nothing was changed or read.`
  );
}

/** Who can tell a real sign-off from a row someone typed in. Without it, nothing counts. */
function keyringOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  return readAuditKeyring(context.readEnv, context.production).keyring;
}

const usage = `Usage: pnpm ctl <command>

  get <path>                        Show the effective value and where it came from
  set <path> <value> --reason "..." Store a validated override (needs a database)
  unset <path> --reason "..."       Remove an override (needs a database)
  explain --market <id> --port <id> Show each adapter and the exact reasons
          [--channel <id>] [--feature <id>] [--route <id>] [--json]
  doctor [--file-only] [--json]     Check every live market resolves its required ports
         [--public-url <origin>]    And that the workflow queue route is shut from out there
  doctor --production [--market id] Every key and sign-off still missing, judged as production.
         [--all] [--before-migrate] Exit 1 on what would stop a server, which comes first and
         [--ledger]                 last; --all lists the notes before markets open, counted
                                    by default; --before-migrate notes migrations not run yet;
                                    --ledger prints the report on standard error and only what
                                    stops it on standard output, for a release's ledger
  list-markets [--json]             Show markets, status and what is on
  compliance --market <id> [--json] Every obligation, what blocks which status, and sign-offs
          [--for beta|live]         Exit non-zero if that status is blocked today
  signoff --obligation <regime/id>  Record a sign-off, with an audit row
          --by "..." --evidence "..." --expires YYYY-MM-DD [--reason "..."]
          [--revoke --reason "..."] Withdraw every sign-off on it
  incident open --markets us,in     Record an incident, compute each regime's clock, list who
          --summary "..." [--noticed <time>]  must be told. It sends nothing
  incident list [--json]            Incidents, with the clocks of those still open
  incident notified <id> --to "..." --reason "..."  Someone on its list was told, by a person
  incident close <id> --reason "..."
  rollout [--json]                  All markets by wave, and what stands before the next status
  subject-hash <channel> <id>       The hash a beta allowlist entry holds for this person
  internal list                     Show the operators this deployment lets into an internal market
  telegram setup [--dry-run]        Set the bot's name, description, about text and commands
          [--webhook <url>]         and, in production, point Telegram at this deployment
  imessage setup [--dry-run]        Set the name and "(AI)" on this line's contact card
  imessage webhook --url <address>  Point Linq at this deployment. Its signing secret goes in
          --env-file <path>         that file and is never printed
  cases [list] [--json]             Signs of work on patients, each with its clock. Exit 1 past one
  cases close <id> --reason "..."
  waitlist notify --market <id> [--send --expect <n>]
                                    Tell a market's list, once, on the chat each place was held
                                    from, that it has opened. Only where counsel's sign-off for
                                    waitlist-notice/number-ownership-<id> is in force and the
                                    market is live; a dry run unless --send, which needs the count
  vendor-items [sweep] [--json]     What we made at ElevenLabs still kept there, from our record;
                                    sweep deletes what is due now. Exit 1 past 48 hours
  vendor-items cleared --kinds sound,music --before <ISO time> --reason <code>
                                    Sound effects and songs someone cleared by hand on its website,
                                    marked cleared in our record after its row is on the ledger.
                                    Sends nothing to the vendor
  payment-rails on|off --market <id> --status <status> --reason "..."
                                    A rail that moves money, such as Stripe's Link, off by
                                    default everywhere. On only in that market at that status
  real-sites on|off --market <id> --reason "..."
                                    The browser on real sites, to the last step before payment.
                                    It applies only while that market stands at internal
${ageUsage}
${betaUsage}
${vendorCountriesUsage}
${ledgerUsage}
${costUsage}
${economicsUsage}
${kpisUsage}
${resourcesUsage}
${alertsUsage}
${rightsUsage}
${vaultUsage}
${statusUsage}
${promptUsage}
${keysUsage}`;

function parseValue(raw: string): JsonValue {
  try {
    return jsonValueSchema.parse(JSON.parse(raw));
  } catch {
    return raw;
  }
}

function requireReason(reason: string | undefined) {
  if (!reason?.trim()) throw new UsageError("--reason is required.");
  return reason.trim();
}

function compositionFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  const { database } = context;
  return createComposition({
    file: context.file,
    registry: context.registry,
    readEnv: context.readEnv,
    production: context.production,
    now: context.now,
    // A read-only view with a warning is what an operator needs during an outage.
    whenUnreadable: "show-what-is-readable",
    readDbOverrides: database
      ? () => listControlPlaneOverrides(database)
      : undefined,
    readSignoffs: database
      ? () => listSignoffs(database, keyringOf(context))
      : undefined,
  });
}

/** Reads still answer without the database, and they must say they did. */
function warnAboutSources<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  composition: Composition,
  effective: EffectiveControlPlane
) {
  for (const issue of composition.source.sourceIssues) {
    context.printError(`warning: ${issue} This shows the file and env only.`);
  }
  for (const layer of effective.rejected) {
    context.printError(
      layer.unreadable
        ? `warning: the ${layer.source} override layer could not be read: ${layer.issues.join("; ")}`
        : `warning: these ${layer.source} overrides were refused, and the rest applied: ${layer.issues.join("; ")}`
    );
  }
}

// get ------------------------------------------------------------------------

function sourceOfPath(effective: EffectiveControlPlane, path: string) {
  const covering = effective.applied.filter(
    (entry) =>
      entry.path === path ||
      path.startsWith(`${entry.path}.`) ||
      entry.path.startsWith(`${path}.`)
  );
  return covering.at(-1)?.source ?? "file";
}

async function runGet<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, path: string | undefined) {
  if (!path) throw new UsageError("get needs a path.");
  const pathIssue = overridePathIssue(path);
  if (pathIssue) throw new UsageError(pathIssue);
  const composition = compositionFor(context);
  const effective = await composition.source.effective();
  warnAboutSources(context, composition, effective);
  const value = getAtPath(controlPlaneTree(effective.plane), path);
  if (value === undefined) throw new RefusedError(`"${path}" is not set.`);
  context.print(JSON.stringify(value, null, 2));
  context.print(`source: ${sourceOfPath(effective, path)}`);
}

// set and unset ---------------------------------------------------------------

/**
 * Refuses a change that does not apply, or that stops another row applying. A stale
 * row already stored is reported, and it never gets in the way of storing a kill.
 */
const statusPath = /^markets\.[^.]+(?:\.status)?$/u;

function validatorFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  changedPath: string,
  signoffs: readonly Signoff[]
) {
  const catalog = buildAdapterCatalog(context.registry);
  const built = (entries: readonly OverrideEntry[]) =>
    buildEffectiveControlPlane({
      file: context.file,
      declarations: context.registry.map((definition) => definition.handling),
      layers: [
        parseEnvOverrides(
          overridesWithLocalHelpers(
            context.readEnv("CONTROL_PLANE_OVERRIDES"),
            context.readEnv("LOCAL_HELPER_MODELS")
          )
        ),
        { source: "db", entries },
      ],
      extraIssues: (plane) => controlPlaneReferenceIssues(plane, catalog),
    });
  const refused = (entries: readonly OverrideEntry[]) =>
    built(entries).rejected.find((layer) => layer.source === "db");
  const breaches = (entries: readonly OverrideEntry[]) =>
    ladderBreaches({
      plane: built(entries).plane,
      now: context.now(),
      signoffs,
    });
  // Judged as the boot judges it, keys included: a vendor with no key here answers nothing.
  const envFor: NonNullable<PolicyWorld["envFor"]> = (adapter) =>
    Object.fromEntries(
      [...adapter.requiredEnv, ...adapter.optionalEnv].map((name) => [
        name,
        context.readEnv(name),
      ])
    );
  /** Each market standing above `internal` whose trap guard would wait on an unmeasured reading. */
  const unmeasuredAbove = (entries: readonly OverrideEntry[]) => {
    const effective = built(entries);
    const world: PolicyWorld = {
      plane: effective.plane,
      policyVersion: effective.version,
      catalog,
      now: context.now(),
      production: context.production,
      envFor,
      signoffs,
    };
    return Object.keys(world.plane.markets).flatMap((market) => {
      const { status } = marketStanding(world, market);
      if (status !== "beta" && status !== "live") return [];
      const reading = unmeasuredTrapReading(world, market);
      return reading ? [{ market, status, ...reading }] : [];
    });
  };
  return (
    entries: readonly OverrideEntry[],
    existing: readonly OverrideEntry[]
  ) => {
    const before = new Set(refused(existing)?.paths ?? []);
    const after = refused(entries);
    const introduced = (after?.paths ?? []).filter(
      (path) => path === changedPath || !before.has(path)
    );
    if (introduced.length > 0) {
      throw new RefusedError(
        `Rejected. The whole config must stay valid:\n  ${(after?.issues ?? []).join("\n  ")}`
      );
    }
    // A status row that would leave a serving market's data in a place its policy does not allow
    // stops the next release at the doctor's backup check (RBB3): 7 December's dead end. Refused
    // here, naming the way that needs no row (CBA6).
    if (context.production && statusPath.test(changedPath)) {
      const stopsOf = (list: readonly OverrideEntry[]) => {
        const { plane } = built(list);
        return new Set(
          backupPlaceItems(plane, plane.cell.backups ?? [])
            .filter((item) => item.stops)
            .map((item) => item.market ?? "")
        );
      };
      const had = stopsOf(existing);
      const stopped = [...stopsOf(entries)].filter((id) => !had.has(id));
      if (stopped.length > 0) {
        throw new RefusedError(
          `Rejected. ${stopped.join(", ")} would serve people whose data this host's backups keep in a place its data policy does not allow, and the next release's doctor stops on it (RBB3). A tester from a country that takes no testers gets a place with pnpm ctl beta accept <w-ref> --reason "...", which seats them in the closed beta's market of places alone where the file allows it; a market of its own takes a reviewed change of the file.`
        );
      }
    }
    // Moving a market up is what compliance is for. The gate would hold it down anyway, so
    // refusing here only stops an operator believing they opened something they did not.
    const already = new Set(breaches(existing).map((entry) => entry.market));
    const newly = breaches(entries).filter(
      (entry) => !already.has(entry.market)
    );
    if (newly.length > 0) {
      throw new RefusedError(
        `Rejected. ${newly
          .map(
            (entry) =>
              `Market "${entry.market}" cannot be ${entry.set} today, because ${entry.because}. pnpm ctl compliance --market ${entry.market} lists what stands in the way.`
          )
          .join("\n  ")}`
      );
    }
    // A market raised past `internal` onto a one-judgment trap reading nobody has measured: its
    // guard would wait on that reading, and the next boot refuses every market (RT4, JE9). Only
    // what this change brings is refused, so a kill or a change elsewhere still goes through.
    const unmeasuredBefore = new Set(
      unmeasuredAbove(existing).map(({ market }) => market)
    );
    const unmeasuredNow = unmeasuredAbove(entries).filter(
      ({ market }) => !unmeasuredBefore.has(market)
    );
    if (unmeasuredNow.length > 0) {
      throw new RefusedError(
        `Rejected. ${unmeasuredNow
          .map(
            ({ market, status, adapter, model, latest }) =>
              `Market "${market}" would stand at ${status} with its trap guard on model "${model}" on "${adapter}", whose trap reading has ${latest ? `not passed (last measured ${latest.at})` : "no attack eval on record"}. Run pnpm eval:attacks --live and the ordinary sets of pnpm eval:decide, and record the pass in attackEvals by a reviewed deploy first.`
          )
          .join("\n  ")}`
      );
    }
  };
}

function requireDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "No database is configured. Set DATABASE_URL, or use CONTROL_PLANE_OVERRIDES for an emergency kill."
    );
  }
  return context.database;
}

async function printDoctorAfterChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  const report = await doctorReport(context);
  context.print(`policy: ${report.policyVersion}`);
  context.print("Running processes pick this up within seconds.");
  // A kill switch must still work when it breaks a market, so this warns.
  printFindings(context, report);
}

/**
 * Whether a plain `set` would turn a payment rail on. Turning one off is any operator's, and
 * turning one on is `payment-rails on`, which names the market and the status (decision BK13).
 */
function setOpensPaymentRails(path: string, value: JsonValue) {
  const parts = path.split(".");
  /** Every value the set would put at this guarded place, with `*` for any market. */
  const valuesAt = (guarded: readonly string[]): readonly JsonValue[] => {
    if (parts.length > guarded.length) return [];
    let found: JsonValue[] = [value];
    for (const [index, key] of guarded.entries()) {
      if (index < parts.length) {
        if (key !== "*" && parts[index] !== key) return [];
        continue;
      }
      found = found.flatMap((node) => {
        const object = jsonObjectSchema.safeParse(node).data;
        if (!object) return [];
        if (key === "*") return Object.values(object);
        const below = object[key];
        return below === undefined ? [] : [below];
      });
    }
    return found;
  };
  return (
    valuesAt(["markets", "*", "features", "paymentRails"]).includes(true) ||
    valuesAt(["markets", "*", "features", "realSiteBrowsing"]).includes(true) ||
    valuesAt(["markets", "*", "payments", "railsAt"]).some(
      (statuses) => Array.isArray(statuses) && statuses.length > 0
    )
  );
}

/** The list of names under a value, by its keys, where there is one. */
function listOf(node: JsonValue | undefined, below: readonly string[]) {
  let at: JsonValue | undefined = node;
  for (const key of below) {
    at = jsonObjectSchema.safeParse(at).data?.[key];
  }
  const listed = z.array(z.string()).safeParse(at);
  return listed.success ? listed.data : undefined;
}

/**
 * Each market's beta allowlist as a set would leave it, for every path that can carry one:
 * `markets`, `markets.<id>`, `markets.<id>.beta` and `markets.<id>.beta.allowlist` (finding 94).
 * Only `markets.<id>.beta[.allowlist]` was read before, so a whole market listed someone.
 */
function allowlistsAfterSet(path: string, value: JsonValue) {
  const parts = path.split(".");
  const found = new Map<string, readonly string[]>();
  if (parts[0] !== "markets" || parts.length > 4) return found;
  const keep = (market: string, list: readonly string[] | undefined) => {
    if (list !== undefined) found.set(market, list);
  };
  const [, market, third] = parts;
  if (market === undefined) {
    for (const [id, node] of Object.entries(
      jsonObjectSchema.safeParse(value).data ?? {}
    )) {
      keep(id, listOf(node, ["beta", "allowlist"]));
    }
    return found;
  }
  if (third === undefined) keep(market, listOf(value, ["beta", "allowlist"]));
  else if (third === "beta" && parts.length === 3)
    keep(market, listOf(value, ["allowlist"]));
  else if (third === "beta" && parts[3] === "allowlist")
    keep(market, listOf(value, []));
  return found;
}

/** A JSON object, or nothing where the value is not one. */
function objectOf(node: JsonValue | undefined) {
  return jsonObjectSchema.safeParse(node).data;
}

/**
 * Each market's `beta.<field>` as a set would leave it, for every path that can carry one, as
 * `allowlistsAfterSet` reads allowlists: `markets`, `markets.<id>`, `markets.<id>.beta`, the field
 * itself, and one key inside it (CBA6).
 */
function betaFieldAfterSet(
  path: string,
  value: JsonValue,
  field: "seats" | "seatsFrom" | "terms"
) {
  const parts = path.split(".");
  const found = new Map<string, JsonValue | undefined>();
  if (parts[0] !== "markets") return found;
  const [, market, third, fourth, fifth] = parts;
  if (market === undefined) {
    for (const [id, node] of Object.entries(objectOf(value) ?? {})) {
      found.set(id, objectOf(objectOf(node)?.beta)?.[field]);
    }
  } else if (third === undefined) {
    found.set(market, objectOf(objectOf(value)?.beta)?.[field]);
  } else if (third === "beta" && fourth === undefined) {
    found.set(market, objectOf(value)?.[field]);
  } else if (third === "beta" && fourth === field && fifth === undefined) {
    found.set(market, value);
  } else if (third === "beta" && fourth === field) {
    // One key inside it: a seat by its subject, or a list's entry by its place.
    found.set(market, { [parts.slice(4).join(".")]: value });
  }
  return found;
}

/**
 * Whether a set seats anyone, or adds a market to the list a market of places alone seats from
 * (CBA6): a seat is given only by `pnpm ctl beta accept`'s place being spent, and the list is the
 * file's alone, so in production `set` can only take them away.
 */
function addsSeats(plane: ControlPlane, path: string, value: JsonValue) {
  for (const [market, next] of betaFieldAfterSet(path, value, "seats")) {
    if (next === undefined) continue;
    const current = ownEntry(plane.markets, market)?.beta.seats ?? {};
    const seats = jsonObjectSchema.safeParse(next).data;
    if (seats === undefined) return true;
    if (
      Object.entries(seats).some(
        ([subject, from]) =>
          !Object.hasOwn(current, subject) || current[subject] !== from
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * What `set` may not write about the closed beta's places in production, whichever path carries it
 * (CBA10 to CBA12), and the way that does, or nothing: the list a market of places alone seats from
 * is the file's alone, either way; and a tester's own terms are `beta set`'s, on the ledger.
 */
function placesRefusal(plane: ControlPlane, path: string, value: JsonValue) {
  for (const [market, next] of betaFieldAfterSet(path, value, "seatsFrom")) {
    if (next === undefined) continue;
    const current = ownEntry(plane.markets, market)?.beta.seatsFrom ?? [];
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      return `the countries ${market} seats from are the file's alone. A kill for one is pnpm ctl beta stop <market> --reason "...", which names only what it takes away.`;
    }
  }
  for (const [market, next] of betaFieldAfterSet(path, value, "terms")) {
    if (next === undefined) continue;
    const current = ownEntry(plane.markets, market)?.beta.terms ?? {};
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      return "a tester's own terms are pnpm ctl beta set's, on the ledger.";
    }
  }
  return undefined;
}

async function runSet<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  path: string | undefined,
  raw: string | undefined,
  reason: string | undefined
) {
  if (!path || raw === undefined) {
    throw new UsageError("set needs a path and a value.");
  }
  const checkedReason = requireReason(reason);
  const pathIssue = overridePathIssue(path);
  if (pathIssue) throw new UsageError(pathIssue);

  const value = parseValue(raw);
  if (setOpensPaymentRails(path, value)) {
    throw new RefusedError(
      path.includes("realSiteBrowsing") ||
        JSON.stringify(value).includes("realSiteBrowsing")
        ? 'Real sites are turned on with pnpm ctl real-sites on --market <id> --reason "...", which says the status it applies at.'
        : 'A payment rail is turned on with pnpm ctl payment-rails on --market <id> --status <status> --reason "...", which names the market and the status it may run at.'
    );
  }
  const database = requireDatabase(context);
  // Letting someone into a beta market goes through an invite and its ledger rows. A local or
  // test database may still list someone directly, as the simulators do (decision LB2).
  const allowlistMarket = allowlistMarketOf(path);
  if (context.production && allowlistMarket !== undefined) {
    const { plane } = await compositionFor(context).source.effective();
    if (
      addsToAllowlist({
        path,
        value,
        current: ownEntry(plane.markets, allowlistMarket)?.beta.allowlist ?? [],
      })
    ) {
      throw new RefusedError(
        `Rejected. Adding someone to the ${allowlistMarket} beta goes through pnpm ctl beta invite, which is single use, capped and on the ledger. set can only take people off.`
      );
    }
  }
  // The same, wherever the path carries an allowlist: a whole market, or every market at once.
  const allowlists = allowlistsAfterSet(path, value);
  if (context.production && allowlists.size > 0) {
    const { plane } = await compositionFor(context).source.effective();
    for (const [market, list] of allowlists) {
      const current = ownEntry(plane.markets, market)?.beta.allowlist ?? [];
      if (list.some((entry) => !current.includes(entry))) {
        throw new RefusedError(
          `Rejected. Adding someone to the ${market} beta goes through pnpm ctl beta invite, which is single use, capped and on the ledger. set can only take people off.`
        );
      }
    }
  }
  if (context.production && path.split(".")[0] === "markets") {
    const { plane } = await compositionFor(context).source.effective();
    if (addsSeats(plane, path, value)) {
      throw new RefusedError(
        "Rejected. A seat in the closed beta's market of places alone is given only by pnpm ctl beta accept, on the ledger and inside the file's ceiling, and the countries it seats from are the file's alone. set can only take seats away."
      );
    }
    const refused = placesRefusal(plane, path, value);
    if (refused !== undefined) {
      throw new RefusedError(`Rejected: ${refused}`);
    }
  }
  const { previous } = await refusedIfUnreachable(
    listSignoffs(database, keyringOf(context)).then((signoffs) =>
      setControlPlaneOverride(
        database,
        { actor: context.actor, reason: checkedReason, path, value },
        validatorFor(context, path, signoffs),
        recordConfigChange(context, { path, value })
      )
    )
  );
  context.print(
    `${path}: ${JSON.stringify(previous ?? null)} -> ${JSON.stringify(value)}`
  );
  await printDoctorAfterChange(context);
}

async function runUnset<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  path: string | undefined,
  reason: string | undefined
) {
  if (!path) throw new UsageError("unset needs a path.");
  const checkedReason = requireReason(reason);
  const database = requireDatabase(context);
  const { removed } = await refusedIfUnreachable(
    listSignoffs(database, keyringOf(context)).then((signoffs) =>
      unsetControlPlaneOverride(
        database,
        { actor: context.actor, reason: checkedReason, path },
        validatorFor(context, path, signoffs),
        recordConfigChange(context, { path })
      )
    )
  );
  if (!removed) throw new RefusedError(`No override is stored at "${path}".`);
  context.print(`${path}: override removed`);
  await printDoctorAfterChange(context);
}

// payment-rails ---------------------------------------------------------------

const railStatuses = ["internal", "beta", "live"] as const;

/**
 * The one way a rail that moves money comes on: in one market, at one status, with a reason, as
 * two audited rows (the statuses first, then the flag, so a write that stops halfway leaves it
 * off). It applies only while the market stands at that status. Off takes the status away, and
 * the flag with the last one. Every check `set` makes applies to each row (decision BK13).
 */
async function runPaymentRails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  action: string | undefined,
  options: {
    readonly market: string | undefined;
    readonly status: string | undefined;
    readonly reason: string | undefined;
  }
) {
  if (action !== "on" && action !== "off") {
    throw new UsageError("payment-rails takes on or off.");
  }
  const market = options.market;
  if (!market) throw new UsageError("payment-rails needs --market <id>.");
  const status = railStatuses.find((known) => known === options.status);
  if (!status) {
    throw new UsageError(
      `payment-rails needs --status ${railStatuses.join(", ")}.`
    );
  }
  const reason = requireReason(options.reason);
  const database = requireDatabase(context);
  const effective = await compositionFor(context).source.effective();
  const current = ownEntry(effective.plane.markets, market);
  if (!current) throw new RefusedError(`"${market}" is not a market.`);
  const was = current.payments.railsAt;
  const statuses =
    action === "on"
      ? [...new Set([...was, status])]
      : was.filter((known) => known !== status);
  const writes: readonly {
    readonly path: string;
    readonly value: JsonValue;
  }[] =
    action === "on"
      ? [
          { path: `markets.${market}.payments.railsAt`, value: statuses },
          { path: `markets.${market}.features.paymentRails`, value: true },
        ]
      : [
          ...(statuses.length === 0
            ? [
                {
                  path: `markets.${market}.features.paymentRails`,
                  value: false,
                },
              ]
            : []),
          { path: `markets.${market}.payments.railsAt`, value: statuses },
        ];
  const signoffs = await refusedIfUnreachable(
    listSignoffs(database, keyringOf(context))
  );
  // A rail that moves money stays off for closed-beta testers, who stand at `internal` with the
  // founders (FD1's exception, the founders' answer (b), CBT2): it opens only where nobody else is,
  // and no live place, spent or not, waits there (CBA14). Counted and written under the market's
  // lock over its places, which every place given or spent there takes too (OBR4), so none can be
  // given between the count and the rail.
  await refusedIfUnreachable(
    underPlacesLock(database, market, async (transaction) => {
      if (action === "on") {
        const { taken: places } = await inviteCounts(transaction, {
          market,
          issuedBy: "ctl:payment-rails",
          now: context.now(),
        });
        if (
          (status === "internal" || status === "beta") &&
          (current.beta.allowlist.length > 0 || places > 0)
        ) {
          throw new RefusedError(
            `"${market}" has closed-beta testers or places at ${status}, and a rail that moves money never reaches them. Revoke them first with pnpm ctl beta revoke.`
          );
        }
      }
      /* oxlint-disable eslint/no-await-in-loop -- In order, so a stop halfway leaves it off. */
      for (const write of writes) {
        await setControlPlaneOverride(
          transaction,
          { actor: context.actor, reason, ...write },
          validatorFor(context, write.path, signoffs),
          recordConfigChange(context, write)
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
    })
  );
  context.print(
    statuses.length === 0
      ? `${market}: payment rails off.`
      : `${market}: payment rails on at ${statuses.join(", ")}, and only while the market stands there.`
  );
  await printDoctorAfterChange(context);
}

// real-sites ------------------------------------------------------------------

/**
 * The browser on real sites, to the last step before payment (decision RV1): one audited row on
 * the market's `realSiteBrowsing`. It applies only while the market stands at `internal`, whatever
 * the row says, so on for a market at beta or live changes nothing until it is back at internal,
 * and the command says so. Off is any operator's, and so is on, because only the founders are let
 * into a market at `internal`.
 */
async function runRealSites<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  action: string | undefined,
  options: {
    readonly market: string | undefined;
    readonly reason: string | undefined;
  }
) {
  if (action !== "on" && action !== "off") {
    throw new UsageError("real-sites takes on or off.");
  }
  const market = options.market;
  if (!market) throw new UsageError("real-sites needs --market <id>.");
  const reason = requireReason(options.reason);
  const database = requireDatabase(context);
  const effective = await compositionFor(context).source.effective();
  const current = ownEntry(effective.plane.markets, market);
  if (!current) throw new RefusedError(`"${market}" is not a market.`);
  const write = {
    path: `markets.${market}.features.realSiteBrowsing`,
    value: action === "on",
  };
  const signoffs = await refusedIfUnreachable(
    listSignoffs(database, keyringOf(context))
  );
  await refusedIfUnreachable(
    setControlPlaneOverride(
      database,
      { actor: context.actor, reason, ...write },
      validatorFor(context, write.path, signoffs),
      recordConfigChange(context, write)
    )
  );
  const standing = marketStanding(
    {
      plane: effective.plane,
      now: Date.now(),
      signoffs: effective.signoffs,
    },
    market
  ).status;
  context.print(
    action === "off"
      ? `${market}: real sites off. The browser opens test sites only.`
      : standing === "internal" || current.devOnly
        ? `${market}: real sites on, to the last step before payment, while it stands at internal.`
        : `${market}: real sites on, but it stands at ${standing}, so the browser opens test sites only until it is back at internal.`
  );
  await printDoctorAfterChange(context);
}

// explain ---------------------------------------------------------------------

function exceptionText(entry: ChainEntry) {
  return entry.decision.exceptions
    .map((exception) => {
      const covers = exception.covers.length
        ? `covers ${exception.covers.join(", ")}`
        : "waives nothing";
      return `exception ${exception.id} (${covers})`;
    })
    .join("; ");
}

function printEntry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, entry: ChainEntry, position?: number) {
  const channel = entry.channel ? ` [${entry.channel}]` : "";
  if (position !== undefined) {
    const exceptions = exceptionText(entry);
    context.print(
      `  ${String(position)}. ${entry.adapter}${channel}: allowed${exceptions ? `, ${exceptions}` : ""}`
    );
    return;
  }
  const verdict =
    entry.decision.outcome === "require_approval"
      ? "requires approval"
      : `denied at ${entry.decision.deniedAt ?? "unknown"}`;
  context.print(`  - ${entry.adapter}${channel}: ${verdict}`);
  for (const reason of entry.decision.reasons) {
    const rule = reason.rule ? ` [rule ${reason.rule}]` : "";
    context.print(`      ${reason.code}${rule}: ${reason.detail}`);
  }
}

async function runExplain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  options: {
    readonly market: string | undefined;
    readonly port: string | undefined;
    readonly channel: string | undefined;
    readonly features: readonly string[];
    readonly route?: string | undefined;
    readonly json: boolean;
  }
) {
  if (!options.market || !options.port) {
    throw new UsageError("explain needs --market and --port.");
  }
  const route =
    options.route === undefined
      ? undefined
      : llmRouteSchema.safeParse(options.route);
  if (route && !route.success) {
    throw new UsageError(
      `Unknown route "${options.route ?? ""}". Routes: ${llmRouteSchema.options.join(", ")}.`
    );
  }
  const port = portIdSchema.safeParse(options.port);
  if (!port.success) {
    throw new UsageError(
      `Unknown port "${options.port}". Ports: ${portIdSchema.options.join(", ")}.`
    );
  }
  const channel =
    options.channel === undefined
      ? undefined
      : channelIdSchema.safeParse(options.channel);
  if (channel && !channel.success) {
    throw new UsageError(
      `Unknown channel "${options.channel ?? ""}". Channels: ${channelIdSchema.options.join(", ")}.`
    );
  }

  const composition = compositionFor(context);
  const world = await composition.world();
  warnAboutSources(context, composition, await composition.source.effective());
  const market = Object.hasOwn(world.plane.markets, options.market)
    ? world.plane.markets[options.market]
    : undefined;
  if (!market) {
    throw new UsageError(
      `Unknown market "${options.market}". Markets: ${Object.keys(world.plane.markets).join(", ")}.`
    );
  }
  const resolution = resolveChain(world, options.market, port.data, {
    betaAllowlisted: true,
    internalSubject: true,
    channel: channel?.data,
    features: options.features,
    route: route?.data,
  });

  if (options.json) {
    context.print(
      JSON.stringify(
        {
          ...resolution,
          error: resolution.error
            ? { code: resolution.error.code, reasons: resolution.error.reasons }
            : null,
        },
        null,
        2
      )
    );
    return;
  }

  context.print(
    `market ${options.market}: ${market.status}, stack ${market.stack}, cell ${world.plane.cell.id} (at rest ${world.plane.cell.atRest})`
  );
  // The founders' best measured model, which only `internal` runs on (EQ12, EQ61).
  if (market.internalStack !== undefined) {
    context.print(
      market.status === "internal" && market.stack === market.internalStack
        ? `internal stack ${market.internalStack}: in force, since the market stands at internal`
        : `internal stack ${market.internalStack}: not in force at ${market.status}, which runs on the stack above`
    );
  }
  if (route?.data !== undefined) context.print(`route ${route.data}`);
  context.print(
    `port ${port.data}: ${resolution.required ? "required" : "optional"}, policy ${resolution.policyVersion}`
  );
  if (market.status === "beta") {
    context.print("(evaluated as an allowlisted beta subject)");
  }
  if (market.status === "internal") {
    context.print("(evaluated as a listed operator)");
  }

  context.print("chain:");
  if (resolution.chain.length === 0) context.print("  (empty)");
  resolution.chain.forEach((entry, index) => {
    printEntry(context, entry, index + 1);
  });
  if (resolution.denied.length > 0) {
    context.print("denied:");
    for (const entry of resolution.denied) printEntry(context, entry);
  }
  // The retention a prompt cache implies, beside the chain (SP item 3, WVR9), read as strictly as
  // for a market that needs data in-country. Each wire refuses any tier that is not allowed.
  if (port.data === "llm") {
    for (const entry of resolution.chain) {
      const cache = cacheUseOf(entry.adapter, { needsInCountry: true });
      if (cache) {
        context.print(
          `cache ${entry.adapter}: ${cache.tier}, ${cache.reading.verdict} (${cache.reading.reason}, terms read ${cache.readOn})`
        );
      }
    }
  }
  if (resolution.error) {
    context.print(`result: ${resolution.error.code}`);
    if (resolution.denied.length === 0) {
      for (const reason of resolution.error.reasons) {
        context.print(`  ${reason.code}: ${reason.detail}`);
      }
    }
  }
  // Quick questions have a chain of their own, for what holds a person's words.
  if (port.data === "llm") {
    for (const family of decideFamilySchema.options) {
      const quick = resolveChain(world, options.market, "llm", {
        betaAllowlisted: true,
        internalSubject: true,
        decideFamily: family,
        carriesPersonWords: true,
      });
      context.print(`quick questions, ${family}:`);
      quick.chain.forEach((entry, index) => {
        printEntry(context, entry, index + 1);
      });
      for (const entry of quick.denied) printEntry(context, entry);
    }
  }
}

// doctor ----------------------------------------------------------------------

function printFindings<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, report: DoctorReport) {
  for (const finding of report.findings) {
    const line = `${finding.severity}: ${finding.code}: ${finding.detail}`;
    if (finding.severity === "error") context.printError(line);
    else context.print(line);
  }
}

/**
 * The file config on its own. CI holds no secrets, so env is not checked, and it
 * always judges what production would do. A planned adapter still cannot pass,
 * since no key could make it serve a call.
 */
function fileOnlyWorld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>): PolicyWorld {
  return {
    plane: context.file,
    policyVersion: policyVersionOf(
      context.file,
      context.registry.map((definition) => definition.handling)
    ),
    catalog: buildAdapterCatalog(context.registry),
    now: context.now(),
    production: true,
  };
}

async function doctorReport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>): Promise<DoctorReport> {
  const composition = compositionFor(context);
  const effective = await composition.source.effective();
  // A vendor's account can be what has stopped everything, and no config can say so.
  const accounts = context.database
    ? await openVendorAccountIncidents(context.database).catch(() => [])
    : [];
  // What we made at a vendor that keeps it, past the history attestation's 48 hours (DVC3). Once
  // the attestation is claimed, a record nobody can read, or a job that cannot run, proves nothing
  // was cleared, so those fail too.
  const claimed = Object.hasOwn(
    effective.plane.attestations,
    "elevenlabs-history-cleared"
  );
  const vendorItems = context.database
    ? await vendorItemJobsFor(context.database, context)
        .doctorIssues()
        .then(({ overdue, notRunning }) =>
          [overdue, claimed ? notRunning : undefined].filter(
            (issue) => issue !== undefined
          )
        )
        .catch(() =>
          claimed
            ? [
                "The record of what we made at ElevenLabs could not be read, so nothing shows its history is being cleared.",
              ]
            : []
        )
    : [];
  return runDoctor(await composition.world(), {
    rejected: effective.rejected,
    shadowedEnvPaths: effective.shadowedEnvPaths,
    loosenedByEnv: effective.loosenedByEnv,
    sourceIssues: composition.source.sourceIssues,
    deploymentIssues: [
      ...composition.internalSubjects().issues,
      ...accounts.map(
        ({ adapter, id, noticedAt }) =>
          `${adapter ?? "A vendor"} has refused this account since ${noticedAt.toISOString()}: its credit has run out or its key no longer works. Fix that, then pnpm ctl incident close ${id} --reason "...".`
      ),
      ...vendorItems,
    ],
    holidayLists: holidayListsOf(),
  });
}

/** Each market's public holiday lists that run out, and their last date (esc-windows, ESW17). */
function holidayListsOf() {
  const markets = new Set(workingDays.holidays.map(({ market }) => market));
  return [...markets].flatMap((market) => {
    const through = holidaysKnownThrough(workingDays, market);
    return through === undefined ? [] : [{ market, through }];
  });
}

function printDoctorState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, report: DoctorReport) {
  for (const adapter of report.adapters) {
    const env =
      adapter.missingEnv === undefined
        ? "env not checked"
        : adapter.missingEnv.length > 0
          ? `missing ${adapter.missingEnv.join(", ")}`
          : "env set";
    const built = adapter.status === "built" ? "built" : "not built yet";
    context.print(
      `adapter ${adapter.adapter} (${adapter.port}): ${built}, ${env}`
    );
  }
  // Set is not working: the audit's dead key sat under its name, and "env ok" called it fine.
  if (report.adapters.some((adapter) => adapter.missingEnv?.length === 0)) {
    context.print(
      "env set means present, not answering: `pnpm ctl keys` asks each vendor whether its key still works (GDB3)."
    );
  }
  const notServed = report.markets.filter((market) => !market.served);
  context.print(
    `markets that serve nobody today: ${String(notServed.length)}. pnpm ctl rollout says what stands in the way of each.`
  );
  for (const market of report.markets) {
    if (!market.served) continue;
    context.print(`market ${market.market} (${market.status}):`);
    for (const resolution of market.ports) {
      const chain = resolution.chain.map((entry) => entry.adapter).join(" > ");
      const denied = resolution.denied.map(
        (entry) =>
          `${entry.adapter} (${entry.decision.reasons[0]?.code ?? "denied"})`
      );
      context.print(
        `  ${resolution.port}: ${chain || "none"}${denied.length ? `, denied: ${denied.join(", ")}` : ""}`
      );
    }
  }
}

/** The same doctor, judged as production whatever this shell says, and everything it needs. */
async function runPreflightCommand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  options: {
    readonly json: boolean;
    readonly market?: string | undefined;
    readonly all: boolean;
    readonly beforeMigrate: boolean;
    readonly ledger: boolean;
  }
) {
  const asProduction = { ...context, production: true };
  const report = await doctorReport(asProduction);
  const world = await compositionFor(asProduction).world();
  const items = [
    ...(await preflightItems({
      world,
      report,
      readEnv: context.readEnv,
      auditKeyIssues: readAuditKeyring(context.readEnv, true).issues,
      database: context.database,
      market: options.market,
      beforeMigrate: options.beforeMigrate,
    })),
    // Telemetry, cost and counts (observability plan 3.3.3, 3.8, 3.10, 3.12 and 3.14).
    ...exportItems(context.readEnv),
    ...operatorApiItems(context.readEnv),
    ...priceItems(context.now()),
    ...usageCountItems(world.plane),
    ...(context.fetch
      ? await regionItems({
          plane: world.plane,
          fetch: context.fetch,
          now: context.now(),
          backups: world.plane.cell.backups,
        })
      : []),
    ...(await pagingItems(context.database)),
    // A command here that records who ran it is refused until CTL_ACTOR names them (cold audit 347).
    ...(actorUnnamed(context)
      ? [
          {
            kind: "host" as const,
            stops: false,
            detail:
              "CTL_ACTOR is not set, so a ctl command that records who ran it (a set, a sign-off, a hold, an audited read) is refused here until it names you: docker compose run --rm -e CTL_ACTOR=<your name> ctl <command>.",
          },
        ]
      : []),
  ];
  // One market asked about is listed in full, as `--all` lists every one (RLG1).
  const all = options.all || options.market !== undefined;
  if (options.ledger) {
    // A release's ledger keeps standard output alone (server.sh, RLG15): the report beside it.
    for (const line of preflightLines(items, { all })) context.printError(line);
    for (const line of ledgerLines(items)) context.print(line);
  } else if (options.json) {
    context.print(JSON.stringify(preflightData(items), null, 2));
  } else {
    for (const line of preflightLines(items, { all })) context.print(line);
  }
  if (items.some((item) => item.stops)) throw new RefusedError("");
}

async function runDoctorCommand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  options: {
    readonly fileOnly: boolean;
    readonly json: boolean;
    readonly publicUrl?: string | undefined;
  }
) {
  const report = withEnvFiles(
    context,
    options.fileOnly
      ? runDoctor(fileOnlyWorld(context), {
          rejected: [],
          shadowedEnvPaths: [],
          // The holiday lists are the file's own data, so CI's doctor reads them too (ESW17).
          holidayLists: holidayListsOf(),
        })
      : await doctorReport(context),
    options.fileOnly
  );
  const route = options.publicUrl
    ? await probeFlowRoute(options.publicUrl, context.fetch ?? fetch)
    : undefined;
  // Every kind of link we send, and whether a phone opens it from here (decision RH8).
  const reach = options.publicUrl
    ? await probeReach(
        new URL(options.publicUrl).origin,
        context.fetch ?? fetch
      )
    : undefined;
  // The guard host against the screen's queue, where a market has it on (BOV15): on for the
  // founders at `internal` since G7G1, and off where a market opens, where nothing is asked.
  const guardSlots = options.fileOnly
    ? undefined
    : await guardSlotsProblem({
        plane: (await compositionFor(context).source.effective()).plane,
        guardUrl: context.readEnv("LOCAL_GUARD_URL"),
        fetcher: context.fetch ?? fetch,
      });
  if (guardSlots !== undefined) context.printError(guardSlots);
  const guardUnnamed = localGuardUnnamed(context.readEnv);
  if (guardUnnamed !== undefined) context.printError(guardUnnamed);
  if (route === "open" || route === "unreachable") {
    context.printError(
      route === "open"
        ? `deployment.flow_route_open: ${options.publicUrl ?? ""} answers on the workflow queue route, which runs whatever it is handed. This build is not the one that shuts it, or something in front of it is answering for it.`
        : `deployment.flow_route_unknown: ${options.publicUrl ?? ""} could not be reached, so nothing says the workflow queue route is shut.`
    );
  }

  if (options.json) {
    context.print(
      JSON.stringify(
        {
          ok: report.ok,
          policyVersion: report.policyVersion,
          findings: report.findings,
        },
        null,
        2
      )
    );
  } else {
    const scope = options.fileOnly
      ? "file config only, env not checked"
      : context.database
        ? "file, env and database"
        : "file and env, no database configured";
    context.print(`doctor: ${scope}, policy ${report.policyVersion}`);
    printDoctorState(context, report);
    printFindings(context, report);
    if (!options.fileOnly) await printStatusMail(context);
    if (!options.fileOnly) printReach(context);
    for (const line of reach?.lines ?? []) context.print(line);
    if (route === "shut") {
      context.print("the workflow queue route is shut from out there");
    }
    context.print(
      report.ok &&
        reach?.failed !== true &&
        guardSlots === undefined &&
        guardUnnamed === undefined
        ? "ok"
        : "failed"
    );
  }
  if (
    !report.ok ||
    route === "open" ||
    route === "unreachable" ||
    reach?.failed === true ||
    guardSlots !== undefined ||
    guardUnnamed !== undefined
  ) {
    throw new RefusedError("");
  }
}

/**
 * The env files' lines nothing reads fail the doctor, by file and line number (GDB1); the shell's
 * copies that win over a file are named and stop nothing (GDB2). `--file-only` reads no env, so it
 * reads no env file either, and `pnpm check` stays what it was.
 */
function withEnvFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  report: DoctorReport,
  fileOnly: boolean
): DoctorReport {
  if (fileOnly || !context.envFiles) return report;
  const { errors, notes } = envFileLines(context.envFiles());
  return {
    ...report,
    ok: report.ok && errors.length === 0,
    findings: [
      ...report.findings,
      ...errors.map(({ code, detail }) => ({
        severity: "error" as const,
        code,
        detail,
      })),
      ...notes.map(({ code, detail }) => ({
        severity: "warning" as const,
        code,
        detail,
      })),
    ],
  };
}

/**
 * Every kind of link we send, read from this process's own settings as a server started with them
 * would read them (decision RH8): where each opens on a phone, or what goes in its place. Nothing
 * here fails the doctor: a development run with no public address is a real one.
 */
function printReach<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  const application = context.readEnv("BETTER_AUTH_URL");
  const origins = publicOriginsOf({
    application,
    files: context.readEnv("PUBLIC_FILES_ORIGIN"),
    production: context.production,
    behindIngress: context.readEnv("LIVE_TUNNEL") !== undefined,
    webServed: context.readEnv("WEB_APP_ORIGIN") !== undefined,
    ownTls: context.readEnv("INGRESS_EDGE") === "own",
  });
  for (const line of reachLines({
    ...origins,
    linksDieOnRestart:
      origins.app !== undefined && isEphemeralOrigin(origins.app),
  })) {
    context.print(line);
  }
}

/**
 * Whether the status page can mail anyone (MS7): an email port that may serve this deployment,
 * and someone confirmed on the founders' alert list. Neither fails the doctor: the page and its
 * feed work without mail, and the keys are the email port's own, named above when it is listed.
 */
async function printStatusMail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>) {
  const world = await compositionFor(context).world();
  if (deploymentAdapters(world, "agent-mail").length === 0) {
    context.print(
      "status.mail_unavailable: no email port can serve this deployment, so status mail waits. It needs the agent-mail adapter's keys (RESEND_API_KEY, AGENT_MAIL_DOMAIN)."
    );
  }
  if (!context.database) return;
  const lists = await statusListCounts(context.database).catch(() => undefined);
  const operators = lists?.find((list) => list.list === "operators");
  if (lists && (operators?.confirmed ?? 0) === 0) {
    context.print(
      "status.no_alert_list: nobody confirmed is on the founders' alert list. pnpm ctl status alerts add <email>"
    );
  }
}

// list-markets ----------------------------------------------------------------

async function runListMarkets<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, json: boolean) {
  const composition = compositionFor(context);
  const effective = await composition.source.effective();
  warnAboutSources(context, composition, effective);
  const { plane } = effective;
  const rows = Object.entries(plane.markets).map(([id, market]) => ({
    market: id,
    status: market.status,
    devOnly: market.devOnly,
    countries: market.countries,
    channels: Object.entries(market.channels).flatMap(([channel, toggle]) =>
      toggle.enabled ? [channel] : []
    ),
    stack: market.stack,
  }));
  if (json) {
    context.print(JSON.stringify(rows, null, 2));
    return;
  }
  for (const row of rows) {
    const countries =
      row.countries.length > 8
        ? `${String(row.countries.length)} countries`
        : row.countries.join(",") || "(none)";
    context.print(
      `${row.market.padEnd(4)} ${row.status.padEnd(9)}${row.devOnly ? "dev-only " : ""}stack ${row.stack}  channels ${row.channels.join(",") || "(none)"}  ${countries}`
    );
  }
}

/** So an allowlist entry can be made without pasting anyone's number into config. */
function runSubjectHash<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  channel: string | undefined,
  externalId: string | undefined
) {
  const parsed = channelIdSchema.safeParse(channel);
  if (!parsed.success || !externalId) {
    throw new UsageError("subject-hash needs a known channel and an id.");
  }
  context.print(subjectHash(parsed.data, externalId));
}

// internal ---------------------------------------------------------------------

/** Enough to tell two entries apart. The whole id is already in the operator's env. */
function maskedId(externalId: string) {
  return externalId.length <= 4
    ? "****"
    : `${"*".repeat(externalId.length - 4)}${externalId.slice(-4)}`;
}

async function runInternal<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CtlContext<TQuery, TSchema>, action: string | undefined) {
  if (action !== "list") throw new UsageError("internal takes `list`.");
  const composition = compositionFor(context);
  const { plane } = await composition.source.effective();
  const { subjects, hashes, issues, acknowledgement } =
    composition.internalSubjects();

  context.print(
    `internal subjects: ${String(subjects.length)}, ${String(hashes.size)} in effect, from INTERNAL_SUBJECTS`
  );
  for (const subject of subjects) {
    context.print(
      `  ${subject.channel.padEnd(9)} ${maskedId(subject.externalId)}  hash ${subject.hash}`
    );
  }
  const markets = Object.entries(plane.markets).flatMap(([id, market]) =>
    market.status === "internal" ? [id] : []
  );
  context.print(
    `markets at status internal: ${markets.join(", ") || "none, so nobody is served this way yet"}`
  );
  context.print(
    "To list someone, set INTERNAL_SUBJECTS=<channel>:<id>,<channel>:<id> in this deployment's environment and restart it. A Telegram id is a number, and `pnpm telegram:poll --print-sender-ids` shows yours."
  );
  context.print(
    'To serve them in a market: pnpm ctl set markets.<id>.status internal --reason "...". This opens that market to them and to nobody else.'
  );
  if (context.production && acknowledgement) {
    context.print(
      `This is production, so this exact list also needs INTERNAL_SUBJECTS_ACK=${acknowledgement}`
    );
  }
  // A shell has no NODE_ENV, and anything unset is judged as production would judge it.
  if (context.production && !context.readEnv("NODE_ENV")) {
    context.print(
      "NODE_ENV is not set here, so this was judged as production. For a local server, run it again with NODE_ENV=development."
    );
  }
  for (const issue of issues) context.printError(issue);
  if (issues.length > 0) throw new RefusedError("");
}

// telegram ---------------------------------------------------------------------

function sameCommands(
  left: TelegramBotProfile["commands"],
  right: TelegramBotProfile["commands"]
) {
  return (
    JSON.stringify(
      left.map(({ command, description }) => [command, description])
    ) ===
    JSON.stringify(
      right.map(({ command, description }) => [command, description])
    )
  );
}

function checkedWebhookUrl(raw: string | undefined) {
  if (raw === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError("--webhook needs a full https address.");
  }
  if (url.protocol !== "https:") {
    throw new UsageError("Telegram only posts to an https address.");
  }
  if (url.pathname !== "/webhooks/telegram") {
    throw new UsageError(
      "--webhook has to end in /webhooks/telegram, which is where this deployment listens."
    );
  }
  return url.href;
}

/** What Telegram said, in words that are ours and name nothing secret. */
function telegramRefusal(cause: unknown) {
  if (!(cause instanceof BotApiError)) throw cause;
  switch (cause.kind) {
    case "unauthorized":
      return new RefusedError(
        "Telegram refused the bot token. Check TELEGRAM_BOT_TOKEN."
      );
    case "rate_limited":
      return new RefusedError(
        `Telegram asked to wait ${String(Math.ceil((cause.retryAfterMs ?? 0) / 1000))} seconds before changing this again. What came before it was applied, so run this again then.`
      );
    default:
      return new RefusedError(
        `Telegram did not take that (${cause.code}). Nothing after it was applied.`
      );
  }
}

async function runTelegram<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  action: string | undefined,
  options: { readonly webhook: string | undefined; readonly dryRun: boolean }
) {
  if (action !== "setup") throw new UsageError("telegram takes `setup`.");
  const webhook = checkedWebhookUrl(options.webhook);
  if (!context.readEnv("TELEGRAM_BOT_TOKEN")) {
    throw new RefusedError("Set TELEGRAM_BOT_TOKEN first.");
  }
  if (webhook && !context.readEnv("TELEGRAM_WEBHOOK_SECRET_TOKEN")) {
    throw new RefusedError(
      "A webhook needs TELEGRAM_WEBHOOK_SECRET_TOKEN, or anyone could post to it."
    );
  }
  const operator = telegramOperator({
    readEnv: context.readEnv,
    fetch: context.fetch ?? fetch,
  });
  const { plane } = await compositionFor(context).source.effective();
  const wanted = botProfile(plane);
  if (wanted.name.length > 64) {
    throw new RefusedError("Telegram allows 64 characters in a bot's name.");
  }

  try {
    const bot = await operator.identity();
    context.print(`bot: @${bot.username ?? bot.first_name}`);
    const current = await operator.readProfile();
    const info = await operator.webhookInfo();

    const steps: {
      readonly label: string;
      readonly apply: () => Promise<void>;
    }[] = [];
    const compare = (
      label: string,
      from: string,
      to: string,
      apply: () => Promise<void>
    ) => {
      if (from === to) {
        context.print(`${label}: already set`);
        return;
      }
      context.print(
        `${label}: ${JSON.stringify(from)} -> ${JSON.stringify(to)}`
      );
      steps.push({ label, apply });
    };
    compare("name", current.name, wanted.name, () =>
      operator.setName(wanted.name)
    );
    compare("description", current.description, wanted.description, () =>
      operator.setDescription(wanted.description)
    );
    compare("about", current.about, wanted.about, () =>
      operator.setAbout(wanted.about)
    );
    if (sameCommands(current.commands, wanted.commands)) {
      context.print("commands: already set");
    } else {
      context.print(
        `commands: ${current.commands.map(({ command }) => `/${command}`).join(" ") || "none"} -> ${wanted.commands.map(({ command }) => `/${command}`).join(" ")}`
      );
      steps.push({
        label: "commands",
        apply: () => operator.setCommands(wanted.commands),
      });
    }

    if (webhook) {
      // The secret cannot be read back, so this always applies, and that does no harm.
      context.print(
        `webhook: ${JSON.stringify(info.url)} -> ${JSON.stringify(webhook)}, with the secret and these updates: ${operator.allowedUpdates.join(", ")}`
      );
      steps.push({
        label: "webhook",
        apply: () => operator.setWebhook(webhook),
      });
    } else {
      context.print(
        info.url
          ? `webhook: ${JSON.stringify(info.url)}, left as it is. Pass --webhook to change it.`
          : "webhook: none. Locally, `pnpm telegram:poll` reads updates with no public address."
      );
    }

    if (options.dryRun) {
      context.print(
        `dry run: ${String(steps.length)} to change, and nothing was changed.`
      );
      return;
    }
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a flood limit stops at a known point. */
    for (const step of steps) {
      await step.apply();
      context.print(`${step.label}: done`);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    context.print(
      steps.length === 0
        ? "Nothing to change."
        : `${String(steps.length)} changed.`
    );
  } catch (cause) {
    throw telegramRefusal(cause);
  }
}

// imessage ---------------------------------------------------------------------

/** Where a deployment's webhook is, and the version of the events it reads. */
function checkedLinqWebhookUrl(raw: string | undefined) {
  if (raw === undefined) throw new UsageError("--url is required.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError("--url needs a full https address.");
  }
  if (url.protocol !== "https:") {
    throw new UsageError("Linq only posts to an https address.");
  }
  if (url.pathname !== "/webhooks/imessage") {
    throw new UsageError(
      "--url has to end in /webhooks/imessage, which is where this deployment listens."
    );
  }
  url.searchParams.set("version", linqWebhookVersion);
  return url.href;
}

/**
 * Linq shows a webhook's signing secret once, when it is made, so it goes straight into the file a
 * server reads, and is not printed: whoever runs this may be a browser plugin with a transcript.
 * One that already exists keeps the secret it has.
 */
async function registerLinqWebhook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  operator: ReturnType<typeof linqOperator>,
  line: string,
  options: {
    readonly dryRun: boolean;
    readonly url?: string | undefined;
    readonly envFile?: string | undefined;
  }
) {
  const url = checkedLinqWebhookUrl(options.url);
  if (options.dryRun) {
    context.print(`webhook: would point Linq at ${url}`);
    return;
  }
  const { envFile } = options;
  if (envFile === undefined) {
    throw new UsageError(
      "--env-file is required: it is where the signing secret goes."
    );
  }
  const result = await operator
    .registerWebhook(url, line)
    .catch((cause: unknown) => {
      throw new RefusedError(
        `Linq would not take that: ${cause instanceof Error ? cause.name : "unknown"}.`
      );
    });
  if (result.signingSecret === undefined) {
    context.print(`webhook: already points at ${url}, with the secret it has.`);
    return;
  }
  appendFileSync(envFile, `LINQ_WEBHOOK_SECRET=${result.signingSecret}\n`, {
    mode: 0o600,
  });
  context.print(
    `webhook: points at ${url}. Its signing secret is in ${envFile} as LINQ_WEBHOOK_SECRET, and a server needs a restart to read it.`
  );
}

/** The name iMessage offers to save, with the "(AI)" it has to carry. Sends nobody anything. */
async function runImessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CtlContext<TQuery, TSchema>,
  action: string | undefined,
  options: {
    readonly dryRun: boolean;
    readonly url?: string | undefined;
    readonly envFile?: string | undefined;
  }
) {
  if (action !== "setup" && action !== "webhook") {
    throw new UsageError("imessage takes `setup` or `webhook`.");
  }
  const operator = linqOperator({
    readEnv: context.readEnv,
    fetch: context.fetch ?? fetch,
  });
  if (!context.readEnv("LINQ_API_KEY")) {
    throw new RefusedError("Set LINQ_API_KEY first.");
  }
  const line = operator.line;
  if (!line) throw new RefusedError("Set LINQ_PHONE_NUMBER first.");
  if (action === "webhook") {
    await registerLinqWebhook(context, operator, line, options);
    return;
  }
  const { plane } = await compositionFor(context).source.effective();
  const wanted = agentDisplayName(plane);
  const current = await operator.currentName(line).catch((cause: unknown) => {
    throw new RefusedError(
      `Linq would not say what this line's card is: ${cause instanceof Error ? cause.name : "unknown"}.`
    );
  });
  if (current === wanted) {
    context.print("contact card: already set");
    return;
  }
  context.print(
    `contact card: ${JSON.stringify(current ?? "none")} -> ${JSON.stringify(wanted)}`
  );
  if (options.dryRun) return;
  await operator
    .setName(line, wanted, current !== undefined)
    .catch((cause: unknown) => {
      throw new RefusedError(
        `Linq would not set the card: ${cause instanceof Error ? cause.name : "unknown"}.`
      );
    });
  context.print("contact card: set");
}

// Entry -----------------------------------------------------------------------

/** Run one command and return the process exit code. */
export async function runCtl<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(args: readonly string[], context: CtlContext<TQuery, TSchema>) {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        by: { type: "string" },
        channel: { type: "string" },
        components: { type: "string" },
        id: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        evidence: { type: "string" },
        expires: { type: "string" },
        feature: { type: "string", multiple: true },
        "file-only": { type: "boolean", default: false },
        production: { type: "boolean", default: false },
        // The preflight's notes before markets open, listed and not counted (RLG1).
        all: { type: "boolean", default: false },
        // The preflight asked before a release migrates (RLG3).
        "before-migrate": { type: "boolean", default: false },
        // What stops it alone on standard output, for a release's ledger (RLG15).
        ledger: { type: "boolean", default: false },
        url: { type: "string" },
        "env-file": { type: "string" },
        conversation: { type: "string" },
        hours: { type: "string" },
        from: { type: "string" },
        apply: { type: "boolean", default: false },
        open: { type: "boolean", default: false },
        for: { type: "string" },
        json: { type: "boolean", default: false },
        market: { type: "string" },
        markets: { type: "string" },
        noticed: { type: "string" },
        obligation: { type: "string" },
        port: { type: "string" },
        // The model route a chain is for, where a stack gives a route adapters of its own (EQ61).
        route: { type: "string" },
        "public-url": { type: "string" },
        reason: { type: "string" },
        revoke: { type: "boolean", default: false },
        summary: { type: "string" },
        to: { type: "string" },
        webhook: { type: "string" },
        last: { type: "string" },
        out: { type: "string" },
        "reviewed-by": { type: "string" },
        status: { type: "string" },
        since: { type: "string" },
        state: { type: "string" },
        subject: { type: "string" },
        until: { type: "string" },
        year: { type: "string" },
        // Money and counts (observability plan 3.3): filters, and a founder's entries.
        kind: { type: "string" },
        adapter: { type: "string" },
        population: { type: "string" },
        month: { type: "string" },
        vendor: { type: "string" },
        item: { type: "string" },
        project: { type: "string" },
        usd: { type: "string" },
        amount: { type: "string" },
        currency: { type: "string" },
        rate: { type: "string" },
        "rate-on": { type: "string" },
        basis: { type: "string" },
        allocate: { type: "string" },
        ref: { type: "string" },
        plan: { type: "string" },
        // A beta invite's cohort and window (B6; decisions TV3, TV4).
        cohort: { type: "string" },
        days: { type: "string" },
        // One waitlist entry's number, shown to a founder on the ledger (CBT7).
        reveal: { type: "string" },
        // One of the landing site's waitlist taken off by a founder, by its l- reference (JWL12).
        remove: { type: "string" },
        // A founder's invite of a lead, and blocks of a lead or an email domain (WLA13).
        invite: { type: "string" },
        block: { type: "string" },
        unblock: { type: "string" },
        "block-domain": { type: "string" },
        "unblock-domain": { type: "string" },
        // A place's own terms (CBA12): `beta accept --as founder`, and `beta set`'s level, day,
        // window, features and pause.
        as: { type: "string" },
        level: { type: "string" },
        day: { type: "string" },
        window: { type: "string" },
        off: { type: "string" },
        on: { type: "string" },
        pause: { type: "boolean", default: false },
        resume: { type: "boolean", default: false },
        // What someone cleared by hand at a vendor, and up to when (SNA5).
        kinds: { type: "string" },
        before: { type: "string" },
        // The waitlist's notice: send, and the count a dry run showed (C3A2).
        send: { type: "boolean", default: false },
        expect: { type: "string" },
        // The prompt registry's commands (batch 0): a candidate's file, and approving alone (D3).
        file: { type: "string" },
        solo: { type: "boolean", default: false },
        // Writing the fields kept at rest back in the clear, only for a roll-back (DAR12).
        "for-rollback": { type: "boolean", default: false },
      },
    });
    const [command, first, second, third] = positionals;
    refuseUnnamedActor(context, command, first);
    const rightsOptions = {
      json: values.json,
      market: values.market,
      open: values.open,
      conversation: values.conversation,
      by: values.by,
      reason: values.reason,
      hours: values.hours,
      from: values.from,
      out: values.out,
    };
    const ledgerOptions = {
      json: values.json,
      market: values.market,
      since: values.since,
      until: values.until,
      out: values.out,
      by: values.by,
      state: values.state,
      year: values.year,
      last: values.last,
      subject: values.subject,
      reason: values.reason,
      reviewedBy: values["reviewed-by"],
      port: values.port,
      kind: values.kind,
      adapter: values.adapter,
      population: values.population,
      from: values.from,
    };
    const costEntryOptions = {
      json: values.json,
      month: values.month,
      vendor: values.vendor,
      item: values.item,
      market: values.market,
      project: values.project,
      usd: values.usd,
      amount: values.amount,
      currency: values.currency,
      rate: values.rate,
      rateOn: values["rate-on"],
      basis: values.basis,
      allocate: values.allocate,
      ref: values.ref,
    };
    switch (command) {
      case "audit":
        switch (first) {
          case "verify":
            await runAuditVerify(context, ledgerOptions);
            break;
          case "export":
            await runAuditExport(context, ledgerOptions);
            break;
          case "checkpoint":
            await runAuditCheckpoint(context);
            break;
          case "anchor-gap":
            await runAuditAnchorGap(context, second, ledgerOptions);
            break;
          case "cell-move":
            await runAuditCellMove(context, second, ledgerOptions);
            break;
          case "anchor-import":
            await runAuditAnchorImport(context, ledgerOptions);
            break;
          case "retention":
            await runRetention(context);
            break;
          case "hold":
            await runLegalHold(context, second, third, ledgerOptions);
            break;
          default:
            throw new UsageError(
              "audit takes verify, export, checkpoint, anchor-gap, cell-move, anchor-import, retention or hold."
            );
        }
        break;
      case "rights":
        switch (first) {
          case "list":
            await runRightsList(context, rightsOptions);
            break;
          case "schedule":
            runRightsSchedule(context, rightsOptions);
            break;
          case "receipt":
            await runRightsReceipt(context, second, rightsOptions);
            break;
          case "replay-erasures":
            await runRightsReplay(context, rightsOptions);
            break;
          case "erasure-list":
            await runErasureList(context, second, rightsOptions);
            break;
          default:
            throw new UsageError(
              "rights takes list, schedule, receipt, replay-erasures or erasure-list."
            );
        }
        break;
      case "vault":
        if (first === "reseal") await runVaultReseal(context);
        else if (first === "fields") await runFieldsStanding(context);
        else if (first === "unseal") {
          await runFieldsUnseal(context, {
            forRollback: values["for-rollback"],
          });
        } else if (first === "drop-unopened") {
          await runFieldsDrop(context, {
            reason: requireReason(values.reason),
          });
        } else {
          throw new UsageError(
            "vault takes reseal, fields, unseal or drop-unopened."
          );
        }
        break;
      case "break-glass":
        await runBreakGlass(context, first, second, rightsOptions);
        break;
      case "trace":
        await runTrace(context, first, ledgerOptions);
        break;
      case "provenance":
        await runProvenance(context, first, ledgerOptions);
        break;
      case "slo":
        await runSlo(context, ledgerOptions);
        break;
      case "portal":
        if (first !== "funnel") throw new UsageError("portal takes funnel.");
        await runPortalFunnel(context, ledgerOptions);
        break;
      case "cost":
        switch (first) {
          case undefined:
            await runCost(context, ledgerOptions);
            break;
          case "fixed":
            await runCostFixed(context, second, costEntryOptions);
            break;
          case "invoice":
            await runCostInvoice(context, second, costEntryOptions);
            break;
          case "reconcile":
            await runCostReconcile(context, costEntryOptions);
            break;
          case "fold":
            await runCostFold(context, costEntryOptions);
            break;
          case "turns":
            await runCostTurns(context, ledgerOptions);
            break;
          default:
            throw new UsageError(
              "cost takes no word, or fixed, invoice, reconcile, fold or turns."
            );
        }
        break;
      case "kpis":
        if (first === "export") {
          await runKpisExport(context, {
            json: values.json,
            market: values.market,
            since: values.since,
            population: values.population,
            month: values.month,
          });
          break;
        }
        if (first !== undefined) throw new UsageError("kpis takes export.");
        await runKpis(context, {
          json: values.json,
          market: values.market,
          since: values.since,
          population: values.population,
          // Where each market stands as it runs, for which days show whatever their size (OPH25).
          // Unread, nothing is exempt.
          running: await compositionFor(context)
            .source.effective()
            .then(
              ({ plane }) => plane.markets,
              () => undefined
            ),
        });
        break;
      case "resources":
        await runResources(context, { json: values.json, since: values.since });
        break;
      case "alerts":
        await runAlerts(context, {
          json: values.json,
          since: values.since,
          action: first,
          id: second,
          verdict: third,
          reason: values.reason,
          for: values.for,
          market: values.market,
        });
        break;
      case "economics":
        await runEconomics(context, {
          json: values.json,
          month: values.month,
          market: values.market,
          plan: values.plan,
          population: values.population,
        });
        break;
      case "crisis-report":
        await runCrisisReport(context, ledgerOptions);
        break;
      case "get":
        await runGet(context, first);
        break;
      case "set":
        await runSet(context, first, second, values.reason);
        break;
      case "payment-rails":
        await runPaymentRails(context, first, {
          market: values.market,
          status: values.status,
          reason: values.reason,
        });
        break;
      case "real-sites":
        await runRealSites(context, first, {
          market: values.market,
          reason: values.reason,
        });
        break;
      case "unset":
        await runUnset(context, first, values.reason);
        break;
      case "explain":
        await runExplain(context, {
          market: values.market,
          port: values.port,
          channel: values.channel,
          features: values.feature ?? [],
          route: values.route,
          json: values.json,
        });
        break;
      case "doctor":
        if (values.production) {
          await runPreflightCommand(context, {
            json: values.json,
            market: values.market,
            all: values.all,
            beforeMigrate: values["before-migrate"],
            ledger: values.ledger,
          });
          break;
        }
        await runDoctorCommand(context, {
          fileOnly: values["file-only"],
          json: values.json,
          publicUrl: values["public-url"],
        });
        break;
      case "keys":
        await runKeys(
          context,
          async () => ({
            report: await doctorReport(context),
            world: await compositionFor(context).world(),
          }),
          { json: values.json }
        );
        break;
      case "list-markets":
        await runListMarkets(context, values.json);
        break;
      case "compliance": {
        const composition = compositionFor(context);
        warnAboutSources(
          context,
          composition,
          await composition.source.effective()
        );
        await runCompliance(context, await composition.world(), {
          market: values.market,
          json: values.json,
          forStatus: values.for,
        });
        break;
      }
      case "signoff":
        await runSignoff(context, {
          obligation: values.obligation,
          by: values.by,
          evidence: values.evidence,
          expires: values.expires,
          reason: values.reason,
          revoke: values.revoke,
        });
        break;
      case "incident": {
        const composition = compositionFor(context);
        const { plane } = await composition.source.effective();
        await runIncident(context, plane, first, {
          id: second,
          markets: values.markets,
          noticed: values.noticed,
          summary: values.summary,
          reason: values.reason,
          to: values.to,
          json: values.json,
        });
        break;
      }
      case "rollout": {
        const composition = compositionFor(context);
        warnAboutSources(
          context,
          composition,
          await composition.source.effective()
        );
        runRollout(context, await composition.world(), values.json);
        break;
      }
      case "subject-hash":
        runSubjectHash(context, first, second);
        break;
      case "internal":
        await runInternal(context, first);
        break;
      case "telegram":
        await runTelegram(context, first, {
          webhook: values.webhook,
          dryRun: values["dry-run"],
        });
        break;
      case "imessage":
        await runImessage(context, first, {
          dryRun: values["dry-run"],
          url: values.url,
          envFile: values["env-file"],
        });
        break;
      case "status":
        await runStatus(context, first, {
          id: second,
          third,
          components: values.components,
          status: values.status,
          summary: values.summary,
          json: values.json,
        });
        break;
      case "waitlist": {
        if (first !== "notify") {
          throw new UsageError(
            "waitlist notify --market <id> [--send --expect <n>]"
          );
        }
        const composition = compositionFor(context);
        const market = values.market?.trim() ?? "";
        await runWaitlistNotify(
          {
            database: context.database,
            effective: async () => {
              const { plane, signoffs } = await composition.source.effective();
              // None read is none in force: the counsel lock then refuses, and nothing is sent.
              return { plane, signoffs: signoffs ?? [] };
            },
            ledger: (event) => writeOnTheLedger(context, event),
            tell: async (chat, text, key) => {
              const door = await openDoor(composition, chat.channel);
              // No door for the channel: nothing went, so the place is kept (C3V11).
              if (!door) return "held";
              // The market's own kill switches hold over its notice (C3A2).
              const outcomes = await door.tell(
                {
                  channel: chat.channel,
                  conversationId: chat.conversationId,
                  deliveryHint: chat.deliveryHint,
                },
                text,
                { idempotencyKey: key },
                { market, signal: AbortSignal.timeout(20_000) }
              );
              if (everyBubbleLanded(outcomes)) return "landed";
              return outcomes.length > 0 &&
                outcomes.every(
                  (outcome) =>
                    outcome.mode === "blocked" && outcome.reason === "market"
                )
                ? "held"
                : "not_landed";
            },
            secretEncryptionKey: () => {
              const key = context.readEnv("SECRET_ENCRYPTION_KEY");
              return key
                ? Promise.resolve(key)
                : Promise.reject(
                    new RefusedError(
                      "SECRET_ENCRYPTION_KEY is not set, so no held chat can be opened. Nothing was sent."
                    )
                  );
            },
            now: context.now,
            print: context.print,
          },
          { market: values.market, send: values.send, expect: values.expect }
        );
        break;
      }
      case "vendor-items":
        await runVendorItems(context, first, {
          json: values.json,
          kinds: values.kinds,
          before: values.before,
          reason: values.reason,
        });
        break;
      case "cases":
        await runCases(context, first, {
          id: second,
          reason: values.reason,
          json: values.json,
        });
        break;
      case "vendor-countries": {
        const composition = compositionFor(context);
        const { plane } = await composition.source.effective();
        const diff = await runVendorCountries(context, plane, {
          from: values.from,
          json: values.json,
        });
        if (values.apply) {
          const reason = requireReason(values.reason);
          /* oxlint-disable eslint/no-await-in-loop -- One audited change at a time. */
          // The closed beta's places from it stop FIRST (CBA7, CBA10, OBR1): a kill that names only
          // the market it takes away, so no later file can read it as an opening, and nothing
          // written after it (a status a row may not move) can keep a seated tester served.
          for (const stopped of new Set(
            diff.unseat.map((seat) => seat.market)
          )) {
            await runSet(
              context,
              `markets.${stopped}.beta.placesStopped`,
              "true",
              reason
            );
          }
          // Then a market that serves its own people stands at waitlist. One standing at hold,
          // deny or waitlist serves nobody of its own already, and a row may not move a shut
          // status, so it is left as it is (OBR1).
          for (const hold of diff.hold) {
            const status = plane.markets[hold.market]?.status;
            if (status !== "internal" && status !== "beta" && status !== "live")
              continue;
            await runSet(
              context,
              `markets.${hold.market}.status`,
              "waitlist",
              reason
            );
          }
          /* oxlint-enable eslint/no-await-in-loop */
        }
        if (diff.failed) throw new RefusedError("");
        break;
      }
      case "beta": {
        // Nothing here sends anything but `beta accept --send` and `beta resend`, which mail the
        // acceptance email from the product's own sender (CBA14).
        const composition = compositionFor(context);
        await runBeta(
          {
            ...context,
            // The chat apps the sign-up page would offer here, read as the page reads them: the
            // bot's door, and the iMessage door's line, never a vendor call (OB-2).
            doors: async () => {
              const ctl = { market: "door", signal: AbortSignal.timeout(3000) };
              const [telegram, imessage] = await Promise.all([
                doorIsOpen(composition, "telegram").catch(() => false),
                openDoor(composition, "imessage")
                  .then((door) => door?.reachLink?.(ctl))
                  .catch(() => undefined),
              ]);
              return {
                telegram,
                imessage: imessage?.startsWith("sms:") === true,
              };
            },
            // With its vendor's declaration, which `--send` reads the person's market against (OBR6).
            mail: async () => {
              const sender = await composition.statusMail();
              return sender === undefined
                ? undefined
                : {
                    port: sender.port,
                    handling: context.registry.find(
                      (definition) => definition.id === sender.adapter
                    )?.handling,
                  };
            },
          },
          () => composition.world(),
          first,
          {
            id: second,
            market: values.market,
            hours: values.hours,
            reason: values.reason,
            json: values.json,
            cohort: values.cohort,
            days: values.days,
            apply: values.apply,
            reveal: values.reveal,
            remove: values.remove,
            invite: values.invite,
            block: values.block,
            unblock: values.unblock,
            blockDomain: values["block-domain"],
            unblockDomain: values["unblock-domain"],
            as: values.as,
            send: values.send,
            level: values.level,
            day: values.day,
            window: values.window,
            off: values.off,
            on: values.on,
            pause: values.pause,
            resume: values.resume,
          },
          (path, value, reason) => runSet(context, path, value, reason)
        );
        break;
      }
      case "prompt":
        await runPrompt(
          context,
          first,
          { first: second, second: third, third: positionals[4] },
          {
            file: values.file,
            reason: values.reason,
            solo: values.solo,
            to: values.to,
            market: values.market,
            population: values.population,
            json: values.json,
          }
        );
        break;
      case "age":
        await runAge(context, first, {
          channel: values.channel,
          id: values.id,
          reason: values.reason,
        });
        break;
      default:
        throw new UsageError(
          command ? `Unknown command "${command}".` : "No command given."
        );
    }
    return 0;
  } catch (cause) {
    if (cause instanceof RefusedError) {
      if (cause.message) context.printError(cause.message);
      return 1;
    }
    if (cause instanceof UsageError || isArgumentError(cause)) {
      context.printError(cause.message);
      context.printError(usage);
      return 2;
    }
    throw cause;
  }
}

function isArgumentError(cause: unknown): cause is Error {
  return cause instanceof TypeError && "code" in cause;
}
