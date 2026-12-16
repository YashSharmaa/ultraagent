/**
 * `pnpm ctl alerts` (decision OV13): what is firing, what changed, and the twenty-one rules, from
 * the same function `/ops/api/v1/alerts` answers with (OV31), so `--json` prints exactly that
 * answer's `data` (R18). The read is on the ledger first (OV15). Nothing here sends anything: the
 * alert job pages, and a rule changes only by a reviewed deploy.
 *
 * It writes two things, each on the ledger first like `set` and refused if the ledger cannot take
 * it: a founder's verdict on an event (TP-VERDICT-COLUMN, decision AA2), `alerts verdict <event id>
 * <real|false|unsure>`, from which each rule's precision is read; and an acknowledgement of a page
 * that is firing (decision SQ7), `alerts ack <rule> <scope> --reason <code> --for <time>`, which
 * stops that firing being said again until then while the rule stays on, and `alerts unack` to
 * take one back. `alerts replay AL1` walks the ledger's spend through AL1 as built and on its
 * smoothed pace, reading sums only (TP-AL1-EWMA). `/ops` stays read-only.
 */
import { overridesWithLocalHelpers } from "@config/stacks";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { CodeTally } from "@app/ops/api/v1/answers/codes";
import { alertsAnswer } from "@app/ops/api/v1/answers/views";
import type { ViewContext } from "@app/ops/api/v1/answers/views";
import { costs } from "@config/costs";
import { alertRules } from "@config/settings";
import { isAuditCode } from "@core/audit/events";
import { alertRuleIds } from "@core/control-plane/alerts";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import {
  alertPrecision,
  isAlertScope,
  replayBudget,
  verdictFloor,
} from "@core/telemetry/alerts";
import { alertVerdicts } from "@db/schema/alerts";
import {
  activeAlertAcks,
  alertAcks,
  alertEvent,
  alertState,
  alertVerdictCounts,
  giveAlertAck,
  liftAlertAcks,
  setAlertVerdict,
  spendByMarketMinutes,
} from "@db/services/alerts";
import { listSignoffs } from "@db/services/compliance";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";
import {
  readOnTheLedger,
  requireDatabase,
  sinceFrom,
  writeOnTheLedger,
} from "./ledger";
import type { LedgerContext } from "./ledger";

export const alertsUsage = `  alerts [--since 7d] [--json]      What is firing, what changed, and the alert rules AL1 to AL21
  alerts verdict <event id> <real|false|unsure> [--reason <code>]
                                    Your verdict on one alert event, on the ledger: each rule's precision
  alerts ack <rule> <scope> --reason <code> --for <30m|6h|2d>
                                    A firing page seen: not said again until then, on the ledger. The rule stays on
  alerts unack <rule> <scope> --reason <code>
                                    Take an acknowledgement back, on the ledger
  alerts replay AL1 [--since 30d] [--market in]
                                    AL1's pages a day over the ledger's spend: as built, and on the 6-hour pace`;

function percent(share: number) {
  return `${(share * 100).toFixed(1)}%`;
}

/** An event's id, as `pnpm ctl alerts` prints it. */
const eventIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * What a view of the API is handed, here: the running plane as the server reads it, the file
 * then the env then the database, with the signoffs that decide where each market stands.
 */
export async function opsViewContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>): Promise<ViewContext> {
  const database = requireDatabase(context);
  const now = context.now();
  const [entries, signoffs] = await refusedIfUnreachable(
    Promise.all([
      listControlPlaneOverrides(database),
      listSignoffs(
        database,
        readAuditKeyring(context.readEnv, context.production).keyring
      ),
    ])
  );
  const { plane } = buildEffectiveControlPlane({
    file: context.file,
    // As the server's own pages read it, so ctl and the API see one plane (R18).
    declarations: [],
    layers: [
      parseEnvOverrides(
        overridesWithLocalHelpers(
          context.readEnv("CONTROL_PLANE_OVERRIDES"),
          context.readEnv("LOCAL_HELPER_MODELS")
        )
      ),
      { source: "db", entries },
    ],
  });
  return {
    now,
    plane,
    world: { plane, now, signoffs },
    tally: new CodeTally(),
  };
}

/**
 * One founder's verdict on one event: was it a fault, was it not, or can't they tell. A cleared
 * event is no page, so it takes none. The ledger row goes first, and a verdict given again
 * replaces the one before, which the ledger also keeps.
 */
async function giveVerdict<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: {
    readonly id?: string | undefined;
    readonly verdict?: string | undefined;
    readonly reason?: string | undefined;
  }
) {
  const database = requireDatabase(context);
  const { id } = options;
  if (id === undefined || !eventIdPattern.test(id)) {
    throw new UsageError(
      "alerts verdict takes an event's id, as `pnpm ctl alerts` prints it."
    );
  }
  const verdict = alertVerdicts.find((each) => each === options.verdict);
  if (verdict === undefined) {
    throw new UsageError("A verdict is real, false or unsure.");
  }
  if (options.reason !== undefined && !isAuditCode(options.reason)) {
    throw new UsageError(
      "--reason takes a code, such as vendor_outage, with no spaces."
    );
  }
  const event = await refusedIfUnreachable(alertEvent(database, id));
  if (!event) throw new RefusedError(`There is no alert event ${id}.`);
  if (event.kind === "cleared") {
    throw new RefusedError(
      "A cleared event is not a page: give the verdict to the event that fired."
    );
  }
  try {
    await writeOnTheLedger(context, {
      type: "operator.alert_verdict",
      rule: event.rule,
      decision: verdict,
      reasonCode: options.reason,
      target: { kind: "alert_event", id },
    });
  } catch {
    throw new RefusedError(
      "This verdict could not be put on the ledger first, so nothing was changed."
    );
  }
  await refusedIfUnreachable(setAlertVerdict(database, { id, verdict }));
  context.print(
    `${event.rule} ${event.kind} ${event.severity} in ${event.scope} at ${event.at.toISOString()}: ${verdict}${event.verdict !== null && event.verdict !== verdict ? `, was ${event.verdict}` : ""}.`
  );
}

/** The longest an acknowledgement may hold: past a week, a rule that fires needs a deploy instead. */
const ackMostMs = 7 * 24 * 60 * 60_000;

/** `30m`, `6h` or `2d`, as milliseconds. */
function forMs(raw: string | undefined) {
  const given = /^(\d+)([mhd])$/u.exec(raw ?? "");
  if (!given) {
    throw new UsageError(
      "--for takes how long it holds, such as 30m, 6h or 2d, at most 7d."
    );
  }
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[given[2] ?? "h"];
  const ms = Number(given[1]) * (unit ?? 3_600_000);
  if (ms <= 0 || ms > ackMostMs) {
    throw new UsageError(
      "An acknowledgement holds for more than nothing and at most 7d."
    );
  }
  return ms;
}

/** The rule and scope an acknowledgement names, checked as codes before anything is read. */
function ackTarget(options: {
  readonly rule?: string | undefined;
  readonly scope?: string | undefined;
  readonly reason?: string | undefined;
}) {
  const rule = alertRuleIds.find((each) => each === options.rule);
  if (
    rule === undefined ||
    options.scope === undefined ||
    !isAlertScope(options.scope)
  ) {
    throw new UsageError(
      "alerts ack and unack take a rule and its scope, as `pnpm ctl alerts` prints them: AL9 metric:audit.unrecorded."
    );
  }
  if (options.reason === undefined || !isAuditCode(options.reason)) {
    throw new UsageError(
      "--reason takes a code, such as session_reads, with no spaces. It is required."
    );
  }
  return { rule, scope: options.scope, reason: options.reason };
}

/**
 * A founder has seen a page that is firing (decision SQ7): that firing is not said again until
 * the time given, at most a week, while the rule stays on. A new firing after it clears, another
 * scope and an escalation are still said, and at the expiry a page still firing goes at once.
 * Only a page that is firing can be acknowledged. The ledger row goes first.
 */
async function acknowledge<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: {
    readonly rule?: string | undefined;
    readonly scope?: string | undefined;
    readonly reason?: string | undefined;
    readonly for?: string | undefined;
  }
) {
  const database = requireDatabase(context);
  const { rule, scope, reason } = ackTarget(options);
  const holdsMs = forMs(options.for);
  const state = await refusedIfUnreachable(alertState(database, rule, scope));
  if (state?.firing !== "page" || !state.since) {
    throw new RefusedError(
      `${rule} is not paging in ${scope}, so there is nothing to acknowledge.`
    );
  }
  const at = context.now();
  const until = at + holdsMs;
  try {
    await writeOnTheLedger(context, {
      type: "operator.alert_ack",
      rule,
      decision: "acknowledged",
      reasonCode: reason,
      target: { kind: "alert_state", id: `${rule}|${scope}` },
    });
  } catch {
    throw new RefusedError(
      "This acknowledgement could not be put on the ledger first, so nothing was changed."
    );
  }
  await refusedIfUnreachable(
    giveAlertAck(database, {
      rule,
      scope,
      firingSince: state.since,
      reason,
      at: new Date(at),
      until: new Date(until),
    })
  );
  context.print(
    `${rule} in ${scope} acknowledged until ${new Date(until).toISOString()} (${reason}): it is not said again until then. The rule stays on, and a new firing after it clears is said.`
  );
}

/** An acknowledgement taken back before its time, on the ledger first. */
async function unacknowledge<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: {
    readonly rule?: string | undefined;
    readonly scope?: string | undefined;
    readonly reason?: string | undefined;
  }
) {
  const database = requireDatabase(context);
  const { rule, scope, reason } = ackTarget(options);
  const now = context.now();
  const holding = (
    await refusedIfUnreachable(activeAlertAcks(database, now))
  ).filter((ack) => ack.rule === rule && ack.scope === scope);
  if (holding.length === 0) {
    throw new RefusedError(`Nothing acknowledges ${rule} in ${scope} now.`);
  }
  try {
    await writeOnTheLedger(context, {
      type: "operator.alert_ack",
      rule,
      decision: "lifted",
      reasonCode: reason,
      target: { kind: "alert_state", id: `${rule}|${scope}` },
    });
  } catch {
    throw new RefusedError(
      "Taking it back could not be put on the ledger first, so nothing was changed."
    );
  }
  await refusedIfUnreachable(
    liftAlertAcks(database, { rule, scope, at: new Date(now) })
  );
  context.print(
    `${rule} in ${scope} is no longer acknowledged: if it still fires, its page goes at the next minute.`
  );
}

const minuteMs = 60_000;

/**
 * AL1 over the ledger's own spend (TP-AL1-EWMA's replay; decision SQ1): minute by minute through
 * the real evaluator, as built (the last hour) and on the smoothed pace, for each serving market
 * with a budget, or the one named. Sums only, read on the ledger first. The pages a day are what
 * the founders' chat and mail would have had.
 */
async function replayAlerts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: {
    readonly rule?: string | undefined;
    readonly since?: string | undefined;
    readonly market?: string | undefined;
  }
) {
  if (options.rule !== "AL1") {
    throw new UsageError("alerts replay takes AL1, the one rule it walks.");
  }
  const rule = alertRules.find(
    (each): each is Extract<typeof each, { kind: "budget" }> =>
      each.kind === "budget"
  );
  if (!rule) throw new RefusedError("There is no AL1 in the rules.");
  const database = requireDatabase(context);
  const now = Math.floor(context.now() / minuteMs) * minuteMs;
  const judgeFrom = sinceFrom(options.since, "30d", now).getTime();
  // From the month's start, so the month to date is whole; and a day and a half before the
  // first judged minute, so the pace is warm.
  const first = new Date(judgeFrom - 36 * 60 * minuteMs);
  const from = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  await readOnTheLedger(context, "alerts");
  const spend = await refusedIfUnreachable(
    spendByMarketMinutes(database, {
      since: new Date(from),
      until: new Date(now),
    })
  );
  const minutes = Math.round((now - from) / minuteMs);
  const days = (now - judgeFrom) / (24 * 60 * minuteMs);
  const markets = Object.entries(costs.markets).filter(
    ([market]) => options.market === undefined || market === options.market
  );
  if (markets.length === 0) {
    throw new UsageError(`No market "${options.market ?? ""}" has a budget.`);
  }
  context.print(
    `AL1 over ${days.toFixed(1)} days of the ledger's spend, minute by minute (pages a day):`
  );
  for (const [market, { budgetMicros }] of markets) {
    const perMinute = Array.from({ length: minutes }, () => 0);
    for (const [index, micros] of spend.get(market) ?? []) {
      if (index >= 0 && index < minutes) perMinute[index] = micros;
    }
    const walk = (smoothed: boolean) =>
      replayBudget({
        rule,
        budgetMicros,
        from,
        perMinute,
        judgeFrom,
        smoothed,
      });
    const built = walk(false);
    const paced = walk(true);
    const fewer =
      built.pages === 0
        ? "no pages as built"
        : `${(((built.pages - paced.pages) / built.pages) * 100).toFixed(0)}% fewer`;
    context.print(
      `${market.padEnd(6)} as built ${(built.pages / days).toFixed(3)} (${String(built.pages)} pages), on the pace ${(paced.pages / days).toFixed(3)} (${String(paced.pages)}): ${fewer}`
    );
  }
}

/** Each rule's verdicts, and its precision once it has enough of them. */
async function printPrecision<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>) {
  const counts = await refusedIfUnreachable(
    alertVerdictCounts(requireDatabase(context))
  );
  if (counts.length === 0) return;
  context.print("\nYour verdicts, and each rule's precision:");
  for (const rule of counts) {
    const read = alertPrecision(rule);
    context.print(
      `${rule.rule.padEnd(4)} real ${String(rule.real)}, false ${String(rule.falseAlarm)}, unsure ${String(rule.unsure)}  ${read ? `precision ${percent(read.share)} (${percent(read.low)} to ${percent(read.high)}, Wilson 95%)` : `precision after ${String(verdictFloor)} real or false`}`
    );
  }
}

export async function runAlerts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: {
    readonly json: boolean;
    readonly since?: string | undefined;
    readonly action?: string | undefined;
    readonly id?: string | undefined;
    readonly verdict?: string | undefined;
    readonly reason?: string | undefined;
    readonly for?: string | undefined;
    readonly market?: string | undefined;
  }
) {
  if (options.action === "verdict") {
    await giveVerdict(context, options);
    return;
  }
  // `alerts ack <rule> <scope>`: the second and third words are the rule and its scope.
  if (options.action === "ack") {
    await acknowledge(context, {
      rule: options.id,
      scope: options.verdict,
      reason: options.reason,
      for: options.for,
    });
    return;
  }
  if (options.action === "unack") {
    await unacknowledge(context, {
      rule: options.id,
      scope: options.verdict,
      reason: options.reason,
    });
    return;
  }
  if (options.action === "replay") {
    await replayAlerts(context, {
      rule: options.id,
      since: options.since,
      market: options.market,
    });
    return;
  }
  if (options.action !== undefined) {
    throw new UsageError(
      `alerts has no "${options.action}". It takes verdict, ack, unack, replay, or nothing.`
    );
  }
  const database = requireDatabase(context);
  const since = sinceFrom(options.since, "7d", context.now());
  await readOnTheLedger(context, "alerts");
  const viewContext = await opsViewContext(context);
  const { data } = await refusedIfUnreachable(
    alertsAnswer(database, viewContext, { since })
  );
  if (options.json) {
    context.print(JSON.stringify(data, null, 2));
    return;
  }
  if (data.firing.length === 0) context.print("Nothing is firing.");
  const acks = await refusedIfUnreachable(alertAcks(database, since));
  const now = context.now();
  for (const alert of data.firing) {
    const holding = acks.find(
      (ack) =>
        ack.rule === alert.rule &&
        ack.scope === alert.scope &&
        ack.liftedAt === null &&
        ack.until.getTime() > now
    );
    context.print(
      `${alert.severity.padEnd(6)} ${alert.rule.padEnd(4)} ${alert.name.padEnd(24)} ${alert.scope}  since ${alert.since ?? "-"}${alert.value === null ? "" : `  value ${String(alert.value)}`}${holding ? `  (acknowledged until ${holding.until.toISOString()}, ${holding.reason})` : ""}`
    );
  }
  if (data.history.length > 0) {
    context.print(`\nWhat changed since ${since.toISOString()}:`);
  }
  for (const event of data.history.slice(0, 40)) {
    context.print(
      `${event.at}  ${event.rule.padEnd(4)} ${event.kind.padEnd(9)} ${event.severity.padEnd(6)} ${event.scope}${event.inhibited ? "  (held back: another rule covers it)" : ""}  ${event.row}`
    );
  }
  await printPrecision(context);
}
