/**
 * Every answer's shape, as zod, served at `/ops/api/v1/schema.json` through zod 4's JSON Schema
 * output (observability plan 3.9). A front end, a script or R18 can check any answer against it.
 * List rows carry `row`, so nothing ever keys on a value. A number nobody may see is `null`.
 */
import { z } from "zod";
import { populations } from "@core/telemetry/population";
import { alertVerdicts } from "@db/schema/alerts";

const nullableNumber = z.number().nullable();
const code = z.string().max(128);
const instant = z.iso.datetime();

const metaSchema = z.strictObject({
  source: z.enum([
    "raw",
    "rollup",
    "raw_and_rollup",
    "ledger",
    "config",
    "alerts",
  ]),
  estimated: z.boolean(),
  floor: z.boolean(),
  suppressedValues: z.number().int().nonnegative(),
  small: z.boolean(),
  population: z.array(z.enum(populations)),
});

const queryEchoSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
);

export function envelopeSchema<T extends z.ZodType>(data: T) {
  return z.strictObject({
    v: z.literal(1),
    cell: z.string(),
    generatedAt: instant,
    query: queryEchoSchema,
    data,
    meta: metaSchema,
  });
}

const people = z.union([z.number().int().nonnegative(), z.string()]).nullable();

/**
 * A rate with its exact 95% interval (SPEED-CERT's `rateOf` interval): `null` under a denominator
 * of 20, and where every one went one way the exact one-sided bound, so "20 of 20" reads "at least
 * 86.1%".
 */
const rate = z
  .strictObject({
    share: z.number(),
    low: z.number(),
    high: z.number(),
    bound: z.enum(["between", "at_least", "at_most"]),
    n: z.number().int().nonnegative(),
  })
  .nullable();

const metaData = z.strictObject({
  cell: z.strictObject({ id: z.string(), atRest: z.string() }),
  markets: z.array(
    z.strictObject({ row: z.string(), market: code, standing: code })
  ),
  metrics: z.array(z.string()),
  spans: z.array(z.string()),
  seriesDimensions: z.array(z.string()),
  spanDimensions: z.array(z.string()),
  populations: z.array(z.string()),
  windows: z.array(z.string()),
  steps: z.array(z.string()),
  topics: z.array(z.string()),
  thresholds: z.strictObject({
    inCell: z.number(),
    leavingCell: z.number(),
    published: z.number(),
    rateDenominator: z.number(),
    latencyP90Samples: z.number(),
    latencyP99Samples: z.number(),
    accountsP90: z.number(),
    accountsP99: z.number(),
    eventsPerRow: z.number(),
  }),
});

const firingRow = z.strictObject({
  row: z.string(),
  rule: code,
  name: code,
  scope: code,
  severity: z.enum(["page", "ticket"]),
  since: instant.nullable(),
  value: nullableNumber,
});

const overviewData = z.strictObject({
  window: z.string(),
  market: code.nullable(),
  tiles: z.strictObject({
    turns: nullableNumber,
    turnsFailed: nullableNumber,
    turnsFailedShare: rate,
    inbound: nullableNumber,
    failures: nullableNumber,
    peopleActiveNow: people,
    spentMicros: nullableNumber,
    unpricedCalls: nullableNumber,
    deliveredP50Ms: nullableNumber,
    deliveredP90Ms: nullableNumber,
    deliveredSamples: nullableNumber,
  }),
  mustStayZero: z.array(
    z.strictObject({ row: z.string(), name: code, count: z.number() })
  ),
  alertsFiring: z.array(firingRow),
  console: z.strictObject({
    openIncidents: z.number(),
    openRights: z.number(),
    recentDecisions: z.number(),
    lastVerifyAt: instant.nullable(),
    lastVerifyType: code.nullable(),
    lastCheckpointAt: instant.nullable(),
    lastCheckpointSeq: z.number().nullable(),
  }),
});

const seriesData = z.strictObject({
  name: code,
  step: z.string(),
  by: code.nullable(),
  points: z.array(
    z.strictObject({
      row: z.string(),
      bucket: instant,
      group: code.nullable(),
      count: nullableNumber,
      sum: nullableNumber,
      max: nullableNumber,
      p50: nullableNumber,
      p95: nullableNumber,
    })
  ),
});

const spanSeriesData = z.strictObject({
  name: code,
  step: z.string(),
  by: code.nullable(),
  points: z.array(
    z.strictObject({
      row: z.string(),
      bucket: instant,
      group: code.nullable(),
      count: nullableNumber,
      failed: nullableNumber,
      p50: nullableNumber,
      p95: nullableNumber,
    })
  ),
});

const breakdownRow = z.strictObject({
  row: z.string(),
  name: code,
  dims: z.record(z.string(), code.nullable()),
  count: nullableNumber,
  failed: nullableNumber,
  denied: nullableNumber,
  p50: nullableNumber,
  p95: nullableNumber,
  p99: nullableNumber,
});

const spanBreakdownData = z.strictObject({
  names: z.array(code),
  by: z.array(code),
  rows: z.array(breakdownRow),
});

const modelsData = z.strictObject({
  calls: z.array(
    z.strictObject({
      row: z.string(),
      adapter: code.nullable(),
      model: code.nullable(),
      route: code.nullable(),
      attempt: code.nullable(),
      work: code.nullable(),
      /** Held under its own floor: the accounts the fold counted behind it (TP-SMALL-CELLS). */
      small: z.boolean(),
      calls: nullableNumber,
      knownMicros: nullableNumber,
      unknownCalls: nullableNumber,
      inputTokens: nullableNumber,
      cachedTokens: nullableNumber,
      cacheWriteTokens: nullableNumber,
      outputTokens: nullableNumber,
      reasoningTokens: nullableNumber,
    })
  ),
  speed: z.array(
    z.strictObject({
      row: z.string(),
      adapter: code.nullable(),
      model: code.nullable(),
      count: nullableNumber,
      p50: nullableNumber,
      p95: nullableNumber,
      p99: nullableNumber,
      ttftP95: nullableNumber,
      coldShare: rate,
    })
  ),
  finishReasons: z.array(
    z.strictObject({
      row: z.string(),
      adapter: code.nullable(),
      model: code.nullable(),
      finishReason: code.nullable(),
      count: nullableNumber,
    })
  ),
  fallbacks: z.array(
    z.strictObject({
      row: z.string(),
      adapter: code.nullable(),
      route: code.nullable(),
      count: nullableNumber,
    })
  ),
});

const toolsData = z.strictObject({
  rows: z.array(
    z.strictObject({
      row: z.string(),
      tool: code.nullable(),
      effectClass: code.nullable(),
      /** Held under its own floor of 20 events (TP-SMALL-CELLS). */
      small: z.boolean(),
      calls: nullableNumber,
      failedShare: rate,
      deniedShare: rate,
      p50: nullableNumber,
      p95: nullableNumber,
    })
  ),
});

const vendorsData = z.strictObject({
  rows: z.array(
    z.strictObject({
      row: z.string(),
      adapter: code.nullable(),
      small: z.boolean(),
      calls: nullableNumber,
      knownMicros: nullableNumber,
      unknownCalls: nullableNumber,
      spans: nullableNumber,
      failed: nullableNumber,
      p50: nullableNumber,
      p95: nullableNumber,
      p99: nullableNumber,
      errors: z.array(
        z.strictObject({
          row: z.string(),
          tag: code.nullable(),
          count: nullableNumber,
        })
      ),
      refusals: z.array(
        z.strictObject({
          row: z.string(),
          status: code.nullable(),
          count: nullableNumber,
        })
      ),
    })
  ),
});

const costData = z.strictObject({
  by: code,
  rows: z.array(
    z.strictObject({
      row: z.string(),
      group: z.string().nullable(),
      small: z.boolean(),
      knownMicros: nullableNumber,
      unknownCalls: nullableNumber,
      calls: nullableNumber,
      inputTokens: nullableNumber,
      cachedTokens: nullableNumber,
      outputTokens: nullableNumber,
    })
  ),
});

const trafficData = z.strictObject({
  buckets: z.array(
    z.strictObject({
      row: z.string(),
      bucket: instant,
      market: code.nullable(),
      activeEvents: nullableNumber,
      modelCalls: nullableNumber,
      tasksStarted: nullableNumber,
      browsersOpened: nullableNumber,
      busiestMinuteTurns: nullableNumber,
      maxTurnsInFlight: nullableNumber,
      maxBrowsersOpen: nullableNumber,
    })
  ),
  days: z.array(
    z.strictObject({
      row: z.string(),
      day: instant,
      market: code.nullable(),
      busiestBucket: instant,
      activeEvents: nullableNumber,
      busiestMinuteTurns: nullableNumber,
      maxTurnsInFlight: nullableNumber,
      maxBrowsersOpen: nullableNumber,
    })
  ),
  turnStarts: z.array(
    z.strictObject({
      row: z.string(),
      bucket: instant,
      market: code.nullable(),
      turns: nullableNumber,
    })
  ),
  now: z.array(
    z.strictObject({
      row: z.string(),
      name: code,
      market: code.nullable(),
      kind: code.nullable(),
      value: nullableNumber,
    })
  ),
});

const resourcesData = z.strictObject({
  services: z.array(
    z.strictObject({ row: z.string(), service: code, measured: z.boolean() })
  ),
  latest: z.array(
    z.strictObject({
      row: z.string(),
      name: code,
      service: code.nullable(),
      instance: code.nullable(),
      kind: code.nullable(),
      value: z.number(),
      at: instant,
    })
  ),
  cell: z.array(
    z.strictObject({
      row: z.string(),
      name: code,
      kind: code.nullable(),
      state: code.nullable(),
      value: z.number(),
      at: instant,
    })
  ),
  restarts: z.array(
    z.strictObject({
      row: z.string(),
      service: code.nullable(),
      instance: code.nullable(),
      kind: code.nullable(),
      count: z.number(),
    })
  ),
  oomKills: z.array(
    z.strictObject({
      row: z.string(),
      service: code.nullable(),
      instance: code.nullable(),
      count: z.number(),
    })
  ),
  memoryPeaks: z.array(
    z.strictObject({
      row: z.string(),
      service: code.nullable(),
      instance: code.nullable(),
      maxBytes: z.number(),
    })
  ),
  browserKills: z.array(
    z.strictObject({
      row: z.string(),
      kind: code.nullable(),
      count: z.number(),
    })
  ),
  browserSeconds: z.array(
    z.strictObject({
      row: z.string(),
      market: code.nullable(),
      seconds: nullableNumber,
    })
  ),
  compute: z.array(
    z.strictObject({
      row: z.string(),
      market: code.nullable(),
      work: code.nullable(),
      uses: nullableNumber,
      cpuSeconds: nullableNumber,
      memoryGbSeconds: nullableNumber,
      knownMicros: nullableNumber,
      unknownCalls: nullableNumber,
    })
  ),
});

const certificateVerdict = z.enum([
  "certified",
  "missed",
  "undecided",
  "not_enough",
  "no_data",
]);

/**
 * A speed certificate (SPEED-CERT): exact counts at or under the line by hour, the clustering they
 * show, and what the exact binomial test says of the bar at `share`.
 */
const certificate = z.strictObject({
  verdict: certificateVerdict,
  share: z.number(),
  good: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  blocks: z.number().int().nonnegative(),
  designEffect: z.number(),
  effectiveTotal: z.number().int().nonnegative(),
  minRuns: z.number().int().positive(),
});

const sloData = z.strictObject({
  targets: z.array(
    z.strictObject({
      row: z.string(),
      id: code,
      unit: code,
      targetP50: z.number(),
      samples: z.number(),
      p50: nullableNumber,
      p90: nullableNumber,
      p95: nullableNumber,
      p99: nullableNumber,
      estimated: z.boolean(),
      /** The median's certificate verdict. "Undecided" and "not_enough" are never met. */
      verdict: certificateVerdict,
      median: certificate.nullable(),
      tail: certificate.extend({ gates: z.boolean() }).nullable(),
      /** The share at or under the line, with its exact interval. */
      goodShare: rate,
    })
  ),
});

/** BG1-I's counters by name, and by each label a name carries. */
const countersData = z.strictObject({
  names: z.array(
    z.strictObject({
      row: z.string(),
      name: code,
      small: z.boolean(),
      points: nullableNumber,
      sum: nullableNumber,
      labels: z.array(
        z.strictObject({
          row: z.string(),
          label: code,
          code: code.nullable(),
          small: z.boolean(),
          points: nullableNumber,
          sum: nullableNumber,
        })
      ),
    })
  ),
});

const alertsData = z.strictObject({
  firing: z.array(firingRow),
  /** How many events the window holds, counted: `history` lists the newest 200 of them. */
  historyCount: z.number().int().nonnegative(),
  history: z.array(
    z.strictObject({
      row: z.string(),
      rule: code,
      scope: code,
      kind: code,
      severity: z.enum(["page", "ticket"]),
      at: instant,
      value: nullableNumber,
      inhibited: z.boolean(),
      /** A founder's verdict on the event, set by `pnpm ctl alerts verdict` (AA2), or none yet. */
      verdict: z.enum(alertVerdicts).nullable(),
    })
  ),
  rules: z.array(
    z.strictObject({
      row: z.string(),
      rule: code,
      name: code,
      kind: code,
    })
  ),
  /** Each rule's verdicts, and its precision once 10 are judged real or false (TP-VERDICT-COLUMN). */
  precision: z.array(
    z.strictObject({
      row: z.string(),
      rule: code,
      real: z.number().int().nonnegative(),
      falseAlarm: z.number().int().nonnegative(),
      unsure: z.number().int().nonnegative(),
      precision: z
        .strictObject({
          share: z.number(),
          low: z.number(),
          high: z.number(),
          judged: z.number().int().nonnegative(),
        })
        .nullable(),
    })
  ),
});

const tracesData = z.strictObject({
  traces: z.array(
    z.strictObject({
      row: z.string(),
      traceId: code,
      startedAt: instant,
      spans: z.number(),
    })
  ),
});

const traceData = z.strictObject({
  traceId: code,
  spans: z.array(
    z.strictObject({
      row: z.string(),
      spanId: code,
      parentSpanId: code.nullable(),
      name: code,
      startedAt: instant,
      durationMs: z.number(),
      outcome: code.nullable(),
      errorTag: code.nullable(),
      attributes: z.record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean()])
      ),
    })
  ),
  delivered: z.array(
    z.strictObject({
      row: z.string(),
      at: instant,
      channel: code.nullable(),
      kind: code.nullable(),
      outcome: code.nullable(),
    })
  ),
  sources: z.array(
    z.strictObject({
      row: z.string(),
      fetchedAt: instant,
      sourceKind: code.nullable(),
      tainted: z.boolean(),
    })
  ),
  decisions: z.array(
    z.strictObject({
      row: z.string(),
      at: instant,
      port: code.nullable(),
      adapter: code.nullable(),
      outcome: code.nullable(),
      rule: code.nullable(),
    })
  ),
});

/** A figure the read service already held to its floor: `null` with `small` when too few. */
const shown = z.strictObject({
  value: z.number().nullable(),
  small: z.boolean(),
});

const kpisData = z.strictObject({
  from: z.string(),
  to: z.string(),
  days: z.array(
    z.strictObject({
      row: z.string(),
      day: z.string(),
      peopleDau: shown,
      peopleWau: shown,
      peopleMau28: shown,
      accountsDau: shown,
      signups: shown,
      activationRate: shown,
      sessions: shown,
      engagedShare: shown,
      failedTurnShare: shown,
      valueEvents: shown,
      weeklyActiveDoers: shown,
      costPerActiveMicros: shown,
      floor: z.boolean(),
    })
  ),
});

const catalogueData = z.strictObject({
  // The catalogue's own schema is OB-D's (`core/telemetry/kpis.ts`); this holds what a reader keys on.
  kpis: z.array(
    z.looseObject({
      row: z.string(),
      id: z.string(),
      version: z.number(),
      name: z.string(),
      unit: z.string(),
      smallestN: z.number(),
    })
  ),
  waiting: z.array(
    z.strictObject({ row: z.string(), id: z.string(), waitsOn: z.string() })
  ),
});

const cohortsData = z.strictObject({
  cohorts: z.array(
    z.strictObject({
      row: z.string(),
      cohortKind: z.string(),
      cohort: z.string(),
      /** Which market and group the row is: null where its check held the value back. */
      market: z.string().nullable(),
      population: z.string().nullable(),
      size: shown,
      on: z.record(z.string(), shown),
      onOrAfter: z.record(z.string(), shown),
    })
  ),
});

const funnelsData = z.strictObject({
  signup: z.strictObject({
    views: z.number(),
    taps: z.number(),
    refused: z.number(),
    proofs: z.number(),
    expired: z.number(),
    tapsByDevice: z.record(z.string(), z.number()),
    proofsByOutcome: z.record(z.string(), z.number()),
    proofsByChannel: z.record(z.string(), z.number()),
    estimated: z.boolean(),
  }),
  invites: z.array(
    z.strictObject({
      row: z.string(),
      issuer: z.string(),
      issued: z.number(),
      opened: z.number(),
      accepted: z.number(),
      acceptedIn48h: shown,
      revoked: z.number(),
      expired: z.number(),
    })
  ),
});

const day = z.iso.date();

/** The tester list (plan 3.8): aliases of this sitting, and only people whose cards may open. */
const accountsData = z.strictObject({
  accounts: z.array(
    z.strictObject({
      row: z.string(),
      alias: z.string(),
      market: code.nullable(),
      population: code.nullable(),
      channels: z.number().int().nonnegative(),
      joined: day.nullable(),
      lastActiveDay: day.nullable(),
      sessions: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
    })
  ),
  /** People with counts whose cards stay shut for now, as a number and nothing else. */
  heldBack: z.number().int().nonnegative(),
});

/** Tool calls of one family, with how many failed or were refused. */
const familyCalls = z.strictObject({
  row: z.string(),
  family: code,
  calls: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  denied: z.number().int().nonnegative(),
  errorRate: nullableNumber,
});

/**
 * One person's card: counts, codes, days and durations, and no time finer than a
 * day. `held` says why it did not open: nobody by that alias, a market where cards do not open,
 * or a tester's, which waits for each founder's own credential (D2).
 */
const accountData = z.strictObject({
  alias: z.string().nullable(),
  held: z.enum(["not_found", "market_not_open", "own_credentials"]).nullable(),
  card: z
    .strictObject({
      market: code.nullable(),
      population: code.nullable(),
      channels: z.array(code.nullable()),
      joined: day.nullable(),
      tenureDays: nullableNumber,
      activatedDay: day.nullable(),
      firstValueMs: nullableNumber,
      firstValueKind: code.nullable(),
      lastActiveDay: day.nullable(),
      daysActive: z.strictObject({
        last7: z.number().int().nonnegative(),
        last28: z.number().int().nonnegative(),
        sinceJoining: z.number().int().nonnegative(),
      }),
      sessions: z.strictObject({
        life: z.number().int().nonnegative(),
        last28: z.number().int().nonnegative(),
        engagedLife: z.number().int().nonnegative(),
        medianMs: nullableNumber,
      }),
      activeMinutes: z.strictObject({
        life: z.number().int().nonnegative(),
        last28: z.number().int().nonnegative(),
      }),
      turns: z.strictObject({
        life: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
      }),
      messagesByKind: z.record(code, z.number()),
      toolCalls: z.strictObject({
        last28: z.array(familyCalls),
        life: z.array(familyCalls),
      }),
      jobs: z.record(
        code,
        z.strictObject({ started: z.number(), done: z.number() })
      ),
      valueEvents: z.number().int().nonnegative(),
      approvals: z.strictObject({
        asked: z.number().int().nonnegative(),
        granted: z.number().int().nonnegative(),
        denied: z.number().int().nonnegative(),
      }),
      proactive: z.strictObject({
        received: z.number().int().nonnegative(),
        answered: z.number().int().nonnegative(),
      }),
      speed: z.strictObject({
        replies: z.number().int().nonnegative(),
        p50Ms: nullableNumber,
        p90Ms: nullableNumber,
      }),
      spend: z.strictObject({
        lifeMicros: z.number(),
        last28Micros: z.number(),
        unpricedCalls: z.number().int().nonnegative(),
      }),
      stoppedDay: day.nullable(),
    })
    .nullable(),
});

/** Every endpoint's answer, by the name `/schema.json` lists it under. */
export const answerSchemas = {
  meta: metaData,
  overview: overviewData,
  series: seriesData,
  "spans/series": spanSeriesData,
  "spans/breakdown": spanBreakdownData,
  models: modelsData,
  tools: toolsData,
  vendors: vendorsData,
  cost: costData,
  traffic: trafficData,
  resources: resourcesData,
  slo: sloData,
  counters: countersData,
  alerts: alertsData,
  traces: tracesData,
  "traces/{id}": traceData,
  kpis: kpisData,
  "kpis/catalogue": catalogueData,
  cohorts: cohortsData,
  funnels: funnelsData,
  accounts: accountsData,
  "accounts/{alias}": accountData,
  "accounts/by-invite": accountData,
} as const;
type AnswerName = keyof typeof answerSchemas;

export type AnswerData<N extends AnswerName> = z.output<
  (typeof answerSchemas)[N]
>;

/** The whole document `/schema.json` serves. */
export function schemaDocument() {
  return {
    title: "Operator API v1",
    endpoints: Object.fromEntries(
      Object.entries(answerSchemas).map(([name, schema]) => [
        name,
        z.toJSONSchema(envelopeSchema(schema), { unrepresentable: "any" }),
      ])
    ),
  };
}
