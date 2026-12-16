/**
 * Effective config = file, then CONTROL_PLANE_OVERRIDES, then database rows, and then
 * the env's kills once more, so nothing stored can undo an emergency kill. Entries
 * apply one by one when they cannot all apply together: a stale or mistyped entry is
 * refused and reported, and it cannot cancel a valid kill sitting beside it.
 */
import { stricterOf } from "../browser/domains";
import { handoffReasons } from "../ports/browser-live";
import type { Signoff } from "../compliance/ladder";
import { unreviewedRegimeId } from "../compliance/regime";
import { validateControlPlane } from "./define";
import { trapGuardTurnedOnUnmeasured, trapReader } from "./attack-evals";
import { ownEntry, railsOpenIn } from "./decide";
import { unevaluatedMoves } from "./route-evals";
import { registryKillPrefix } from "./registry/kills";
import { policyVersionOf } from "./version";
import { jsonObjectSchema, jsonValueSchema } from "./types";
import type {
  ControlPlane,
  DataHandling,
  JsonObject,
  JsonValue,
} from "./types";

export interface OverrideEntry {
  readonly path: string;
  readonly value: JsonValue;
}

type OverrideSource = "env" | "db";

export interface OverrideLayer {
  readonly source: OverrideSource;
  readonly entries: readonly OverrideEntry[];
  /** Set when the layer could not even be read, such as malformed JSON. */
  readonly unreadable?: string;
}

export interface RejectedLayer {
  readonly source: OverrideSource;
  readonly issues: readonly string[];
  /** The refused entries. Everything else in the layer applied. */
  readonly paths: readonly string[];
  /** Nothing in the layer could be read at all. */
  readonly unreadable: boolean;
}

export interface EffectiveControlPlane {
  readonly plane: ControlPlane;
  readonly version: string;
  readonly applied: readonly (OverrideEntry & {
    readonly source: OverrideSource;
  })[];
  readonly rejected: readonly RejectedLayer[];
  /** Database rows at, above or below an env path. See `pnpm ctl doctor`. */
  readonly shadowedEnvPaths: readonly string[];
  /** Env entries that loosen what the file says. An env var is a deploy, so it may. */
  readonly loosenedByEnv: readonly string[];
  /** Who signed off on what, read along with the rows. It changes no config. */
  readonly signoffs?: readonly Signoff[] | undefined;
}

const forbiddenSegments: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const pathPattern = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;

/** A path segment problem, or undefined when the path is well formed. */
export function overridePathIssue(path: string) {
  if (!pathPattern.test(path)) return `"${path}" is not a dotted config path.`;
  const bad = path.split(".").find((segment) => forbiddenSegments.has(segment));
  return bad ? `"${path}" uses the forbidden segment "${bad}".` : undefined;
}

/**
 * `cell` is a fact about where this deployment stores data. An operator setting
 * it in a database row could make compliance checks pass without moving
 * anything, so only the file and the deployment's own env can state it.
 */
function layerPathIssue(source: OverrideSource, path: string) {
  const syntax = overridePathIssue(path);
  if (syntax) return syntax;
  return source === "db" &&
    (path === "cell" ||
      path.startsWith("cell.") ||
      path === "host" ||
      path.startsWith("host."))
    ? `"${path}" describes the deployment and cannot be set in the database.`
    : undefined;
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value instanceof Object && !Array.isArray(value);
}

/**
 * A list of things with ids is addressed by id only: a position would land on a
 * different item as soon as a file edit inserted one above it. A plain list has no
 * better name for an item than where it sits.
 */
function arrayIndexOf(items: readonly JsonValue[], segment: string) {
  if (items.some((item) => isJsonObject(item) && item.id !== undefined)) {
    return items.findIndex((item) => isJsonObject(item) && item.id === segment);
  }
  const position = /^\d+$/u.test(segment) ? Number(segment) : -1;
  return position >= 0 && position < items.length ? position : -1;
}

function setAtSegments(
  node: JsonValue | undefined,
  [segment, ...rest]: readonly string[],
  value: JsonValue,
  fullPath: string
): JsonValue {
  if (segment === undefined) return value;

  if (Array.isArray(node)) {
    const index = arrayIndexOf(node, segment);
    if (index === -1) throw new Error(`"${fullPath}" matches nothing.`);
    return node.map((item, position) =>
      position === index ? setAtSegments(item, rest, value, fullPath) : item
    );
  }
  if (node !== undefined && !isJsonObject(node)) {
    throw new Error(`"${fullPath}" descends into a value that is not a table.`);
  }
  const existing =
    node && Object.hasOwn(node, segment) ? node[segment] : undefined;
  return {
    ...node,
    [segment]: setAtSegments(existing, rest, value, fullPath),
  };
}

/** Return a new tree with one path set. Lists can be addressed by item id. */
export function setAtPath(tree: JsonValue, path: string, value: JsonValue) {
  return setAtSegments(tree, path.split("."), value, path);
}

export function getAtPath(tree: JsonValue, path: string) {
  let current: JsonValue | undefined = tree;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      current = current[arrayIndexOf(current, segment)];
    } else {
      current =
        isJsonObject(current) && Object.hasOwn(current, segment)
          ? current[segment]
          : undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/** Read the emergency env layer: a JSON object of path to value. */
export function parseEnvOverrides(raw: string | undefined): OverrideLayer {
  if (raw === undefined || raw.trim() === "") {
    return { source: "env", entries: [] };
  }
  let parsed: JsonObject;
  try {
    parsed = jsonObjectSchema.parse(JSON.parse(raw));
  } catch {
    return {
      source: "env",
      entries: [],
      unreadable:
        "CONTROL_PLANE_OVERRIDES must be a JSON object of config path to value.",
    };
  }
  return {
    source: "env",
    // `registry.<id>` is the prompt registry's own kill (`registryKillsOf`), not a config path.
    entries: Object.entries(parsed)
      .filter(([path]) => !path.startsWith(registryKillPrefix))
      .map(([path, value]) => ({ path, value })),
  };
}

export function controlPlaneTree(plane: ControlPlane) {
  return jsonValueSchema.parse(JSON.parse(JSON.stringify(plane)));
}

// What a database row may not change --------------------------------------------

function rank(value: string) {
  return [
    "none",
    "best-effort",
    "config-flag",
    "contract",
    "endpoint-bound",
  ].indexOf(value);
}

/**
 * Ways a change loosens what the file promises. Turning something off is what a
 * database row is for, and it applies within seconds. Allowing more, where data goes,
 * who may be reached and what a person attested to, is a promise, so it takes a
 * reviewed deploy. The same check names what an env entry loosened, for the doctor.
 */
type MarketSpend = ControlPlane["markets"][string]["spend"];

/** A ceiling is a promise about what a person can cost, so only a deploy can raise it. */
function spendLoosened(before: MarketSpend, after: MarketSpend) {
  if (!before) return false;
  return (
    !after ||
    after.ceilingMicros > before.ceilingMicros ||
    (after.internalCeilingMicros ?? 0) > (before.internalCeilingMicros ?? 0) ||
    after.degradeAt > before.degradeAt ||
    after.unknownCallMicros < before.unknownCallMicros ||
    (before.window === "day" && after.window === "month") ||
    Object.keys(before.degradeRoutes).some(
      (route) => !Object.hasOwn(after.degradeRoutes, route)
    )
  );
}

type MarketConfig = ControlPlane["markets"][string];

/** What a row did to a market's live view that only a reviewed deploy may do. */
function liveViewLoosened(before: MarketConfig, after: MarketConfig) {
  const found: string[] = [];
  // Where a market's browsers leave from is a promise about the country a site sees (BR3).
  if (before.browser?.egressProxy !== after.browser?.egressProxy) {
    found.push("browser.egressProxy");
  }
  const was = before.browser?.liveView;
  const now = after.browser?.liveView;
  if (!now) return found;
  if (!was) return [...found, "browser.liveView"];
  for (const purpose of handoffReasons) {
    if (now.purposes[purpose] && !was.purposes[purpose]) {
      found.push(`browser.liveView.purposes.${purpose}`);
    }
  }
  for (const flag of [
    "agentContinuesSignedIn",
    "keepSignedIn",
    "watchMode",
  ] as const) {
    if (now[flag] && !was[flag]) found.push(`browser.liveView.${flag}`);
  }
  if (now.linkMinutes > was.linkMinutes) {
    found.push("browser.liveView.linkMinutes");
  }
  if (now.sessionMinutes > was.sessionMinutes) {
    found.push("browser.liveView.sessionMinutes");
  }
  return found;
}

const automationOpenness = [
  "off",
  "official_rails_only",
  "user_approved_per_site",
  "allowed_with_signoff",
] as const;

const ageStrictness = [
  "full",
  "no_personal_memory_no_persona",
  "blocked",
] as const;

/** From keeping nothing up: raising one starts capturing what a place was promised we would not. */
const captureOpenness = ["refuse", "no_capture", "waitlist"] as const;

const holdStrictness = ["waitlist", "deny"] as const;

const sameJson = <T>(left: T, right: T) =>
  JSON.stringify(left) === JSON.stringify(right);

/** A hold stands as it is unless it got stricter, and that includes its reason and its source. */
function holdsLoosened(before: MarketConfig, after: MarketConfig) {
  return before.holds.some((hold) => {
    const kept = after.holds.find((candidate) => candidate.id === hold.id);
    if (!kept) return true;
    return (
      holdStrictness.indexOf(kept.ceiling) <
        holdStrictness.indexOf(hold.ceiling) ||
      !sameJson({ ...kept, ceiling: hold.ceiling }, hold)
    );
  });
}

function minutesOf(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** Every minute of a day a window keeps quiet, where it can run on to the next morning. */
function quietMinutes(hours: MarketConfig["proactive"]["quietHours"]) {
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  const inWindow = (minute: number) =>
    start <= end
      ? minute >= start && minute < end
      : minute >= start || minute < end;
  return Array.from({ length: 24 * 60 }, (_, minute) => minute).filter(
    inWindow
  );
}

/** Quiet hours may grow. A row that leaves any minute of them open is a row about a law. */
function quietHoursLoosened(before: MarketConfig, after: MarketConfig) {
  const was = before.proactive.quietHours;
  const now = after.proactive.quietHours;
  if (sameJson(was, now)) return false;
  const stays = new Set(quietMinutes(now));
  return quietMinutes(was).some((minute) => !stays.has(minute));
}

/**
 * What a market's legal position promises. Moving its status is `pnpm ctl set`'s to judge
 * against the ladder. Changing what the ladder reads takes a reviewed deploy, because each
 * of these would let a market past an obligation without anyone meeting it.
 */
function complianceLoosenings(
  id: string,
  before: MarketConfig,
  after: MarketConfig
): readonly string[] {
  const at = (field: string) => `markets.${id}.${field}`;
  const found: string[] = [];
  if (before.regimes.some((regime) => !after.regimes.includes(regime))) {
    found.push(at("regimes"));
  }
  if (holdsLoosened(before, after)) found.push(at("holds"));
  // A place shut by status stays as shut as it is. See `shutStatusLoosened`.
  if (
    captureOpenness.indexOf(after.decline.mode) >
    captureOpenness.indexOf(before.decline.mode)
  ) {
    found.push(at("decline.mode"));
  }
  if (
    before.reviewBy !== undefined &&
    (after.reviewBy === undefined || after.reviewBy > before.reviewBy)
  ) {
    found.push(at("reviewBy"));
  }
  if (
    automationOpenness.indexOf(after.accountAutomation) >
      automationOpenness.indexOf(before.accountAutomation) ||
    before.accountAutomationSignoff !== after.accountAutomationSignoff
  ) {
    found.push(at("accountAutomation"));
  }
  if (
    after.payments.modes.some((mode) => !before.payments.modes.includes(mode))
  ) {
    found.push(at("payments.modes"));
  }
  if (after.features.storedCards === true && !before.features.storedCards) {
    found.push(at("features.storedCards"));
  }
  // The attention guards are a promise about what one person can cost, like the ceiling: a row
  // may turn one on, at `internal` too, and only a deploy, or the env in an emergency, turns one
  // off (decision AB7).
  for (const guard of ["rateLimit", "abuseGuard"]) {
    if (before.features[guard] === true && after.features[guard] !== true) {
      found.push(at(`features.${guard}`));
    }
  }
  // The live view is turned on in a market's block, never by a row. So is
  // a machine that runs model-written code (HX30): FD1 still turns it on for the founders at
  // `internal`. The usage counts left this list once the notice before counting testers shipped
  // (beta gate F4, decision KB4): a founder's audited row may turn them on, and above `internal`
  // the plane refuses it unless `copy.beta.usageNotice` is written (`usageCountsNeedNotice`).
  // An errand's escalation (er-ship, EI1; esc, EX7): FD1 turns it on for the founders at
  // `internal`, and only a reviewed deploy turns it on anywhere else.
  for (const feature of [
    "liveView",
    "codeExecution",
    "errandEscalation",
  ] as const) {
    if (after.features[feature] === true && before.features[feature] !== true) {
      found.push(at(`features.${feature}`));
    }
  }
  found.push(...liveViewLoosened(before, after).map(at));
  if (
    ageStrictness.indexOf(after.age.unverifiedMode) <
      ageStrictness.indexOf(before.age.unverifiedMode) ||
    after.age.assurance !== before.age.assurance ||
    after.age.legal < before.age.legal ||
    (before.age.effectiveFrom ?? "") < (after.age.effectiveFrom ?? "") ||
    // Lower, and someone it should reach is not deleted. Higher, and a word that is wrong takes
    // an adult's data with it. Either way a reading of a law, so neither is a row's to move.
    after.age.deleteBelow !== before.age.deleteBelow
  ) {
    found.push(at("age"));
  }
  if (
    before.proactive.promotional === "off" &&
    after.proactive.promotional !== "off"
  ) {
    found.push(at("proactive.promotional"));
  }
  // What an automated obligation rests on, so a row cannot turn off the control behind it.
  if (quietHoursLoosened(before, after)) found.push(at("proactive.quietHours"));
  if (after.proactive.dailyCap > before.proactive.dailyCap) {
    found.push(at("proactive.dailyCap"));
  }
  // E12's guardrail lowers it; nothing but the file raises it (EQ72). Left out is the rules' three.
  if (
    (after.proactive.followUpsPerWeek ?? 3) >
    (before.proactive.followUpsPerWeek ?? 3)
  ) {
    found.push(at("proactive.followUpsPerWeek"));
  }
  if (
    after.proactive.optOutBusinessDays > before.proactive.optOutBusinessDays
  ) {
    found.push(at("proactive.optOutBusinessDays"));
  }
  if (!sameJson(before.safety.reportingStates, after.safety.reportingStates)) {
    found.push(at("safety.reportingStates"));
  }
  // It drives what we may claim, so a row could otherwise make a claim true on paper.
  if (before.retention.mode !== after.retention.mode) {
    found.push(at("retention.mode"));
  }
  // A row can have something kept for less time, and never for longer. A floor is the law's
  // to set, so a row cannot move it either way.
  for (const field of [
    "messagesDays",
    "infrastructureLogsDays",
    "attachmentHours",
    "screenshotDays",
    "memoryIdleMonths",
    "consentKeptMonths",
  ] as const) {
    if (after.retention[field] > before.retention[field]) {
      found.push(at(`retention.${field}`));
    }
  }
  if (
    JSON.stringify(before.retention.floors) !==
    JSON.stringify(after.retention.floors)
  ) {
    found.push(at("retention.floors"));
  }
  if (!sameJson(before.retention.auditMonths, after.retention.auditMonths)) {
    found.push(at("retention.auditMonths"));
  }
  // Traces, delivery rows and their sources purge at a fixed 35 days (`core/audit/retention.ts`),
  // so a row may not change what the schedule says of them until the purge reads it (122).
  if (before.retention.tracesDays !== after.retention.tracesDays) {
    found.push(at("retention.tracesDays"));
  }
  if (before.retention.zeroClaimNeeds !== after.retention.zeroClaimNeeds) {
    found.push(at("retention.zeroClaimNeeds"));
  }
  // A code added to one key can take a number away from a stricter one, so neither way is a
  // row's. A new overlay is a one-line reviewed change to the file.
  if (!sameJson(before.subdivision, after.subdivision)) {
    found.push(at("subdivision"));
  }
  return found;
}

/**
 * Everything the product says on its own behalf, which a row has no business in. Each is a claim
 * to someone: that this is an AI, where to turn in a crisis, what was deleted, what a place
 * offers. A row is for switching off and tightening, and none of those is either, so a change
 * here takes a reviewed deploy. An env entry doing it is named by the doctor, and the schema
 * holds what every source has to keep saying, whoever edits it.
 */
function wordingChanges(
  base: ControlPlane,
  next: ControlPlane
): readonly string[] {
  const found: string[] = [];
  if (!sameJson(base.product, next.product)) found.push("product");
  if (!sameJson(base.pages, next.pages)) found.push("pages");
  if (!sameJson(base.hostedPages, next.hostedPages)) {
    found.push("hostedPages");
  }
  const was = new Map(Object.entries(base.copy));
  for (const [key, value] of Object.entries(next.copy)) {
    if (!sameJson(was.get(key), value)) found.push(`copy.${key}`);
  }
  for (const [id, after] of Object.entries(next.markets)) {
    const before = Object.hasOwn(base.markets, id)
      ? base.markets[id]
      : undefined;
    if (before) {
      if (before.disclosure !== after.disclosure) {
        found.push(`markets.${id}.disclosure`);
      }
      if (!sameJson(before.notices, after.notices)) {
        found.push(`markets.${id}.notices`);
      }
      if (before.safety.crisisResource !== after.safety.crisisResource) {
        found.push(`markets.${id}.safety.crisisResource`);
      }
      if (before.decline.text !== after.decline.text) {
        found.push(`markets.${id}.decline.text`);
      }
    }
  }
  return found;
}

/** A place a vendor or a sanction shuts, or whose law nobody has read. See `lockedOpenings`. */
function isLocked(market: MarketConfig) {
  return (
    market.status === "deny" ||
    market.holds.some((hold) => hold.ceiling === "deny") ||
    market.regimes.includes(unreviewedRegimeId)
  );
}

/** A status at which a market serves someone: the founders, testers or the public. */
function servesAnyone(status: string) {
  return status === "internal" || status === "beta" || status === "live";
}

/**
 * What no source but the file can do: open a place a vendor or a sanction denies, or say a law
 * was read that nobody has read. Decision C3 says nothing opens the first, `internal` included,
 * and C5 that nothing can sign the second. An env entry can do almost anything else, because
 * it is a deploy and the doctor names it. These it cannot, however it gets there: by taking the
 * hold away, lowering it, moving the status, or moving the country to a market that serves.
 * Nor can it add a market to the list a market of places alone seats testers from (CBA2): the one
 * opening a row makes is a seat for one named number, by `pnpm ctl beta accept`, inside that list
 * and the file's cap, and `pnpm ctl set` refuses to write a seat itself. Nor can it change what the
 * file reads a market as for a place (`beta.reading`, CBA14), which the cell's allowance reads.
 */
function lockedOpenings(
  base: ControlPlane,
  next: ControlPlane
): readonly string[] {
  const found: string[] = [];
  for (const [id, before] of Object.entries(base.markets)) {
    if (isLocked(before)) {
      const after = Object.hasOwn(next.markets, id)
        ? next.markets[id]
        : undefined;
      const at = (field: string) => `markets.${id}.${field}`;
      if (!after) {
        found.push(`markets.${id}`);
      } else {
        const denyHolds = before.holds.filter(
          (hold) => hold.ceiling === "deny"
        );
        if (
          denyHolds.some(
            (hold) =>
              !after.holds.some(
                (kept) => kept.id === hold.id && kept.ceiling === "deny"
              )
          )
        ) {
          found.push(at("holds"));
        }
        if (before.status === "deny" && after.status !== "deny") {
          found.push(at("status"));
        }
        if (
          before.regimes.includes(unreviewedRegimeId) &&
          !after.regimes.includes(unreviewedRegimeId)
        ) {
          found.push(at("regimes"));
        }
        if (
          before.countries.some((country) => !after.countries.includes(country))
        ) {
          found.push(at("countries"));
        }
      }
    }
  }
  // What the file reads a market as for a place (CBA14) is the file's alone: no row or env sets it,
  // either way, so none can widen a refused market at the cell.
  for (const [id, after] of Object.entries(next.markets)) {
    const before = Object.hasOwn(base.markets, id)
      ? base.markets[id]
      : undefined;
    if (before?.beta.reading !== after.beta.reading) {
      found.push(`markets.${id}.beta.reading`);
    }
  }
  // A country's market the file refuses (a sanctions regime reaches it, fully or partly, or the
  // model vendor refuses it: CBA14, the founder's ruling of 2026-12-07) serves nobody by any row or
  // env entry: none raises it to a status that serves, so no listed person and no env data policy
  // can open it. Nor the tables that are no country's (`__default__`, `__held__`): a number lands
  // there only where no market names its country, so nothing was read about it (OBR2).
  for (const [id, before] of Object.entries(base.markets)) {
    const after = Object.hasOwn(next.markets, id)
      ? next.markets[id]
      : undefined;
    if (
      after !== undefined &&
      before.beta.reading === "refused" &&
      !before.placesOnly &&
      !before.devOnly &&
      !servesAnyone(before.status) &&
      servesAnyone(after.status)
    ) {
      found.push(`markets.${id}.status`);
    }
  }
  // Nor its data policy or its decline loosened, by an env entry as much as a row (OBR7): what it
  // keeps of anyone, and whether it keeps them at all, stays the file's.
  const loosenedPolicy = policyLoosenings(base, next);
  for (const [id, before] of Object.entries(base.markets)) {
    const after = Object.hasOwn(next.markets, id)
      ? next.markets[id]
      : undefined;
    if (
      after === undefined ||
      before.beta.reading !== "refused" ||
      before.placesOnly ||
      before.devOnly
    ) {
      continue;
    }
    found.push(
      ...loosenedPolicy.filter((path) =>
        path.startsWith(`markets.${id}.dataPolicy.`)
      )
    );
    if (
      captureOpenness.indexOf(after.decline.mode) >
      captureOpenness.indexOf(before.decline.mode)
    ) {
      found.push(`markets.${id}.decline.mode`);
    }
  }
  // The list of markets a place alone may seat from is the file's reading of the country table
  // (CBA2), and the file's alone (CBA10): no other source changes it either way. A kill for one
  // country is `beta.placesStopped` on that country's market, which names only what it takes away,
  // so a later file that lists another country differently can never refuse it as an addition.
  for (const [id, after] of Object.entries(next.markets)) {
    const before = Object.hasOwn(base.markets, id)
      ? base.markets[id]
      : undefined;
    if (!after.placesOnly && before?.placesOnly !== true) continue;
    if (!sameJson(before?.beta.seatsFrom ?? [], after.beta.seatsFrom ?? [])) {
      found.push(`markets.${id}.beta.seatsFrom`);
    }
  }
  return found;
}

/**
 * The model chains a market's own overrides name that reach an adapter its chain did not (ORV7):
 * `adapters` against what the market reached before (its own list or its stack's, and its stack's
 * route adapters), and each quick-decision family's against that family's before. Only what the
 * market's overrides say is read, so a row that narrows a list, or names one it had, is not counted.
 */
function lengthenedChains(
  base: ControlPlane,
  before: MarketConfig,
  after: MarketConfig
): readonly string[] {
  const own = after.overrides.llm;
  if (own === undefined) return [];
  const stack = ownEntry(base.stacks, before.stack)?.llm;
  const reached = new Set([
    ...(before.overrides.llm?.adapters ?? stack?.adapters ?? []),
    ...Object.values(stack?.routeAdapters ?? {}).flat(),
  ]);
  const found: string[] = [];
  if (own.adapters?.some((adapter) => !reached.has(adapter)) === true) {
    found.push("adapters");
  }
  for (const [family, chain] of Object.entries(own.decide ?? {})) {
    const had = new Set([
      ...(ownEntry(before.overrides.llm?.decide ?? {}, family) ?? []),
      ...(ownEntry(stack?.decide ?? {}, family) ?? []),
    ]);
    if (chain.some((adapter) => !had.has(adapter))) {
      found.push(`decide.${family}`);
    }
  }
  return found;
}

/** Whether a rail is open in this market beside a tester listed there (OBR4). */
function railed(plane: ControlPlane, id: string) {
  return (
    railsOpenIn(plane, id) &&
    (ownEntry(plane.markets, id)?.beta.allowlist.length ?? 0) > 0
  );
}

/** Each market where a rail is open beside a listed tester now and was not before (OBR4). */
function railsBesideTesters(base: ControlPlane, next: ControlPlane) {
  return Object.keys(next.markets).filter(
    (id) => railed(next, id) && !railed(base, id)
  );
}

/** Status is the ladder's to judge going up, except for a place shut for a reason. */
function shutStatusLoosened(before: MarketConfig, after: MarketConfig) {
  if (before.status === "deny") return after.status !== "deny";
  return (
    before.status === "hold" &&
    after.status !== "hold" &&
    after.status !== "deny"
  );
}

/**
 * What moves real money or acts on a real site, turned on past the file: only `pnpm ctl
 * payment-rails` is meant to (BK13), and its rows are the database's, so this reads the
 * environment's layer alone, and the doctor warns rather than refusing anything (AF15).
 */
function moneyLoosenings(
  base: ControlPlane,
  next: ControlPlane
): readonly string[] {
  const found: string[] = [];
  for (const [id, after] of Object.entries(next.markets)) {
    const before = ownEntry(base.markets, id);
    if (!before) continue;
    for (const name of ["paymentRails", "realSiteBrowsing"] as const) {
      if (
        ownEntry(before.features, name) !== true &&
        ownEntry(after.features, name) === true
      ) {
        found.push(`markets.${id}.features.${name}`);
      }
    }
    const was = new Set(before.payments.railsAt);
    if (after.payments.railsAt.some((status) => !was.has(status))) {
      found.push(`markets.${id}.payments.railsAt`);
    }
  }
  return found;
}

function policyLoosenings(
  base: ControlPlane,
  next: ControlPlane
): readonly string[] {
  const found: string[] = [];
  const lists = [
    "allowProcessingIn",
    "allowAtRestIn",
    "allowMetadataIn",
    "namedExceptions",
  ] as const;

  for (const [id, after] of Object.entries(next.markets)) {
    const before = Object.hasOwn(base.markets, id)
      ? base.markets[id]
      : undefined;
    if (!before) {
      found.push(`markets.${id}: a new market`);
      continue;
    }
    if (before.devOnly !== after.devOnly) {
      found.push(`markets.${id}.devOnly`);
    }
    // A market of places alone is the file's to make (CBA1).
    if (!before.placesOnly && after.placesOnly) {
      found.push(`markets.${id}.placesOnly`);
    }
    // A kill of the closed beta's places that the file or the environment set is never cleared by a
    // row (CBA10); a row's own kill is cleared by an audited unset, or a set to false (CBA14).
    if (
      before.beta.placesStopped === true &&
      after.beta.placesStopped !== true
    ) {
      found.push(`markets.${id}.beta.placesStopped`);
    }
    // Which model reads the founders' words at `internal` is the file's to say (EQ12, EQ61): a row
    // may take the internal stack away, and never add or change one.
    if (
      after.internalStack !== undefined &&
      after.internalStack !== before.internalStack
    ) {
      found.push(`markets.${id}.internalStack`);
    }
    // A chain only gets shorter at run time (docs/architecture.md): a row may take a model vendor
    // off a market's own chain, and never put one on that it did not reach (ORV7).
    for (const lengthened of lengthenedChains(base, before, after)) {
      found.push(`markets.${id}.overrides.llm.${lengthened}`);
    }
    for (const { adapter, route, model } of unevaluatedMoves(base, next, id)) {
      found.push(
        `markets.${id} (model "${model}" on route "${route}" of "${adapter}" has no route eval passed)`
      );
    }
    // The trap guard acts on one model's reading of a message, so a row may turn it on at
    // `internal` only once that reading has a pass on record (decision RT4, narrowing AB7).
    if (trapGuardTurnedOnUnmeasured(base, next, id)) {
      const reader = trapReader(next, id);
      found.push(
        `markets.${id}.features.abuseGuardAtInternal (the trap reading of model "${reader?.model ?? "none"}" on "${reader?.adapter ?? "none"}" has no attack eval passed)`
      );
    }
    if (shutStatusLoosened(before, after)) {
      found.push(`markets.${id}.status`);
    }
    // Either way. Taking a country out of a held market is how a London number stops being held.
    if (
      after.countries.some((country) => !before.countries.includes(country)) ||
      before.countries.some((country) => !after.countries.includes(country))
    ) {
      found.push(`markets.${id}.countries`);
    }
    const channelsBefore = new Map(Object.entries(before.channels));
    for (const [channel, toggle] of Object.entries(after.channels)) {
      if (toggle.rcs === true && channelsBefore.get(channel)?.rcs !== true) {
        found.push(`markets.${id}.channels.${channel}.rcs`);
      }
    }
    found.push(...complianceLoosenings(id, before, after));
    if (spendLoosened(before.spend, after.spend)) {
      found.push(`markets.${id}.spend`);
    }
    // More room for invited testers opens the market to more people (decision LB2), and so do
    // more invites in each tester's hands (OB2).
    if ((after.beta.inviteCap ?? 0) > (before.beta.inviteCap ?? 0)) {
      found.push(`markets.${id}.beta.inviteCap`);
    }
    if ((after.beta.invitesEach ?? 0) > (before.beta.invitesEach ?? 0)) {
      found.push(`markets.${id}.beta.invitesEach`);
    }
    const from = before.dataPolicy;
    const to = after.dataPolicy;
    for (const list of lists) {
      const was: readonly string[] = from[list];
      const now: readonly string[] = to[list];
      if (now.some((item) => !was.includes(item))) {
        found.push(`markets.${id}.dataPolicy.${list}`);
      }
    }
    for (const list of [
      "allowTlsTerminationIn",
      "allowHumanAccessIn",
    ] as const) {
      const was: readonly string[] | undefined = from[list];
      const now: readonly string[] | undefined = to[list];
      if (was && (!now || now.some((item) => !was.includes(item)))) {
        found.push(`markets.${id}.dataPolicy.${list}`);
      }
    }
    if (from.requireNoTraining && !to.requireNoTraining) {
      found.push(`markets.${id}.dataPolicy.requireNoTraining`);
    }
    if (from.requireZdrFor.some((port) => !to.requireZdrFor.includes(port))) {
      found.push(`markets.${id}.dataPolicy.requireZdrFor`);
    }
    if (rank(to.minEnforcement) < rank(from.minEnforcement)) {
      found.push(`markets.${id}.dataPolicy.minEnforcement`);
    }
  }

  for (const rule of base.rules) {
    const after = next.rules.find((candidate) => candidate.id === rule.id);
    if (!after) {
      found.push(`rules.${rule.id}: removed`);
      continue;
    }
    if (JSON.stringify(after.when) !== JSON.stringify(rule.when)) {
      found.push(`rules.${rule.id}.when`);
    }
    const strength = { allow: 0, require_approval: 1, deny: 2 };
    if (strength[after.effect] < strength[rule.effect]) {
      found.push(`rules.${rule.id}.effect`);
    }
    if (rule.enabled && !after.enabled && rule.effect !== "allow") {
      found.push(`rules.${rule.id}.enabled`);
    }
    if (!rule.enabled && after.enabled && rule.effect === "allow") {
      found.push(`rules.${rule.id}.enabled`);
    }
  }
  for (const rule of next.rules) {
    const isNew = !base.rules.some((candidate) => candidate.id === rule.id);
    if (isNew && rule.effect !== "deny") found.push(`rules.${rule.id}: new`);
  }

  if (JSON.stringify(base.gated) !== JSON.stringify(next.gated)) {
    const kept = base.gated.every((selector) =>
      next.gated.some(
        (candidate) => JSON.stringify(candidate) === JSON.stringify(selector)
      )
    );
    if (!kept) found.push("gated");
  }
  if (JSON.stringify(base.attestations) !== JSON.stringify(next.attestations)) {
    found.push("attestations");
  }
  // What the law asks is read and reviewed, and a row cannot edit what it asks.
  if (JSON.stringify(base.regimes) !== JSON.stringify(next.regimes)) {
    found.push("regimes");
  }
  if (JSON.stringify(base.routeEvals) !== JSON.stringify(next.routeEvals)) {
    found.push("routeEvals");
  }
  if (!sameJson(base.attackEvals, next.attackEvals)) found.push("attackEvals");
  if (JSON.stringify(base.tools) !== JSON.stringify(next.tools)) {
    found.push("tools");
  }
  // A row is refused this by path. An env entry can move it, and the doctor has to say so, because
  // the ledger's copies outside are read by cell, and the step a market's data takes is too.
  if (!sameJson(base.cell, next.cell)) found.push("cell");
  // The doctor fails a live market on these, so a row cannot get one past it by shortening them.
  if (base.requiredPorts.some((port) => !next.requiredPorts.includes(port))) {
    found.push("requiredPorts");
  }
  // What the file switched off stays off. A row can only add to what is off.
  for (const [adapter, toggle] of Object.entries(base.adapters)) {
    const after = Object.hasOwn(next.adapters, adapter)
      ? next.adapters[adapter]
      : undefined;
    if (!toggle.enabled && after?.enabled !== false) {
      found.push(`adapters.${adapter}`);
    }
  }
  // Where every flight search starts is an address our browser opens for everyone (WY1).
  if (!sameJson(base.browser.flightSearch, next.browser.flightSearch)) {
    found.push("browser.flightSearch");
  }
  // So is where a table search starts (C3): the file names those sites, and a row never does.
  if (!sameJson(base.browser.tableListings, next.browser.tableListings)) {
    found.push("browser.tableListings");
  }
  // A test site is one the browser reaches in every market, so a row can take one away and never
  // add one (decision RV1).
  for (const domain of next.browser.testSites) {
    if (!base.browser.testSites.includes(domain)) {
      found.push(`browser.testSites (${domain})`);
    }
  }
  // A site the file holds back stays held back. A row can make the table stricter, never looser.
  for (const [domain, policy] of Object.entries(base.browser.domains)) {
    const after = Object.hasOwn(next.browser.domains, domain)
      ? next.browser.domains[domain]
      : undefined;
    if (!after || stricterOf(after, policy) !== after) {
      found.push(`browser.domains (${domain})`);
    }
  }
  found.push(...wordingChanges(base, next));
  return found;
}

// Applying layers ---------------------------------------------------------------

type ApplyResult =
  | {
      readonly ok: true;
      readonly plane: ControlPlane;
      readonly tree: JsonValue;
    }
  | { readonly ok: false; readonly issues: readonly string[] };

function applyEntries(
  input: {
    readonly tree: JsonValue;
    readonly current: ControlPlane;
    readonly source: OverrideSource;
    readonly extraIssues: (plane: ControlPlane) => readonly string[];
  },
  entries: readonly OverrideEntry[]
): ApplyResult {
  let candidate = input.tree;
  const issues: string[] = [];
  for (const { path, value } of entries) {
    const pathIssue = layerPathIssue(input.source, path);
    if (pathIssue) {
      issues.push(pathIssue);
      continue;
    }
    try {
      candidate = setAtPath(candidate, path, value);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : `"${path}" failed.`);
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const validated = validateControlPlane(candidate);
  if (!validated.ok) return validated;

  // Only what this layer introduces. An old problem elsewhere in the config must
  // not stop an emergency kill from applying. The doctor reports that one itself.
  const existing = new Set(input.extraIssues(input.current));
  const introduced = input
    .extraIssues(validated.plane)
    .filter((issue) => !existing.has(issue));
  if (introduced.length > 0) return { ok: false, issues: introduced };

  // Whoever asks. This is the one thing an env entry cannot do, so it is refused and reported,
  // which stops a server starting, and the entries beside it still apply.
  const opened = lockedOpenings(input.current, validated.plane);
  if (opened.length > 0) {
    return {
      ok: false,
      issues: opened.map((what) =>
        what.endsWith(".beta.seatsFrom") || what.endsWith(".beta.reading")
          ? `${what} is the file's alone, either way: a kill for one country is markets.<id>.beta.placesStopped on its own market, which names only what it takes away (CBA10, CBA14).`
          : `${what} opens a place a vendor or a sanction denies, or whose local law nobody has reviewed, which takes a reviewed deploy of the file.`
      ),
    };
  }

  // A tester's own terms are `pnpm ctl beta set`'s, on the ledger, counted against founder level's
  // most there (CBA12, OBR8): never the environment's, which nothing counts.
  if (input.source === "env") {
    const terms = Object.entries(validated.plane.markets)
      .filter(
        ([id, after]) =>
          !sameJson(
            ownEntry(input.current.markets, id)?.beta.terms ?? {},
            after.beta.terms ?? {}
          )
      )
      .map(([id]) => id);
    if (terms.length > 0) {
      return {
        ok: false,
        issues: terms.map(
          (id) =>
            `markets.${id}.beta.terms: a tester's own terms are pnpm ctl beta set's, on the ledger, never the environment's (CBA12).`
        ),
      };
    }
  }

  // A rail that moves money never reaches a closed-beta tester (CBT2, CBA14), from any source: an
  // env entry that turns one on where testers are listed, a row that lists a tester where one is
  // on, or a row taken away that uncovers one, is refused, which stops a server's boot (OBR4).
  const besideTesters = railsBesideTesters(input.current, validated.plane);
  if (besideTesters.length > 0) {
    return {
      ok: false,
      issues: besideTesters.map(
        (id) =>
          `markets.${id}: a rail that moves money would be on where closed-beta testers are listed, and it never reaches them (CBT2, CBA14). Revoke them first with pnpm ctl beta revoke, or leave the rail off.`
      ),
    };
  }

  // A row answers for what it changes, and not for what a deploy's env already did. Held
  // against the file, any env entry that loosened something would refuse every stored kill.
  if (input.source === "db") {
    const loosened = policyLoosenings(input.current, validated.plane);
    if (loosened.length > 0) {
      return {
        ok: false,
        issues: loosened.map(
          (what) =>
            `${what} loosens what the file promises, which takes a reviewed deploy, not a database row.`
        ),
      };
    }
  }
  return { ok: true, plane: validated.plane, tree: candidate };
}

/**
 * Every entry that can apply, and why the others cannot. All at once first, because
 * entries can depend on each other. Failing that, one by one, going round again while
 * anything still lands, so the order they happen to be in does not matter.
 */
function applyLayer(
  input: Omit<Parameters<typeof applyEntries>[0], "source" | "current"> & {
    readonly current: ControlPlane;
  },
  layer: OverrideLayer
) {
  const context = { ...input, source: layer.source };
  const whole = applyEntries(context, layer.entries);
  if (whole.ok) {
    return {
      plane: whole.plane,
      tree: whole.tree,
      applied: layer.entries,
      rejected: new Map<string, readonly string[]>(),
    };
  }

  let { current: plane, tree } = input;
  let remaining = layer.entries;
  const applied: OverrideEntry[] = [];
  const rejected = new Map<string, readonly string[]>();
  for (let progress = true; progress && remaining.length > 0;) {
    progress = false;
    const left: OverrideEntry[] = [];
    for (const entry of remaining) {
      const result = applyEntries({ ...context, current: plane, tree }, [
        entry,
      ]);
      if (result.ok) {
        ({ plane, tree } = result);
        applied.push(entry);
        rejected.delete(entry.path);
        progress = true;
      } else {
        rejected.set(entry.path, result.issues);
        left.push(entry);
      }
    }
    remaining = left;
  }
  return { plane, tree, applied, rejected };
}

/** An entry that switches something off. It holds whatever a later layer says. */
function isKillEntry({ path, value }: OverrideEntry) {
  if (path.endsWith(".enabled")) return value === false;
  // The closed beta's places stopped for one market (CBA10).
  if (/^markets\.[^.]+\.beta\.placesStopped$/u.test(path))
    return value === true;
  // A market's feature, or a part of its live view, switched off is a kill too (finding 106).
  if (/^markets\.[^.]+\.(?:features|browser\.liveView)\.[^.]+$/u.test(path)) {
    return value === false;
  }
  if (/^markets\.[^.]+\.status$/u.test(path)) {
    return (
      value === "off" ||
      value === "waitlist" ||
      value === "hold" ||
      value === "deny"
    );
  }
  return isJsonObject(value) && value.enabled === false;
}

function overlaps(left: string, right: string) {
  return (
    left === right ||
    left.startsWith(`${right}.`) ||
    right.startsWith(`${left}.`)
  );
}

/**
 * Layer overrides onto the file config. What cannot apply is refused entry by entry
 * and reported, so doctor and boot can fail loudly, and what can apply does.
 */
export function buildEffectiveControlPlane(input: {
  readonly file: ControlPlane;
  readonly layers: readonly OverrideLayer[];
  readonly declarations: readonly DataHandling[];
  /** Checks that need the adapter registry, such as unknown adapter ids. */
  readonly extraIssues?:
    | ((plane: ControlPlane) => readonly string[])
    | undefined;
}): EffectiveControlPlane {
  const extraIssues = input.extraIssues ?? (() => []);
  let plane = input.file;
  let tree = controlPlaneTree(input.file);
  const applied: (OverrideEntry & { readonly source: OverrideSource })[] = [];
  const rejected: RejectedLayer[] = [];
  let loosenedByEnv: readonly string[] = [];

  for (const layer of input.layers) {
    if (layer.unreadable) {
      rejected.push({
        source: layer.source,
        issues: [layer.unreadable],
        paths: [],
        unreadable: true,
      });
      continue;
    }
    if (layer.entries.length === 0) continue;
    const result = applyLayer({ tree, current: plane, extraIssues }, layer);
    ({ plane, tree } = result);
    applied.push(
      ...result.applied.map((entry) => ({ ...entry, source: layer.source }))
    );
    if (layer.source === "env") {
      loosenedByEnv = [
        ...policyLoosenings(input.file, plane),
        ...moneyLoosenings(input.file, plane),
      ];
    }
    if (result.rejected.size > 0) {
      rejected.push({
        source: layer.source,
        issues: [...result.rejected].flatMap(([path, issues]) =>
          issues.map((issue) =>
            issue.includes(path) ? issue : `"${path}": ${issue}`
          )
        ),
        paths: [...result.rejected.keys()],
        unreadable: false,
      });
    }
  }

  const envEntries = applied.filter((entry) => entry.source === "env");
  const dbEntries = applied.filter((entry) => entry.source === "db");
  const shadowedEnvPaths = envEntries.flatMap((entry) =>
    dbEntries.some((row) => overlaps(row.path, entry.path)) ? [entry.path] : []
  );

  // A feature someone turned off on purpose, in the database or the environment, stays off, and so
  // does a part of a live view a row or the environment narrowed (decision SW1).
  const turnedOff = new Set(
    applied
      .filter(
        (entry) =>
          entry.value === false &&
          /^markets\.[^.]+\.(?:features|browser\.liveView)\./.test(entry.path)
      )
      .map((entry) => entry.path)
  );
  // A market whose spend a row or the environment set keeps what was set: the overlay never
  // raises a ceiling someone lowered on purpose (SC7). A row that names only the founders' own
  // ceiling is that ceiling, lowered with ctl (TC1), so the overlay applies it rather than skipping
  // the market and leaving the founders on the market's public ceiling (H0).
  const spendSet = new Set(
    applied.flatMap((entry) => {
      const match =
        /^markets\.([^.]+)\.spend(?:\.(?!internalCeilingMicros$)|$)/u.exec(
          entry.path
        );
      return match?.[1] === undefined ? [] : [match[1]];
    })
  );
  plane = foundersGetEverything(cellPlacesOverlay(plane), turnedOff, spendSet);

  // The emergency switch has to be the strongest one. Nothing stored, and not the founders'
  // overlay, can undo it.
  const envKills = envEntries.filter(isKillEntry);
  if (envKills.length > 0) {
    // Onto the plane as it now stands, the founders' overlay included, so a kill takes away only
    // what it names (finding 107). The overlay already left every killed feature off.
    const held = applyEntries(
      {
        tree: controlPlaneTree(plane),
        current: plane,
        source: "env",
        extraIssues,
      },
      envKills
    );
    if (held.ok) plane = held.plane;
  }

  return {
    plane,
    version: policyVersionOf(plane, input.declarations),
    applied,
    rejected,
    shadowedEnvPaths,
    loosenedByEnv,
  };
}

/**
 * Founders get everything (founder, 2026-11-08, decision FD1). A market standing at `internal`
 * serves the founders and the closed-beta testers beside them, so there every feature is on,
 * including ones added later, except the few below. Since the founders' rule of 2026-12-08 (EON8:
 * "everything on means only stuff that we have API access and is actually working") a switch
 * leaves this list only where what it needs is on the server and a test shows it working; what
 * stays names its reason.
 */
const notForTheOverlay: ReadonlySet<string> = new Set([
  // No payment processor's key is on the server, and Razorpay needs a business set up (EON8).
  "paymentRails",
  "bookingFromBalance",
  "storedCards",
  "rateLimit",
  "abuseGuard",
  "rateLimitAtInternal",
  "abuseGuardAtInternal",
  "actionMonitor",
  // The full chat check (EON9, superseding EON1 for this switch): on at `internal` in the release
  // gate of v0.33.39 it held replies its questions read as not answering (a voice note's heard words
  // and a tapped label never reach its message, `ownWordsOfBody`), held a crisis referral's turn, and
  // reran the turn, so the person got the rerun's words, an earlier turn's answer or a bare "Okay."
  // Its held replies are in ten lane runs' databases (eq, made, people, documents and
  // documents-public, protocols, app, render, speed, and e2e-reactions on the live model). Off for
  // the founders too until its input carries heard and tapped words, crisis turns are exempt, and
  // the lanes pass.
  "judgeChatReplies",
  // Built, not yet shown working end to end (EON10, superseding EON1 for these four): no passing
  // lane scenario or test through the real path takes their branch with the switch on.
  // `judgeCompaction`: e2e-chains' GAP-55 turns it on and judged no compaction ("0 compactions
  // judged"). `noticeOwnBubble`: no periodic notice reaches a founder at `internal` (DN1), e2e-eq's
  // people are all founders, and no test sends a sad turn's reply with it on. `momentEveningTrial`:
  // no lane shows a follow-up going in its window. `eqNeedWords`: its paired test was undecided
  // (B4X7) and no lane reads what the line changes. The notice and the trial also amend the
  // founders' DN2 and PH3 (EQ60, EQ9).
  "judgeCompaction",
  "noticeOwnBubble",
  "momentEveningTrial",
  "eqNeedWords",
  // With it on, a plain message's reply starts at triage and the reaction beside their words is
  // placed only after the reply went (tests/agent/messaging/reacting.test.ts, its four cases of a
  // reaction beside words fail at `internal`), so the founders would lose it (EON1).
  "replyAtTriage",
  "firstBubbleEarly",
  // Beta one's early bubble, on for the founders only once it has been measured.
  "chatFirstBubbleEarly",
  // N21 is not confirmed (the founders' ruling of 2026-11-10), and our own LinkedIn OAuth app is
  // not set up (EON8): LinkedIn stays at its notification mail, and posting through its API and
  // co-browse in their own session stay off for the founders too (8G).
  "linkedinConnector",
  "linkedinCobrowse", // gitleaks:allow -- a switch's name, not a secret.
  // Field round 2 (B10): Granola's MCP route has no redirect URI and an assumed answer's shape
  // (CDT5). Call digests reach the founders: drive.file is on the consent screen (AF1, AF2).
  "granolaMcpConnector",
  // `errandEscalation` left this list with the redesign on provable silence (esc, EX7): on for the
  // founders at `internal`, and still turned on anywhere else only by a reviewed deploy
  // (`complianceLoosenings`).
  // x402 and A2A's x402 extension are plumbing on fakes and a test network until the founders give
  // the product a wallet (AGP11 as they changed it on 2026-11-25, AGB-p6-p7-5).
  "x402Payments",
  // `screenQueue` left this list once the guard bench read it at 4 slots (ruling R4, decision
  // G7G1): 0 of 18 frozen pages unscreened in each of three runs, a background read's p90 about
  // 8 s inside its 20 s budget. The doctor checks the guard's slots wherever it is on (BOV15).
  // `moneyLastMile` (it opens the person's own app, no key; e2e-groups' GR-06 runs it on) and
  // `chatSentinelHandOver` (e2e-speed's "[[work]] into a run with tools" runs it on at `internal`)
  // left it with the founders' decision of 2026-12-08 (EON1, EON3, EON8, EON10).
]);

/** A list with more places in it, each once. */
function widenedBy<T extends string>(list: readonly T[], more: readonly T[]) {
  return [...new Set([...list, ...more])];
}

/**
 * Where a market at `internal` keeps its listed people's data, where the deployment says its cell
 * may hold them (`cell.placesAtInternal`, decisions CBA9 and CBA14): a market with no hold whose data
 * policy at rest and for account data is still exactly that of a place with no law read
 * (`__default__`'s) is widened by the cell's own places, at rest (the cell's and each backup's) and
 * for account data, as the host's derived env widened each market it served by hand before. Only a
 * market the file itself reads as taking places there is: the market of places alone, a market the
 * file reads as `own`, and a founders' own capped market (read as `seat`, with an invite cap the file
 * gave it, such as et). A market the file refuses (sanctioned fully or partly, refused by the model
 * vendor) or holds is never widened, whatever a row sets its status to: its people are seated, and
 * it stays as it is. A market whose own reading is stricter, or a row tightened, no longer matches,
 * so it is never widened past that reading; a market below `internal` serves nobody. Applied after
 * every layer, as the founders' overlay is, so no row answers for it.
 */
function cellPlacesOverlay(plane: ControlPlane): ControlPlane {
  const { cell } = plane;
  const reference = ownEntry(plane.markets, "__default__")?.dataPolicy;
  if (cell.placesAtInternal !== true || reference === undefined) return plane;
  const atRest = [
    cell.atRest,
    ...(cell.backups ?? []).flatMap((target) =>
      target.atRest === undefined ? [] : [target.atRest]
    ),
  ];
  let changed = false;
  const markets: Record<string, ControlPlane["markets"][string]> = {};
  for (const [id, market] of Object.entries(plane.markets)) {
    const plain =
      sameJson(market.dataPolicy.allowAtRestIn, reference.allowAtRestIn) &&
      sameJson(market.dataPolicy.allowMetadataIn, reference.allowMetadataIn);
    const takesPlaces =
      market.placesOnly ||
      market.beta.reading === "own" ||
      (market.beta.reading === "seat" && (market.beta.inviteCap ?? 0) > 0);
    if (
      market.status !== "internal" ||
      market.devOnly ||
      market.holds.length > 0 ||
      !plain ||
      !takesPlaces
    ) {
      markets[id] = market;
      continue;
    }
    changed = true;
    markets[id] = {
      ...market,
      dataPolicy: {
        ...market.dataPolicy,
        allowAtRestIn: widenedBy(market.dataPolicy.allowAtRestIn, atRest),
        allowMetadataIn: widenedBy(market.dataPolicy.allowMetadataIn, [
          cell.metadata,
        ]),
      },
    };
  }
  return changed ? { ...plane, markets } : plane;
}

/**
 * At `internal` a founder's day is a test day, so the market's own ceiling for them is its
 * `internalCeilingMicros` where it states one (decision SC7): the cot-shopping run found
 * India's $0.25 beta ceiling, which degrades at 80%, leaving each of three parts
 * $0.057. Never lower than the ceiling, and never where a row set the spend.
 */
function foundersSpend(market: ControlPlane["markets"][string]) {
  const spend = market.spend;
  if (
    market.status !== "internal" ||
    spend?.internalCeilingMicros === undefined ||
    spend.internalCeilingMicros <= spend.ceilingMicros
  ) {
    return undefined;
  }
  return { ...spend, ceilingMicros: spend.internalCeilingMicros };
}

type LiveViewPolicy = NonNullable<
  NonNullable<ControlPlane["markets"][string]["browser"]>["liveView"]
>;

/**
 * The founders' live view (their rulings N6 and N7 of 2026-11-09, FD1 extended, decision SW1). At
 * `internal` the browser is handed over for every reason, the agent carries on in a site they
 * signed in to (N6's logged-in errands, which `loggedInErrands` opens for the account side), and
 * they may watch it work and take it over (`watchMode` and `person_asked`, N7). Keeping a sign-in
 * for a later job is left as the file says, and held off wherever the market's own block has the
 * agent not carry on signed in (India, Australia), so nothing this opens makes a kept sign-in
 * follow (CB2, IW2). A part a row or the environment turned off stays off. Undefined when nothing
 * changes.
 */
function foundersLiveView(
  id: string,
  market: ControlPlane["markets"][string],
  turnedOff: ReadonlySet<string>
): LiveViewPolicy | undefined {
  if (market.status !== "internal") return undefined;
  const own = market.browser?.liveView;
  const at = (field: string) => `markets.${id}.browser.liveView.${field}`;
  const on = (field: string, was: boolean | undefined) =>
    turnedOff.has(at(field)) ? (was ?? false) : true;
  const purpose = (reason: (typeof handoffReasons)[number]) =>
    on(`purposes.${reason}`, own?.purposes[reason]);
  const continuesOwn = own?.agentContinuesSignedIn === true;
  const next: LiveViewPolicy = {
    purposes: {
      captcha: purpose("captcha"),
      two_factor: purpose("two_factor"),
      three_ds: purpose("three_ds"),
      login: purpose("login"),
      details: purpose("details"),
      person_asked: purpose("person_asked"),
    },
    agentContinuesSignedIn: on(
      "agentContinuesSignedIn",
      own?.agentContinuesSignedIn
    ),
    keepSignedIn: continuesOwn && own.keepSignedIn,
    linkMinutes: own?.linkMinutes ?? 10,
    sessionMinutes: own?.sessionMinutes ?? 15,
    watchMode: on("watchMode", own?.watchMode),
  };
  return sameJson(next, own) ? undefined : next;
}

/**
 * The founders' best measured model (EQ12, EQ61): a market standing at `internal` runs on its
 * `internalStack` where the file names one, and only then, so beta and live never inherit it.
 * Undefined when nothing changes.
 */
function foundersStack(
  plane: ControlPlane,
  market: ControlPlane["markets"][string]
) {
  const internal = market.internalStack;
  return market.status === "internal" &&
    internal !== undefined &&
    internal !== market.stack &&
    Object.hasOwn(plane.stacks, internal)
    ? internal
    : undefined;
}

function foundersGetEverything(
  plane: ControlPlane,
  turnedOff: ReadonlySet<string>,
  spendSet: ReadonlySet<string> = new Set()
): ControlPlane {
  const markets: Record<string, ControlPlane["markets"][string]> = {};
  let changed = 0;
  for (const [id, entry] of Object.entries(plane.markets)) {
    const spend = spendSet.has(id) ? undefined : foundersSpend(entry);
    if (spend) changed += 1;
    const liveView = foundersLiveView(id, entry, turnedOff);
    if (liveView) changed += 1;
    const stack = foundersStack(plane, entry);
    if (stack) changed += 1;
    const stacked = stack ? { ...entry, stack } : entry;
    const priced = spend ? { ...stacked, spend } : stacked;
    const market = liveView
      ? { ...priced, browser: { ...priced.browser, liveView } }
      : priced;
    const off =
      market.status === "internal"
        ? Object.entries(market.features).filter(
            ([name, on]) =>
              !on &&
              !notForTheOverlay.has(name) &&
              !turnedOff.has(`markets.${id}.features.${name}`) &&
              // A switch turned off for the country covers its sub-national keys (finding 105).
              (market.subdivision === undefined ||
                !turnedOff.has(
                  `markets.${market.subdivision.of}.features.${name}`
                ))
          )
        : [];
    changed += off.length;
    markets[id] =
      off.length === 0
        ? market
        : {
            ...market,
            features: {
              ...market.features,
              ...Object.fromEntries(off.map(([name]) => [name, true])),
            },
          };
  }
  return changed === 0 ? plane : { ...plane, markets };
}
