/**
 * What a stress run cost and used, from our own records (decision ST3): tokens and cost per person
 * and per message from the cost ledger, latency under load from each turn's stage times and the
 * metric points, database growth per person from Postgres's own sizes, and CPU, memory and browser
 * memory from the samples `pnpm stress:run` took (or `docker stats` lines on a host with Docker).
 *
 * It reads no content. No query here names a column that holds words (`conversation_messages.body`
 * is only ever counted), a person is "person 1" by the order of what they cost, and what it prints
 * is numbers, closed stage names and table names.
 *
 * A claim about speed is a certificate (SPEED-CERT, `certifyTarget`, by hour blocks of exact counts,
 * as `pnpm ctl slo` reads them), and every rate carries its exact interval (EVAL-PRINTERS,
 * `evals/stats/rate.ts`): the battery reports through those two and never as a bare rate
 * (BG4-L; decision LS12). The spreads that remain are of resources and money,
 * which no target reads.
 */
import { z } from "zod";
import {
  certificateShown,
  certifyTarget,
  pointMatchesTarget,
  sloTargets,
  targetVerdict,
} from "../../core/telemetry/slo.ts";
import type { SloBlock } from "../../core/telemetry/slo.ts";
import { rate, shown } from "../../evals/stats/rate.ts";

// What it reads ---------------------------------------------------------------------------------

/** One look at the processes a run started, by what they are. */
const resourceSampleSchema = z.object({
  kind: z.literal("process"),
  at: z.number(),
  group: z.enum(["server", "browser-service", "chromium", "postgres"]),
  processes: z.number(),
  memoryBytes: z.number(),
  cpuPercent: z.number(),
});

/** The browser service's supervisor, as its health route reports it. */
const supervisorSampleSchema = z.object({
  kind: z.literal("supervisor"),
  at: z.number(),
  browsers: z.number(),
  processes: z.number(),
  memoryBytes: z.number(),
  largestBrowserBytes: z.number(),
  cpuPercent: z.number(),
  killed: z.object({
    memory: z.number(),
    cpu: z.number(),
    orphan: z.number(),
  }),
});

/** The database's size, and each table's, at one moment. Table names are the schema's. */
const databaseSampleSchema = z.object({
  kind: z.literal("database"),
  at: z.number(),
  bytes: z.number(),
  tables: z.record(z.string(), z.number()),
  people: z.number(),
});

/** What the simulated phone saw: from sending to the first reply bubble, or none. */
const exchangeSampleSchema = z.object({
  kind: z.literal("exchange"),
  at: z.number(),
  person: z.number(),
  replyMs: z.number().nullable(),
  typingMs: z.number().nullable(),
  status: z.number(),
  /** A line that closes, such as "ok thanks", which a reaction or silence answers rightly. */
  closing: z.boolean().default(false),
  /** The battery's kind of ask (`--mix battery`): chat, a job, or a page. */
  ask: z.enum(["chat", "job", "browser"]).optional(),
  /**
   * The product's one short honest line on a failed turn (`<turn>:failure`) came instead of a
   * reply: answered, but not replied to, and never counted as speed.
   */
  failureLine: z.boolean().optional(),
});

/** One browser step the run drove through the service, as an agent copy would. */
const browserStepSchema = z.object({
  kind: z.literal("browser"),
  at: z.number(),
  person: z.number(),
  step: z.enum(["create", "observe", "act", "navigate"]),
  ms: z.number(),
  ok: z.boolean(),
  /** Who held the browser: a person's own look, or work in the background (`--mix battery`). */
  holder: z.enum(["person", "background"]).optional(),
  /** The service refused it for none free (`browser.busy`). */
  busy: z.boolean().optional(),
});

const sampleSchema = z.discriminatedUnion("kind", [
  resourceSampleSchema,
  supervisorSampleSchema,
  databaseSampleSchema,
  exchangeSampleSchema,
  browserStepSchema,
]);
export type Sample = z.infer<typeof sampleSchema>;

export function parseSamples(jsonl: string): Sample[] {
  return jsonl
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      const parsed = sampleSchema.safeParse(JSON.parse(line));
      return parsed.success ? [parsed.data] : [];
    });
}

/**
 * `docker stats --no-stream --format '{{json .}}'`, one line per container, on a host with Docker.
 * Its sizes are words like "512.3MiB / 1GiB" and "12.5%".
 */
const dockerStatsSchema = z.looseObject({
  Name: z.string(),
  CPUPerc: z.string(),
  MemUsage: z.string(),
  MemPerc: z.string().optional(),
  PIDs: z.string().optional(),
});

const units = new Map([
  ["b", 1],
  ["kb", 1000],
  ["kib", 1024],
  ["mb", 1000 ** 2],
  ["mib", 1024 ** 2],
  ["gb", 1000 ** 3],
  ["gib", 1024 ** 3],
]);

export function bytesOf(text: string) {
  const match = /^\s*([\d.]+)\s*([a-z]*)\s*$/iu.exec(text);
  if (!match) return Number.NaN;
  const unit = units.get((match[2] ?? "").toLowerCase() || "b");
  return unit === undefined ? Number.NaN : Number(match[1]) * unit;
}

export function parseDockerStats(lines: string) {
  return lines
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .flatMap((line) => {
      const parsed = dockerStatsSchema.safeParse(JSON.parse(line));
      if (!parsed.success) return [];
      const [used = "", limit = ""] = parsed.data.MemUsage.split("/");
      return [
        {
          // compose names a replica `<project>-<service>-<n>`.
          service: parsed.data.Name.replace(/^[^-]+-/u, "").replace(
            /-\d+$/u,
            ""
          ),
          container: parsed.data.Name,
          cpuPercent: Number.parseFloat(parsed.data.CPUPerc),
          memoryBytes: bytesOf(used),
          limitBytes: bytesOf(limit),
          pids: Number(parsed.data.PIDs ?? Number.NaN),
        },
      ];
    });
}

// Sums ------------------------------------------------------------------------------------------

export interface Spread {
  readonly n: number;
  readonly p50: number | undefined;
  readonly p95: number | undefined;
  readonly max: number | undefined;
  readonly mean: number | undefined;
}

export function spreadOf(values: readonly number[]): Spread {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  if (sorted.length === 0) {
    return {
      n: 0,
      p50: undefined,
      p95: undefined,
      max: undefined,
      mean: undefined,
    };
  }
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  return {
    n: sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    max: sorted.at(-1),
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
  };
}

/** What the cost ledger holds for one person, by their keyed hash, which never leaves here. */
interface PersonCost {
  readonly subjectRef: string;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costMicros: number;
  readonly unpricedCalls: number;
  readonly calls: number;
  readonly turns: number;
}

interface TurnCost {
  readonly tokens: number;
  readonly costMicros: number;
}

interface TurnTimes {
  readonly stages: Readonly<Record<string, number>>;
}

interface MetricRow {
  readonly name: string;
  readonly kind: string | undefined;
  readonly value: number;
}

export interface TelemetryReading {
  readonly people: readonly PersonCost[];
  readonly turnCosts: readonly TurnCost[];
  /** Messages people sent in the window, counted, never read. */
  readonly messagesIn: number;
  readonly messagesOut: number;
  readonly turns: readonly TurnTimes[];
  readonly metrics: readonly MetricRow[];
  readonly database: z.infer<typeof databaseSampleSchema>;
}

const megabyte = 1024 * 1024;

/** From the webhook arriving, as the simulator's own end-to-end check counts it. */
const latencyStages = [
  "typing",
  "reaction",
  "dispatched",
  "model_first_text",
  "delivered",
] as const;

export function buildReport(input: {
  readonly since: number;
  readonly until: number;
  readonly telemetry: TelemetryReading;
  readonly samples: readonly Sample[];
  readonly docker?: ReturnType<typeof parseDockerStats> | undefined;
  /** Each speed target, certified from the run's own points (SPEED-CERT). */
  readonly speed?: SpeedCertificates | undefined;
  readonly soak?: SoakReading | undefined;
}) {
  const { telemetry, samples } = input;
  const people = telemetry.people
    .toSorted((a, b) => b.costMicros - a.costMicros)
    .map((person, index) => ({
      person: index + 1,
      tokens: {
        input: person.inputTokens,
        cached: person.cachedTokens,
        output: person.outputTokens,
        reasoning: person.reasoningTokens,
      },
      usd: person.costMicros / 1e6,
      unpricedCalls: person.unpricedCalls,
      calls: person.calls,
      turns: person.turns,
      usdPerTurn:
        person.turns > 0 ? person.costMicros / 1e6 / person.turns : undefined,
    }));
  const totalMicros = telemetry.people.reduce(
    (sum, one) => sum + one.costMicros,
    0
  );
  const totalTokens = telemetry.people.reduce(
    (sum, one) => sum + one.inputTokens + one.outputTokens,
    0
  );
  const perTurnCost = spreadOf(
    telemetry.turnCosts.map((turn) => turn.costMicros / 1e6)
  );
  const perTurnTokens = spreadOf(
    telemetry.turnCosts.map((turn) => turn.tokens)
  );

  const stageLatency = Object.fromEntries(
    latencyStages.map((stage) => [
      stage,
      spreadOf(
        telemetry.turns.flatMap(({ stages }) => {
          const from = stages.webhook;
          const to = stages[stage];
          return from === undefined || to === undefined ? [] : [to - from];
        })
      ),
    ])
  );
  const metricNames = [
    ...new Set(
      telemetry.metrics.map(
        (row) => `${row.name}${row.kind ? ` ${row.kind}` : ""}`
      )
    ),
  ];
  const metrics = Object.fromEntries(
    metricNames
      .toSorted()
      .map((key) => [
        key,
        spreadOf(
          telemetry.metrics
            .filter(
              (row) => `${row.name}${row.kind ? ` ${row.kind}` : ""}` === key
            )
            .map((row) => row.value)
        ),
      ])
  );

  const exchanges = samples.filter((sample) => sample.kind === "exchange");
  const replied = exchanges.flatMap((one) =>
    one.replyMs === null ? [] : [one.replyMs]
  );
  const asking = exchanges.filter((one) => !one.closing);
  const processSamples = samples.filter((sample) => sample.kind === "process");
  const groups = [...new Set(processSamples.map((sample) => sample.group))];
  const resources = Object.fromEntries(
    groups.map((group) => {
      const mine = processSamples.filter((sample) => sample.group === group);
      return [
        group,
        {
          cpuPercent: spreadOf(mine.map((sample) => sample.cpuPercent)),
          memoryMb: spreadOf(
            mine.map((sample) => sample.memoryBytes / megabyte)
          ),
          processes: spreadOf(mine.map((sample) => sample.processes)),
        },
      ];
    })
  );
  const supervisor = samples.filter((sample) => sample.kind === "supervisor");
  const lastSupervisor = supervisor.at(-1);
  const browserSteps = samples.filter((sample) => sample.kind === "browser");
  const steps = [...new Set(browserSteps.map((step) => step.step))];

  const databaseSamples = samples.filter(
    (sample) => sample.kind === "database"
  );
  const first = databaseSamples.at(0);
  const last = telemetry.database;
  const newPeople = Math.max(0, last.people - (first?.people ?? 0));
  const grownBytes = last.bytes - (first?.bytes ?? 0);
  const tableGrowth = Object.entries(last.tables)
    .map(([table, bytes]) => ({
      table,
      bytes: bytes - (first?.tables[table] ?? 0),
    }))
    .filter((row) => row.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes)
    .slice(0, 8);

  return {
    window: {
      since: new Date(input.since).toISOString(),
      until: new Date(input.until).toISOString(),
      minutes: Math.round((input.until - input.since) / 6000) / 10,
    },
    cost: {
      people: people.length,
      usd: totalMicros / 1e6,
      tokens: totalTokens,
      unpricedCalls: telemetry.people.reduce(
        (sum, one) => sum + one.unpricedCalls,
        0
      ),
      messagesIn: telemetry.messagesIn,
      messagesOut: telemetry.messagesOut,
      usdPerMessageIn:
        telemetry.messagesIn > 0
          ? totalMicros / 1e6 / telemetry.messagesIn
          : undefined,
      tokensPerMessageIn:
        telemetry.messagesIn > 0
          ? totalTokens / telemetry.messagesIn
          : undefined,
      perTurnUsd: perTurnCost,
      perTurnTokens,
      perPerson: people,
    },
    latency: {
      fromWebhookMs: stageLatency,
      phoneReplyMs: spreadOf(replied),
      // Only a message that asks something has to be answered in words. A failed turn's honest
      // line answers it, and is counted on its own.
      unanswered: asking.filter(
        (one) => one.replyMs === null && !one.failureLine
      ).length,
      failureLines: asking.filter((one) => one.failureLine).length,
      asked: asking.length,
      closingAnswered: exchanges.filter(
        (one) => one.closing && one.replyMs !== null
      ).length,
      sent: exchanges.length,
      metrics,
    },
    resources,
    browsers: {
      supervisor: lastSupervisor
        ? {
            looks: supervisor.length,
            browsersMax: Math.max(...supervisor.map((one) => one.browsers)),
            memoryMb: spreadOf(
              supervisor.map((one) => one.memoryBytes / megabyte)
            ),
            largestBrowserMb: spreadOf(
              supervisor.map((one) => one.largestBrowserBytes / megabyte)
            ),
            killed: lastSupervisor.killed,
          }
        : undefined,
      steps: Object.fromEntries(
        steps.map((step) => {
          const mine = browserSteps.filter((one) => one.step === step);
          return [
            step,
            {
              ms: spreadOf(mine.map((one) => one.ms)),
              failed: mine.filter((one) => !one.ok).length,
            },
          ];
        })
      ),
    },
    database: {
      mb: last.bytes / megabyte,
      people: last.people,
      // Without a size from the start there is no growth to give, only what is there now.
      baseline: first !== undefined,
      grownMb: grownBytes / megabyte,
      newPeople,
      perPersonKb: newPeople > 0 ? grownBytes / newPeople / 1024 : undefined,
      perMessageInKb:
        telemetry.messagesIn > 0
          ? grownBytes / telemetry.messagesIn / 1024
          : undefined,
      largestGrowth: tableGrowth.map((row) => ({
        table: row.table,
        kb: Math.round(row.bytes / 1024),
      })),
    },
    docker: input.docker,
    speed: input.speed,
    soak: input.soak,
  };
}

export type StressReport = ReturnType<typeof buildReport>;

// Printing --------------------------------------------------------------------------------------

const ms = (value: number | undefined) =>
  value === undefined ? "-" : `${String(Math.round(value))} ms`;
const usd = (value: number | undefined) =>
  value === undefined
    ? "-"
    : `$${value < 0.01 ? value.toFixed(5) : value.toFixed(3)}`;
const mb = (value: number | undefined) =>
  value === undefined ? "-" : `${value.toFixed(0)} MB`;
const pct = (value: number | undefined) =>
  value === undefined ? "-" : `${value.toFixed(0)}%`;

function spreadLine(
  spread: Spread,
  format: (value: number | undefined) => string
) {
  return spread.n === 0
    ? "no data"
    : `p50 ${format(spread.p50)}, p95 ${format(spread.p95)}, max ${format(spread.max)} (n=${String(spread.n)})`;
}

export function formatReport(report: StressReport) {
  const lines = [
    `Stress report, ${report.window.since} to ${report.window.until} (${String(report.window.minutes)} min). Numbers only, no content.`,
    "",
    "Cost",
    `  ${String(report.cost.people)} people, ${String(report.cost.messagesIn)} messages in, ${String(report.cost.messagesOut)} out, ${usd(report.cost.usd)} and ${String(report.cost.tokens)} tokens in all${report.cost.unpricedCalls > 0 ? `, ${String(report.cost.unpricedCalls)} calls nobody could price` : ""}`,
    `  per message in: ${usd(report.cost.usdPerMessageIn)}, ${report.cost.tokensPerMessageIn === undefined ? "-" : String(Math.round(report.cost.tokensPerMessageIn))} tokens`,
    `  per turn: ${spreadLine(report.cost.perTurnUsd, usd)}`,
    `  tokens per turn: ${spreadLine(report.cost.perTurnTokens, (value) => (value === undefined ? "-" : String(Math.round(value))))}`,
    ...report.cost.perPerson.map(
      (person) =>
        `  person ${String(person.person)}: ${usd(person.usd)}, ${String(person.turns)} turns, ${usd(person.usdPerTurn)} a turn, tokens in ${String(person.tokens.input)} (cached ${String(person.tokens.cached)}), out ${String(person.tokens.output)}, reasoning ${String(person.tokens.reasoning)}`
    ),
    "",
    ...(report.speed
      ? [
          "Speed, certified from the run's own exact counts by hour (SPEED-CERT, as pnpm ctl slo reads them)",
          ...speedLines(report.speed),
          "",
        ]
      : []),
    "Latency under load (the spread observed, which certifies nothing)",
    `  the phone saw a reply: ${spreadLine(report.latency.phoneReplyMs, ms)}; unanswered: ${shown(rate(report.latency.unanswered, report.latency.asked))} that asked; answered with the honest failure line instead: ${shown(rate(report.latency.failureLines, report.latency.asked))}; ${String(report.latency.closingAnswered)} of ${String(report.latency.sent - report.latency.asked)} closing lines got words rather than a reaction or silence`,
    ...Object.entries(report.latency.fromWebhookMs).map(
      ([stage, spread]) => `  webhook to ${stage}: ${spreadLine(spread, ms)}`
    ),
    ...Object.entries(report.latency.metrics).map(
      ([name, spread]) =>
        `  metric ${name}: ${spreadLine(spread, (value) => (value === undefined ? "-" : String(Math.round(value))))}`
    ),
    "",
    "CPU and memory",
    ...Object.entries(report.resources).map(
      ([group, use]) =>
        `  ${group}: CPU ${spreadLine(use.cpuPercent, pct)}; memory ${spreadLine(use.memoryMb, mb)}; ${spreadLine(use.processes, (value) => String(value ?? "-"))} processes`
    ),
    ...(report.docker ?? []).map(
      (container) =>
        `  container ${container.container}: CPU ${pct(container.cpuPercent)}, memory ${mb(container.memoryBytes / megabyte)} of ${mb(container.limitBytes / megabyte)}, ${String(container.pids)} tasks`
    ),
    "",
    "Browsers",
    report.browsers.supervisor
      ? `  supervisor: up to ${String(report.browsers.supervisor.browsersMax)} at once, together ${spreadLine(report.browsers.supervisor.memoryMb, mb)}, the largest ${spreadLine(report.browsers.supervisor.largestBrowserMb, mb)}; killed ${String(report.browsers.supervisor.killed.memory)} for memory, ${String(report.browsers.supervisor.killed.cpu)} for CPU, ${String(report.browsers.supervisor.killed.orphan)} left behind`
      : "  no supervisor samples",
    ...Object.entries(report.browsers.steps).map(
      ([step, result]) =>
        `  ${step}: ${spreadLine(result.ms, ms)}${result.failed > 0 ? `, ${String(result.failed)} failed` : ""}`
    ),
    "",
    "Database",
    report.database.baseline
      ? `  ${mb(report.database.mb)} now, ${String(report.database.people)} people; grew ${report.database.grownMb.toFixed(2)} MB for ${String(report.database.newPeople)} new people: ${report.database.perPersonKb === undefined ? "-" : `${report.database.perPersonKb.toFixed(0)} KB`} a person, ${report.database.perMessageInKb === undefined ? "-" : `${report.database.perMessageInKb.toFixed(1)} KB`} a message`
      : `  ${mb(report.database.mb)} now, ${String(report.database.people)} people. No size from the start of the window, so no growth: pass a run's --samples for that`,
    ...report.database.largestGrowth.map(
      (row) => `  ${row.table}: +${String(row.kb)} KB`
    ),
    ...(report.soak ? soakLines(report.soak) : []),
  ];
  return `${lines.join("\n")}\n`;
}

// Postgres --------------------------------------------------------------------------------------

/** What a `pg` client answers. The report needs only rows of plain values. */
export interface Query {
  query(
    text: string,
    values?: readonly (string | number | Date)[]
  ): Promise<{ rows: unknown[] }>;
}

const personRowSchema = z.object({
  subject_ref: z.string(),
  input_tokens: z.coerce.number(),
  cached_tokens: z.coerce.number(),
  output_tokens: z.coerce.number(),
  reasoning_tokens: z.coerce.number(),
  cost_micros: z.coerce.number(),
  unpriced: z.coerce.number(),
  calls: z.coerce.number(),
  turns: z.coerce.number(),
});
const turnCostSchema = z.object({
  tokens: z.coerce.number(),
  cost_micros: z.coerce.number(),
});
const countSchema = z.object({ direction: z.string(), n: z.coerce.number() });
const stagesSchema = z.object({ stages: z.record(z.string(), z.number()) });
const metricSchema = z.object({
  name: z.string(),
  kind: z.string().nullable(),
  value: z.number(),
});
const sizeSchema = z.object({ bytes: z.coerce.number() });
const tableSizeSchema = z.object({
  name: z.string(),
  bytes: z.coerce.number(),
});
const peopleSchema = z.object({ n: z.coerce.number() });

/** The database's size, each table's, and how many people it knows, counted. */
export async function databaseSize(client: Query, at: number) {
  const [size] = (
    await client.query("select pg_database_size(current_database()) as bytes")
  ).rows;
  const tables = (
    await client.query(
      "select relname as name, pg_total_relation_size(relid) as bytes from pg_catalog.pg_statio_user_tables"
    )
  ).rows.map((row) => tableSizeSchema.parse(row));
  const [people] = (
    await client.query("select count(*) as n from conversations")
  ).rows;
  return databaseSampleSchema.parse({
    kind: "database",
    at,
    bytes: sizeSchema.parse(size).bytes,
    tables: Object.fromEntries(tables.map((row) => [row.name, row.bytes])),
    people: peopleSchema.parse(people).n,
  });
}

export async function readTelemetry(
  client: Query,
  window: { readonly since: number; readonly until: number }
): Promise<TelemetryReading> {
  const since = new Date(window.since);
  const until = new Date(window.until);
  const people = (
    await client.query(
      `select subject_ref,
         coalesce(sum(input_tokens), 0) as input_tokens,
         coalesce(sum(cached_tokens), 0) as cached_tokens,
         coalesce(sum(output_tokens), 0) as output_tokens,
         coalesce(sum(reasoning_tokens), 0) as reasoning_tokens,
         coalesce(sum(cost_micros), 0) as cost_micros,
         count(*) filter (where cost_micros is null) as unpriced,
         count(*) as calls,
         count(distinct trace_id) as turns
       from cost_ledger
       where at >= $1 and at <= $2 and subject_ref is not null
       group by subject_ref`,
      [since, until]
    )
  ).rows.map((row) => personRowSchema.parse(row));
  const turnCosts = (
    await client.query(
      `select coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0) as tokens,
         coalesce(sum(cost_micros), 0) as cost_micros
       from cost_ledger
       where at >= $1 and at <= $2 and trace_id is not null
       group by trace_id`,
      [since, until]
    )
  ).rows.map((row) => turnCostSchema.parse(row));
  const counts = (
    await client.query(
      `select direction, count(*) as n from conversation_messages
       where created_at >= $1 and created_at <= $2 group by direction`,
      [since, until]
    )
  ).rows.map((row) => countSchema.parse(row));
  const turns = (
    await client.query(
      "select stages from conversation_turns where created_at >= $1 and created_at <= $2",
      [since, until]
    )
  ).rows.flatMap((row) => {
    const parsed = stagesSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
  const metrics = (
    await client.query(
      `select name, labels->>'kind' as kind, value from telemetry_points
       where at >= $1 and at <= $2
         and name in ('turn.delivered', 'turn.ttft', 'presence.latency', 'reaction.latency', 'turn.delivered_beside_tools')`,
      [since, until]
    )
  ).rows.map((row) => metricSchema.parse(row));
  return {
    people: people.map((row) => ({
      subjectRef: row.subject_ref,
      inputTokens: row.input_tokens,
      cachedTokens: row.cached_tokens,
      outputTokens: row.output_tokens,
      reasoningTokens: row.reasoning_tokens,
      costMicros: row.cost_micros,
      unpricedCalls: row.unpriced,
      calls: row.calls,
      turns: row.turns,
    })),
    turnCosts: turnCosts.map((row) => ({
      tokens: row.tokens,
      costMicros: row.cost_micros,
    })),
    messagesIn: counts.find((row) => row.direction === "in")?.n ?? 0,
    messagesOut: counts.find((row) => row.direction === "out")?.n ?? 0,
    turns,
    metrics: metrics.map((row) => ({
      name: row.name,
      kind: row.kind ?? undefined,
      value: row.value,
    })),
    database: await databaseSize(client, window.until),
  };
}

// Speed, as certificates (SPEED-CERT) ------------------------------------------------------------

const hourMs = 60 * 60 * 1000;

/** One point of a metric a speed target reads, with its labels and its time. */
interface SpeedPoint {
  readonly name: string;
  readonly labels: Readonly<Record<string, string | undefined>>;
  readonly at: number;
  readonly value: number;
}

/**
 * Each speed target of docs/architecture.md section 6, certified from the run's own points by
 * hour blocks of exact counts, as `pnpm ctl slo` certifies them from the rollups: the same targets,
 * the same lines and the same test, so the soak can say no more than production would.
 */
export function speedCertificates(points: readonly SpeedPoint[]) {
  return sloTargets.map((target) => {
    const byHour = new Map<number, { good: number; total: number }>();
    for (const point of points) {
      if (!pointMatchesTarget(target, point)) continue;
      const hour = Math.floor(point.at / hourMs);
      const block = byHour.get(hour) ?? { good: 0, total: 0 };
      byHour.set(hour, {
        good: block.good + (point.value <= target.targetP50 ? 1 : 0),
        total: block.total + 1,
      });
    }
    const blocks: SloBlock[] = [...byHour.values()];
    const certificate = certifyTarget(target, blocks);
    return { target, certificate, verdict: targetVerdict(certificate) };
  });
}

type SpeedCertificates = ReturnType<typeof speedCertificates>;

function speedLines(certificates: SpeedCertificates) {
  return certificates.map(({ target, certificate, verdict }) => {
    const tail =
      certificate.tail && target.tail
        ? `; p${String(Math.round(target.tail.share * 100))} ${certificateShown(certificate.tail)}${target.tail.gates ? "" : ", reported beside"}`
        : "";
    return `  ${target.id} (${String(target.targetP50)} ${target.unit}): ${verdict.replace("_", " ")}; median ${certificateShown(certificate.median)}${tail}`;
  });
}

const speedPointSchema = z.object({
  name: z.string(),
  labels: z.record(z.string(), z.string()).catch({}),
  at: z.coerce.date(),
  value: z.number(),
});

/** The points every speed target reads, in the window, with their labels and times. */
export async function readSpeedPoints(
  client: Query,
  window: { readonly since: number; readonly until: number }
): Promise<readonly SpeedPoint[]> {
  const names = [...new Set(sloTargets.map((target) => target.metric))];
  return (
    await client.query(
      `select name, labels, at, value from telemetry_points
       where at >= $1 and at <= $2 and name = any($3::text[])`,
      [new Date(window.since), new Date(window.until), `{${names.join(",")}}`]
    )
  ).rows.flatMap((row) => {
    const parsed = speedPointSchema.safeParse(row);
    return parsed.success
      ? [{ ...parsed.data, at: parsed.data.at.getTime() }]
      : [];
  });
}

// The soak (decision LS11) -----------------------------------------------------------------------

/** What a soak read back from its own database after the run: counts and codes only. */
export interface SoakReading {
  /** Every page the run raised, with the verdict written to the verdict column and read back. */
  readonly pages: {
    readonly real: number;
    readonly falseAlarm: number;
    readonly byRule: Readonly<
      Record<string, { real: number; falseAlarm: number }>
    >;
  };
  readonly faults: readonly {
    readonly kind: string;
    readonly caught: boolean;
  }[];
  /** Jobs started, their results sent, and what `result.send` and `result.lost` counted. */
  readonly results: {
    readonly jobs: number;
    readonly delivered: number;
    readonly failed: number;
    readonly open: number;
    readonly sends: Readonly<Record<string, number>>;
    readonly lost: number;
  };
  /** People's browser work refused for no free browser, and seconds held, by who held it. */
  /**
   * Messages that asked, by whether they met an injected fault: answered with the product's honest
   * failure line, or with nothing at all.
   */
  readonly answers: Readonly<
    Record<
      "inFaults" | "outside",
      {
        readonly asked: number;
        readonly failureLines: number;
        readonly silent: number;
      }
    >
  >;
  readonly browsers: {
    readonly pool: number;
    readonly held: boolean;
    /** Seconds the held browser held its place: the whole run. */
    readonly heldSeconds: number;
    /** The server gate's own counts, by class (none where the market's browser opens nothing). */
    readonly busyByClass: Readonly<Record<string, number>>;
    readonly secondsByClass: Readonly<Record<string, number>>;
    /** People's looks through the pool, those refused for none free, and their seconds. */
    readonly looks: number;
    readonly refusedLooks: number;
    readonly lookSeconds: number;
  };
  /** `pnpm ctl slo` on the soak's own database, as it printed it. */
  readonly ctlSlo?: string | undefined;
  readonly cache?: readonly string[] | undefined;
  /** HEDGE's kill rule read off the soak's own ledger, by route (decision LS14). */
  readonly hedges?: readonly string[] | undefined;
  /** What AL5 reads: each vendor's errors in the run, by adapter and closed error tag. */
  readonly vendorErrors?: Readonly<Record<string, number>> | undefined;
}

/** Counts by name, as "name 3, other 1", or "none". */
function tally(record: Readonly<Record<string, number>>) {
  const entries = Object.entries(record);
  return entries.length === 0
    ? "none"
    : entries
        .map(([name, count]) => `${name} ${String(Math.round(count))}`)
        .join(", ");
}

function soakLines(soak: SoakReading) {
  const pages = soak.pages.real + soak.pages.falseAlarm;
  const busy = Object.values(soak.browsers.busyByClass).reduce(
    (sum, count) => sum + count,
    0
  );
  const lines = [
    "",
    "Soak",
    `  pages raised: ${String(pages)}; each one an injected fault: ${shown(rate(soak.pages.real, pages))}, read from the verdict column`,
    ...Object.entries(soak.pages.byRule).map(
      ([rule, verdicts]) =>
        `    ${rule}: real ${String(verdicts.real)}, false ${String(verdicts.falseAlarm)}`
    ),
    ...soak.faults.map(
      (fault) =>
        `  injected ${fault.kind}: ${fault.caught ? "paged" : "**no page named it**"}`
    ),
    `  vendor errors (what AL5 reads), by adapter and tag: ${tally(soak.vendorErrors ?? {})}`,
    `  messages that met an injected fault: ${String(soak.answers.inFaults.asked)}; answered with the honest failure line ${shown(rate(soak.answers.inFaults.failureLines, soak.answers.inFaults.asked))}, with nothing ${shown(rate(soak.answers.inFaults.silent, soak.answers.inFaults.asked))}`,
    `  messages outside the faults: ${String(soak.answers.outside.asked)}; a failed turn's line ${shown(rate(soak.answers.outside.failureLines, soak.answers.outside.asked))}, nothing ${shown(rate(soak.answers.outside.silent, soak.answers.outside.asked))}`,
    `  results: ${String(soak.results.jobs)} jobs started, ${String(soak.results.delivered)} delivered, ${String(soak.results.failed)} failed, ${String(soak.results.open)} still open; result.send ${tally(soak.results.sends)}; lost ${shown(rate(soak.results.lost, Math.max(soak.results.jobs, soak.results.lost)))}`,
    `  browsers: a pool of ${String(soak.browsers.pool)}${soak.browsers.held ? `, one held ${String(Math.round(soak.browsers.heldSeconds))} s, the whole run, as a job waiting on a yes holds it (BA-HOLD-TIMEOUT)` : ""}`,
    `  people's looks through the pool: ${String(soak.browsers.looks)}, refused for none free ${shown(rate(soak.browsers.refusedLooks, soak.browsers.looks))}; held ${String(Math.round(soak.browsers.lookSeconds))} s in all (class person), against ${String(Math.round(soak.browsers.heldSeconds))} s held in the background`,
    `  the server gate's own counts: refused ${String(busy)} (${tally(soak.browsers.busyByClass)}); seconds by class ${tally(soak.browsers.secondsByClass)}`,
    soak.browsers.refusedLooks + busy > 0
      ? "  people's browser work was refused: OR-ADMISSION-WAIT's trigger, and the pool size goes to the B1 hosting step"
      : "  no browser work was refused",
  ];
  if (soak.cache) lines.push("", "The cold cache", ...soak.cache);
  if (soak.hedges) {
    lines.push(
      "",
      "HEDGE's kill rule, off the ledger by route",
      ...soak.hedges
    );
  }
  if (soak.ctlSlo) {
    lines.push(
      "",
      "pnpm ctl slo on the soak's database",
      ...soak.ctlSlo.split("\n").map((line) => `  ${line}`)
    );
  }
  return lines;
}
