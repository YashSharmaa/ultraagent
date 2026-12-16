/**
 * The live feed's one poller per web process (decision OV11). Every 5 seconds, while anyone is
 * watching, it reads the last few minutes once, as `ops_reader`, and hands each stream what its
 * topics ask for, so ten viewers cost the database what one does. Polling, not LISTEN/NOTIFY,
 * because a transaction pooler breaks LISTEN.
 *
 * Every frame is an aggregate. A market's own figures go out only while that market is exempt
 * (the founders alone) or has at least 5 testers and public active in the frame's own window,
 * counted live (TP-SMALL-CELLS); otherwise only the cell's totals do, and those leave out every
 * market with fewer than 5 of them, so no market comes back by subtraction.
 * A split by adapter carries only what no tester or member of the public is behind: in five
 * minutes nothing can count the accounts behind it. Each stream's sitting is checked again on
 * every tick, so a sitting that has run out, or a changed token, ends the stream within one tick,
 * and the stream's ledger row is written each minute, so a stream whose row cannot be written ends
 * too (O3). A closed minute is kept for
 * 15 minutes, by its minute number, for `Last-Event-ID` to replay; nothing else is ever an id.
 */
import { readRunningPlane } from "@app/_lib/running-plane";
import type { Population } from "@core/telemetry/population";
import { viewPopulations } from "@core/telemetry/population";
import { errorTagOf } from "@core/telemetry/sanitize";
import { firingAlerts } from "@db/services/alerts";
import {
  accountsActiveNow,
  liveTotals,
  protectedAccountsLive,
} from "@db/services/observability/overview";
import { latestByLabel } from "@db/services/observability/series";
import { readOperatorSession } from "@shared/identity/operator-access";
import { recordApiRead } from "../../_lib/access";
import type { ApiSitting } from "../../_lib/access";
import { checkCode } from "../../answers/codes";
import { readAs } from "@app/ops/_lib/pool";
import { peopleAcross, shownPeople, smallCell } from "../../answers/suppress";
import type { StreamTopic } from "../../answers/views";
import { standingOf } from "../../answers/views";

const tickMs = 5_000;
const pingMs = 15_000;
const minuteMs = 60_000;
/** How many closed minutes `Last-Event-ID` can replay. */
export const replayMinutes = 15;
/** At most this many streams per sitting, and per process. */
const streamLimits = { perSitting: 3, perProcess: 50 } as const;

/** What one window says, for the cell or one market. Counts and money only. */
interface Figures {
  readonly turns: number;
  readonly turnsFailed: number;
  readonly inbound: number;
  readonly failures: number;
  readonly calls: number;
  readonly knownMicros: number;
  readonly unknownCalls: number;
}

interface Snapshot {
  readonly at: number;
  readonly cell: Figures;
  /** Only markets whose own figures may be shown. */
  readonly markets: ReadonlyMap<string, Figures>;
  readonly smallMarkets: ReadonlySet<string>;
  readonly peopleActiveNow: number | string;
  readonly adapters: readonly {
    readonly adapter: string;
    readonly calls: number;
    readonly knownMicros: number;
    readonly unknownCalls: number;
    readonly errors: number;
    readonly refusals: number;
  }[];
  readonly load: readonly {
    readonly name: string;
    readonly kind: string | null;
    readonly value: number;
  }[];
  readonly resources: readonly {
    readonly name: string;
    readonly service: string | null;
    readonly instance: string | null;
    readonly value: number;
  }[];
  readonly alerts: readonly {
    readonly rule: string;
    readonly scope: string;
    readonly severity: string;
  }[];
}

export interface StreamSubscriber {
  readonly sitting: ApiSitting;
  /** The cookie it came with, checked again on every tick against the token as it is now. */
  readonly cookie: string;
  readonly topics: ReadonlySet<StreamTopic>;
  readonly market: string | undefined;
  send(frame: string): void;
  close(): void;
}

const empty: Figures = Object.freeze({
  turns: 0,
  turnsFailed: 0,
  inbound: 0,
  failures: 0,
  calls: 0,
  knownMicros: 0,
  unknownCalls: 0,
});

function add(left: Figures, right: Partial<Figures>): Figures {
  return {
    turns: left.turns + (right.turns ?? 0),
    turnsFailed: left.turnsFailed + (right.turnsFailed ?? 0),
    inbound: left.inbound + (right.inbound ?? 0),
    failures: left.failures + (right.failures ?? 0),
    calls: left.calls + (right.calls ?? 0),
    knownMicros: left.knownMicros + (right.knownMicros ?? 0),
    unknownCalls: left.unknownCalls + (right.unknownCalls ?? 0),
  };
}

/** What one stream is sent for its topics, all of it aggregates. */
interface TopicFrames {
  overview?: Figures & { readonly peopleActiveNow: number | string };
  cost?: {
    readonly knownMicros: number;
    readonly unknownCalls: number;
    readonly floor: boolean;
  };
  models?: Snapshot["adapters"];
  vendors?: Snapshot["adapters"];
  tools?: { readonly failures: number };
  traffic?: { readonly turns: number; readonly now: Snapshot["load"] };
  resources?: Snapshot["resources"];
  alerts?: Snapshot["alerts"];
}

/** The events the stream sends, each with its own payload. */
export type StreamEvent =
  | "hello"
  | "tick"
  | "minute"
  | "alert"
  | "reset"
  | "expired";

/** What a stream says when it opens. */
interface HelloFrame {
  readonly v: 1;
  readonly topics: readonly StreamTopic[];
  readonly market: string | null;
  readonly tickSeconds: number;
  readonly replayMinutes: number;
}

/** A frame that says only that something happened: `reset` and `expired`. */
interface QuietFrame {
  readonly v: 1;
}

/** What is firing now, sent the tick it changes. Rule ids, scopes and severities only. */
interface AlertFrame {
  readonly v: 1;
  readonly firing: Snapshot["alerts"];
}

type StreamPayload =
  | HelloFrame
  | QuietFrame
  | AlertFrame
  | ReturnType<typeof viewOf>;

/** One SSE frame. Only `minute` frames carry an id, and it is a minute number. */
export function frameOf(event: StreamEvent, data: StreamPayload, id?: number) {
  const lines = [`event: ${event}`];
  if (id !== undefined) lines.push(`id: ${String(id)}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join("\n")}\n\n`;
}

/** What one stream may see of a snapshot: its topics, and its market where that may show. */
function viewOf(snapshot: Snapshot, subscriber: StreamSubscriber) {
  const market = subscriber.market;
  const own = market === undefined ? undefined : snapshot.markets.get(market);
  const topics: TopicFrames = {};
  for (const topic of subscriber.topics) {
    switch (topic) {
      case "overview":
        topics.overview = {
          ...(own ?? snapshot.cell),
          peopleActiveNow: snapshot.peopleActiveNow,
        };
        break;
      case "cost":
        topics.cost = {
          knownMicros: (own ?? snapshot.cell).knownMicros,
          unknownCalls: (own ?? snapshot.cell).unknownCalls,
          floor: (own ?? snapshot.cell).unknownCalls > 0,
        };
        break;
      case "models":
      case "vendors":
        topics[topic] = snapshot.adapters;
        break;
      case "tools":
        topics.tools = { failures: snapshot.cell.failures };
        break;
      case "traffic":
        topics.traffic = {
          turns: (own ?? snapshot.cell).turns,
          now: snapshot.load,
        };
        break;
      case "resources":
        topics.resources = snapshot.resources;
        break;
      case "alerts":
        topics.alerts = snapshot.alerts;
        break;
    }
  }
  return {
    v: 1,
    at: new Date(snapshot.at).toISOString(),
    market: own === undefined ? null : (market ?? null),
    small: market !== undefined && own === undefined,
    topics,
  };
}

const services = new Set([
  "agent",
  "scheduler",
  "web",
  "browser",
  "postgres",
  "ingress",
]);

/** Read one window's figures, once, for every stream. */
async function snapshotOf(now: number, since: number): Promise<Snapshot> {
  const running = await readRunningPlane(now);
  const plane = running.plane;
  const world = { plane, now, signoffs: running.signoffs };
  const populations: readonly Population[] = viewPopulations(
    plane.markets,
    undefined
  );
  const serving = new Set(
    Object.keys(plane.markets).filter((market) => {
      const standing = standingOf(world, market);
      return standing === "beta" || standing === "live";
    })
  );
  return readAs("aggregate", async (database) => {
    const [totals, active, counted, recent, firing, load, resources] =
      await Promise.all([
        liveTotals(database, {
          since: new Date(since),
          until: new Date(now),
          populations,
        }),
        accountsActiveNow(database, { now, minutes: 15 }),
        // The frame's own window, live: a market is shown on who was active in it (TP-SMALL-CELLS).
        protectedAccountsLive(database, {
          since: new Date(since),
          until: new Date(now),
        }),
        protectedAccountsLive(database, {
          since: new Date(now - 15 * minuteMs),
          until: new Date(now),
        }),
        firingAlerts(database),
        latestByLabel(database, {
          names: [
            "load.turns_in_flight",
            "load.tasks_running",
            "load.browsers_open",
          ],
          since: new Date(now - 5 * minuteMs),
          labels: ["kind"],
        }),
        latestByLabel(database, {
          names: ["resource.memory_bytes", "resource.memory_limit_bytes"],
          since: new Date(now - 5 * minuteMs),
          labels: ["class", "instance"],
        }),
      ]);
    const perMarket = new Map<string, Figures>();
    const bump = (market: string, figures: Partial<Figures>) => {
      perMarket.set(market, add(perMarket.get(market) ?? empty, figures));
    };
    for (const row of totals.turns) {
      bump(row.market, { turns: row.turns, turnsFailed: row.failed });
    }
    const adapters = new Map<
      string,
      {
        calls: number;
        knownMicros: number;
        unknownCalls: number;
        errors: number;
        refusals: number;
      }
    >();
    const adapterOf = (adapter: string) => {
      const held = adapters.get(adapter) ?? {
        calls: 0,
        knownMicros: 0,
        unknownCalls: 0,
        errors: 0,
        refusals: 0,
      };
      adapters.set(adapter, held);
      return held;
    };
    for (const row of totals.spend) {
      bump(row.market, {
        calls: row.calls,
        knownMicros: row.knownMicros,
        unknownCalls: row.unknownCalls,
      });
      // A split by adapter of a market that serves testers is held back (TP-SMALL-CELLS).
      if (serving.has(row.market)) continue;
      const held = adapterOf(row.adapter);
      held.calls += row.calls;
      held.knownMicros += row.knownMicros;
      held.unknownCalls += row.unknownCalls;
    }
    for (const row of totals.points) {
      if (row.name === "turn.inbound") bump(row.market, { inbound: row.sum });
      if (row.name === "ops.failure") bump(row.market, { failures: row.sum });
      if (serving.has(row.market)) continue;
      if (row.name === "vendor.errors")
        adapterOf(row.adapter).errors += row.sum;
      if (row.name === "vendor.refusals") {
        adapterOf(row.adapter).refusals += row.sum;
      }
    }
    const countOf = (market: string) => counted.get(market) ?? 0;
    const heldBack = new Set(
      [...serving].filter((market) => countOf(market) < smallCell.inCell)
    );
    let cell = empty;
    for (const [market, figures] of perMarket) {
      if (!heldBack.has(market)) cell = add(cell, figures);
    }
    const shown = new Map<string, Figures>();
    const smallMarkets = new Set<string>();
    for (const [market, figures] of perMarket) {
      if (checkCode("market", market, plane) === undefined) continue;
      if (!serving.has(market) || countOf(market) >= smallCell.inCell) {
        shown.set(market, figures);
      } else {
        smallMarkets.add(market);
      }
    }
    const reachable = serving.size > 0;
    // Who is here now: testers and the public only, once anyone but the founders can be here.
    const activeNow = reachable
      ? peopleAcross([...serving].map((market) => recent.get(market) ?? 0))
      : [...active.values()].reduce((sum, count) => sum + count, 0);
    return {
      at: now,
      cell,
      markets: shown,
      smallMarkets,
      peopleActiveNow: shownPeople(activeNow, { exempt: !reachable }),
      adapters: [...adapters.entries()].flatMap(([adapter, figures]) => {
        const verdict = checkCode("adapter", adapter, plane);
        return verdict && "shown" in verdict
          ? [{ adapter: verdict.shown, ...figures }]
          : [];
      }),
      load: load.map((point) => ({
        name: point.name,
        kind:
          point.labels.kind !== undefined &&
          /^[a-z][a-z0-9_]{0,31}$/u.test(point.labels.kind) &&
          point.labels.kind !== "none"
            ? point.labels.kind
            : null,
        value: point.value,
      })),
      resources: resources.map((point) => ({
        name: point.name,
        service:
          point.labels.class !== undefined && services.has(point.labels.class)
            ? point.labels.class
            : null,
        instance:
          point.labels.instance !== undefined &&
          /^[a-z]+-\d{1,3}$/u.test(point.labels.instance)
            ? point.labels.instance
            : null,
        value: point.value,
      })),
      alerts: firing.flatMap((row) =>
        row.firing === null
          ? []
          : [{ rule: row.rule, scope: row.scope, severity: row.firing }]
      ),
    };
  });
}

/** The process's one poller. A built server loads this module more than once. */
class StreamPoller {
  /** Who is watching. A plain list: a stream leaves by being filtered out of it. */
  private subscribers: readonly StreamSubscriber[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastPing = 0;
  /** What was firing at the last tick, as `rule|scope|severity`, so a change is said at once. */
  private lastFiring = "";
  private lastMinute = Math.floor(Date.now() / minuteMs);
  private readonly minutes: {
    readonly minute: number;
    readonly snapshot: Snapshot;
  }[] = [];
  /** How many snapshots it has read, for R12: one per tick, however many watch. */
  reads = 0;
  private running = false;

  count(sitting?: string) {
    if (sitting === undefined) return this.subscribers.length;
    return this.subscribers.filter(
      (subscriber) => subscriber.sitting.id === sitting
    ).length;
  }

  private leave(subscriber: StreamSubscriber) {
    this.subscribers = this.subscribers.filter((each) => each !== subscriber);
  }

  admits(sitting: string) {
    return (
      this.count() < streamLimits.perProcess &&
      this.count(sitting) < streamLimits.perSitting
    );
  }

  /** Closed minutes after this one, for `Last-Event-ID`. Undefined when it is too far back. */
  replay(after: number, subscriber: StreamSubscriber) {
    const oldest = this.minutes[0]?.minute;
    if (oldest === undefined || after < oldest - 1) return undefined;
    return this.minutes
      .filter((entry) => entry.minute > after)
      .map((entry) =>
        frameOf("minute", viewOf(entry.snapshot, subscriber), entry.minute)
      );
  }

  add(subscriber: StreamSubscriber) {
    this.subscribers = [...this.subscribers, subscriber];
    this.timer ??= setInterval(() => {
      void this.tick();
    }, tickMs);
    return () => {
      this.leave(subscriber);
      if (this.subscribers.length === 0 && this.timer !== undefined) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
  }

  /** One tick: check every sitting, write each minute's rows, read once, send to each. */
  async tick(now = Date.now()) {
    if (this.running) return;
    this.running = true;
    try {
      const minute = Math.floor(now / minuteMs);
      for (const subscriber of this.subscribers) {
        if (!readOperatorSession(subscriber.cookie, now)) {
          subscriber.send(frameOf("expired", { v: 1 }));
          subscriber.close();
          this.leave(subscriber);
          continue;
        }
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Deduplicated per sitting and minute.
          await recordApiRead({
            sitting: subscriber.sitting,
            view: "stream",
            now,
          });
        } catch (cause) {
          console.error(`[ops stream] row not written: ${errorTagOf(cause)}`);
          subscriber.close();
          this.leave(subscriber);
        }
      }
      if (this.subscribers.length === 0) return;
      this.reads += 1;
      const snapshot = await snapshotOf(now, now - 5 * minuteMs);
      if (minute > this.lastMinute) {
        this.reads += 1;
        const closed = await snapshotOf(
          minute * minuteMs,
          (minute - 1) * minuteMs
        );
        this.minutes.push({ minute: minute - 1, snapshot: closed });
        while (this.minutes.length > replayMinutes) this.minutes.shift();
        this.lastMinute = minute;
        for (const subscriber of this.subscribers) {
          subscriber.send(
            frameOf("minute", viewOf(closed, subscriber), minute - 1)
          );
        }
      }
      const firing = snapshot.alerts
        .map((alert) => `${alert.rule}|${alert.scope}|${alert.severity}`)
        .toSorted((left, right) => left.localeCompare(right))
        .join(",");
      if (firing !== this.lastFiring) {
        this.lastFiring = firing;
        for (const subscriber of this.subscribers) {
          if (subscriber.topics.has("alerts")) {
            subscriber.send(
              frameOf("alert", { v: 1, firing: snapshot.alerts })
            );
          }
        }
      }
      const ping = now - this.lastPing >= pingMs;
      if (ping) this.lastPing = now;
      for (const subscriber of this.subscribers) {
        subscriber.send(frameOf("tick", viewOf(snapshot, subscriber)));
        if (ping) subscriber.send(": ping\n\n");
      }
    } catch (cause) {
      console.error(`[ops stream] tick failed: ${errorTagOf(cause)}`);
    } finally {
      this.running = false;
    }
  }
}

declare global {
  /** One poller per process, shared by every copy of this module a build loads. */
  var opsStreamPoller: StreamPoller | undefined;
}

export function streamPoller() {
  globalThis.opsStreamPoller ??= new StreamPoller();
  return globalThis.opsStreamPoller;
}
