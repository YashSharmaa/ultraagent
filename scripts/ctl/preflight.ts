/**
 * `pnpm ctl doctor --production`: everything a deployment still needs before it starts, and
 * everything a market still needs before it opens, named one by one. A missing key that would stop
 * a server stops this too. What only keeps a market shut is said and stops nothing, because a
 * deployment with every market on its waitlist is a real one, and people can still join a list.
 * What it shows about law is research for counsel and says nothing is met.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { marketBlockers } from "@core/compliance/ladder";
import { rolloutLines } from "@core/compliance/report";
import {
  attestationProblems,
  chainCandidates,
} from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import type { DoctorReport } from "@core/control-plane/doctor";
import { portIdSchema } from "@core/control-plane/types";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { lateRowsHeartbeat } from "@db/services/schedule-runs";
import { deploymentEnvIssues } from "@shared/environment/deployment";

/** What a deployment wants beyond what a server refuses to start without. */
const alsoNeeded = [
  [
    "DATABASE_URL_UNPOOLED",
    "the migrations use it, and pgBouncer in the way would break them",
  ],
  [
    "WORKFLOW_POSTGRES_WORKER_CONCURRENCY",
    "the defaults exhaust a default Postgres with two replicas, and a dispatched message vanished when that happened",
  ],
  [
    "WORKFLOW_POSTGRES_MAX_POOL_SIZE",
    "keep replicas times this under the database's limit",
  ],
] as const;

export interface PreflightItem {
  readonly kind:
    | "key"
    | "database"
    | "host"
    | "doctor"
    | "adapter_key"
    | "attestation"
    | "signoff"
    | "obligation"
    | "market";
  /** Stops the deployment, as against keeping one market shut. */
  readonly stops: boolean;
  readonly market?: string | undefined;
  readonly detail: string;
  /** The decision it rests on, where it names one (RBB3). */
  readonly decision?: string | undefined;
  /** What clears it: a command, or the change that does. */
  readonly remedy?: string | undefined;
  /** The doctor's finding code, where it is one of the doctor's findings (`ledgerLines`, RLG15). */
  readonly finding?: string | undefined;
}

function keyItems(
  readEnv: (name: string) => string | undefined,
  auditKeyIssues: readonly string[]
): readonly PreflightItem[] {
  return [
    ...deploymentEnvIssues(readEnv).map((detail): PreflightItem => ({
      kind: "key",
      stops: true,
      detail,
    })),
    ...auditKeyIssues.map((detail): PreflightItem => ({
      kind: "key",
      stops: true,
      detail,
    })),
    ...alsoNeeded.flatMap(([name, why]): PreflightItem[] =>
      readEnv(name) === undefined
        ? [{ kind: "key", stops: true, detail: `${name} is not set: ${why}.` }]
        : []
    ),
  ];
}

const queryRows = z.looseObject({
  rows: z.array(
    z.looseObject({
      n: z.number().optional(),
      ready: z.boolean().optional(),
    })
  ),
});

const aheadOfImage = (ahead: number) =>
  `The database is ${String(ahead)} ${ahead === 1 ? "migration" : "migrations"} ahead of this image (a rollback): migrations must stay compatible, so this image can run.`;

const databaseItem = (detail: string): PreflightItem => ({
  kind: "database",
  stops: true,
  detail,
});

async function databaseItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  migrationsOnDisk: number,
  beforeMigrate: boolean
): Promise<readonly PreflightItem[]> {
  if (!database) {
    return [databaseItem("DATABASE_URL is not set, so nothing was asked.")];
  }
  try {
    const [applied] = queryRows.parse(
      await database.execute(
        sql`select count(*)::int as n from drizzle.__drizzle_migrations`
      )
    ).rows;
    const [world] = queryRows.parse(
      await database.execute(
        sql`select to_regclass('workflow.workflow_runs') is not null as ready`
      )
    ).rows;
    const timers = await timerItems(database);
    return [
      ...timers,
      // Behind this image stops it. Ahead of it is a rollback: migrations stay compatible with the
      // release before them, so this image can run, and it is said, not stopped (cold audit 150).
      // Asked before a release migrates (`--before-migrate`, decision RLG3), behind is what the
      // release is about to put right: said, and held to by the check after the migrations.
      ...((applied?.n ?? 0) < migrationsOnDisk
        ? [
            beforeMigrate
              ? {
                  kind: "database" as const,
                  stops: false,
                  detail: `${String(applied?.n ?? 0)} of ${String(migrationsOnDisk)} migrations have run. This check runs before the release migrates, and the check after the migrations stops it if any is still missing (RLG3).`,
                }
              : databaseItem(
                  `${String(applied?.n ?? 0)} of ${String(migrationsOnDisk)} migrations have run. Run pnpm db:migrate.`
                ),
          ]
        : (applied?.n ?? 0) > migrationsOnDisk
          ? [
              {
                kind: "database" as const,
                stops: false,
                detail: aheadOfImage((applied?.n ?? 0) - migrationsOnDisk),
              },
            ]
          : []),
      ...(world?.ready === true
        ? []
        : [
            databaseItem(
              "The workflow world's tables are not there. Run pnpm exec bootstrap."
            ),
          ]),
    ];
  } catch {
    return [
      databaseItem(
        "It could not be asked, or nothing has been migrated. Check DATABASE_URL, and run pnpm db:migrate and pnpm exec bootstrap."
      ),
    ];
  }
}

/** The sweep runs every minute, so this long with no run means nothing runs the timers. */
const timerSilenceMs = 10 * 60_000;

const lastSweep = z.object({
  rows: z.array(z.looseObject({ last: z.coerce.date().nullable() })),
});

/**
 * A deployment where every replica sets `EVE_SCHEDULES_DISABLED`, or the scheduler is missing,
 * starts clean and never purges, sweeps or checkpoints. A fresh one has not run them yet, which is
 * said and stops nothing. One that ran them and stopped stops here.
 */
async function timerItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>
): Promise<readonly PreflightItem[]> {
  const read = await database
    .execute(
      sql`select max(last_run_at) as last from schedule_runs where name = 'messaging-sweep'`
    )
    .then((result) => lastSweep.parse(result).rows[0]?.last ?? undefined)
    .catch(() => null);
  if (read === null) return [];
  if (read === undefined) {
    return [
      {
        kind: "database",
        stops: false,
        detail:
          "No process has run the schedules yet. Once one replica runs them, this stops a deployment whose sweep goes 10 minutes without a run.",
      },
    ];
  }
  if (Date.now() - read.getTime() > timerSilenceMs) {
    return [
      databaseItem(
        `No process has run the schedules since ${read.toISOString()}. One replica has to run them: see EVE_SCHEDULES_DISABLED in docs/deployment.md.`
      ),
    ];
  }
  return lateRowsItems(database);
}

/** It runs every 10 minutes, so this long with none means a host routes the sweep and not it. */
const lateRowsSilenceMs = 30 * 60_000;

/**
 * Every deletion's second pass, beside the sweep: a host with no schedule runner calls its own
 * route, and one that calls the sweep's alone leaves usage and cost rows a deletion said were gone
 * (cold audit 29, A2V14). Not run yet is said and stops nothing, as for the sweep.
 */
async function lateRowsItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>
): Promise<readonly PreflightItem[]> {
  const read = await database
    .execute(
      sql`select max(last_run_at) as last from schedule_runs where name = ${lateRowsHeartbeat}`
    )
    .then((result) => lastSweep.parse(result).rows[0]?.last ?? undefined)
    .catch(() => null);
  if (read === null) return [];
  if (read === undefined) {
    return [
      {
        kind: "database",
        stops: false,
        detail: `Every deletion's second pass (${lateRowsHeartbeat}) has not run yet. Once it has, this stops a deployment where it goes 30 minutes without a run: a host with no schedule runner calls POST /internal/ledger/${lateRowsHeartbeat} every 10 minutes.`,
      },
    ];
  }
  return Date.now() - read.getTime() > lateRowsSilenceMs
    ? [
        databaseItem(
          `Every deletion's second pass (${lateRowsHeartbeat}) has not run since ${read.toISOString()}. A host with no schedule runner calls POST /internal/ledger/${lateRowsHeartbeat} every 10 minutes.`
        ),
      ]
    : [];
}

/** The binaries a host has to bring, in the words of "What a host must have" in contract 11. */
function hostItems(
  readEnv: (name: string) => string | undefined
): readonly PreflightItem[] {
  const ffmpeg = readEnv("FFMPEG_PATH") ?? "ffmpeg";
  const encoders = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], {
    encoding: "utf8",
  });
  const items: PreflightItem[] = [];
  if (encoders.status !== 0) {
    items.push({
      kind: "host",
      stops: true,
      // Named by its variable, not its value: what stops a deployment reaches a release's ledger (RLG15).
      detail:
        "FFMPEG_PATH's ffmpeg (or ffmpeg on the PATH, where it is not set) could not be run, so every voice note would reach the model as a note saying it did not arrive.",
    });
  } else {
    for (const encoder of ["aac", "libopus"]) {
      if (!new RegExp(`\\b${encoder}\\b`, "u").test(encoders.stdout)) {
        items.push({
          kind: "host",
          stops: true,
          detail: `FFMPEG_PATH's ffmpeg (or ffmpeg on the PATH) has no ${encoder} encoder.`,
        });
      }
    }
  }
  const chromium = readEnv("CHROMIUM_PATH");
  if (!chromium || !existsSync(chromium)) {
    items.push({
      kind: "host",
      stops: false,
      detail:
        "CHROMIUM_PATH does not name a Chromium on this host. The image has one, and only local browser work needs it.",
    });
  }
  return items;
}

/**
 * What the next markets to open still need. That is any market already above its waitlist, and
 * then the lowest wave planned, which is where a founder is looking.
 */
function marketsInView(world: PolicyWorld, asked: string | undefined) {
  if (asked) return [asked];
  const lines = rolloutLines(world).filter(
    (line) => line.status !== "hold" && line.status !== "deny"
  );
  const open = lines.filter(
    (line) =>
      line.status === "live" ||
      line.status === "beta" ||
      line.status === "internal"
  );
  const firstWave = lines.find(
    (line) => line.status === "waitlist" && line.wave !== null
  )?.wave;
  return [
    ...new Set([
      ...open.map((line) => line.market),
      ...lines
        .filter((line) => line.status === "waitlist" && line.wave === firstWave)
        .map((line) => line.market),
    ]),
  ].filter((market) => world.plane.markets[market]?.devOnly !== true);
}

function marketItems(
  world: PolicyWorld,
  report: DoctorReport,
  market: string
): readonly PreflightItem[] {
  const items: PreflightItem[] = [];
  const say = (kind: PreflightItem["kind"], detail: string) => {
    items.push({ kind, stops: false, market, detail });
  };
  const blockers = marketBlockers(world, market);
  if (blockers.reviewLapsed !== undefined) {
    say("market", `its review lapsed (${blockers.reviewLapsed}).`);
  }
  if (blockers.unreviewedLaw) {
    say("market", "nobody has reviewed its local law.");
  }
  for (const hold of blockers.holds) say("market", hold.reason);
  if (blockers.ageBlocked) say("market", "its age method is not live.");
  for (const { key, how } of [...blockers.inForce, ...blockers.dueSoon]) {
    if (how === "counsel" || how === "document") {
      say(
        "signoff",
        `${key}: pnpm ctl signoff --obligation ${key} --by "..." --evidence <url> --expires <date>`
      );
    } else {
      say(
        "obligation",
        `${key}: pnpm ctl compliance --market ${market} says why.`
      );
    }
  }
  const seen = new Set<string>();
  for (const port of portIdSchema.options) {
    for (const { adapter } of chainCandidates(world.plane, market, port)) {
      if (seen.has(adapter)) continue;
      seen.add(adapter);
      const entry = world.catalog.get(adapter);
      if (entry?.adapter.status !== "built") continue;
      const diagnosis = report.adapters.find(
        (candidate) => candidate.adapter === adapter
      );
      for (const name of diagnosis?.missingEnv ?? []) {
        say("adapter_key", `${name}, for ${adapter} (${port}).`);
      }
      if (entry.handling) {
        for (const problem of attestationProblems(
          entry.handling,
          world.plane.attestations,
          world.now
        )) {
          say("attestation", `${adapter}: ${problem.detail}`);
        }
      }
    }
  }
  return items;
}

const journal = z.looseObject({ entries: z.array(z.unknown()) });

export async function preflightItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(input: {
  readonly world: PolicyWorld;
  readonly report: DoctorReport;
  readonly readEnv: (name: string) => string | undefined;
  readonly auditKeyIssues: readonly string[];
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly market?: string | undefined;
  /** Asked before a release migrates: a database behind this image is said, not stopped (RLG3). */
  readonly beforeMigrate?: boolean | undefined;
}): Promise<readonly PreflightItem[]> {
  const migrationsOnDisk = journal.parse(
    JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
  ).entries.length;
  return [
    ...keyItems(input.readEnv, input.auditKeyIssues),
    ...(await databaseItems(
      input.database,
      migrationsOnDisk,
      input.beforeMigrate === true
    )),
    ...hostItems(input.readEnv),
    ...input.report.findings.flatMap((finding): readonly PreflightItem[] =>
      finding.severity === "error"
        ? [
            {
              kind: "doctor",
              stops: true,
              market: finding.market,
              detail: `${finding.code}: ${finding.detail}`,
              finding: finding.code,
            },
          ]
        : []
    ),
    ...marketsInView(input.world, input.market).flatMap((market) =>
      marketItems(input.world, input.report, market)
    ),
  ];
}

const headings: Readonly<Record<PreflightItem["kind"], string>> = {
  key: "missing key",
  database: "database",
  host: "host",
  doctor: "doctor",
  market: "market",
  adapter_key: "missing key",
  attestation: "missing attestation",
  signoff: "missing sign-off",
  obligation: "not met yet",
};

/** The heading the stopping block starts with, which `server.sh release` finds it by (RLG1). */
export const stoppingHeading = "What stops this deployment";

/** What the notes before a market opens are, by kind, in the summary's words. */
const noteKinds: readonly (readonly [PreflightItem["kind"], string])[] = [
  ["adapter_key", "missing keys of adapters"],
  ["signoff", "sign-offs"],
  ["obligation", "obligations not met yet"],
  ["attestation", "missing attestations"],
  ["market", "notes on a market's own standing"],
  ["host", "host notes"],
  ["doctor", "doctor notes"],
  ["database", "database notes"],
  ["key", "missing keys"],
];

const count = (n: number) => n.toLocaleString("en-US");

/** The decision an item rests on: its own, or the ids its detail's last brackets name. */
function decisionOf(item: PreflightItem) {
  if (item.decision !== undefined) return item.decision;
  const last = /\(([^()]*)\)\.?$/u.exec(item.detail)?.[1];
  const ids = last?.match(/\b[A-Z][A-Z0-9]*\d+(?:-\d+)?\b/gu) ?? [];
  return ids.length > 0 ? ids.join(", ") : undefined;
}

/**
 * What stops the deployment, as a block of its own: a plain heading with the count, then each item
 * on its line with its kind, the market it concerns, the decision and what clears it (RLG1).
 */
function stoppingBlock(items: readonly PreflightItem[]) {
  const stopping = items.filter((item) => item.stops);
  if (stopping.length === 0) return [`${stoppingHeading}: nothing.`];
  return [
    `${stoppingHeading} (${count(stopping.length)}):`,
    ...stopping.flatMap((item, at) => {
      const decision = decisionOf(item);
      const where = [
        headings[item.kind],
        ...(item.market === undefined ? [] : [`market ${item.market}`]),
        ...(decision === undefined ? [] : [`decision ${decision}`]),
      ].join(", ");
      return [
        `  ${String(at + 1)}. ${where}: ${item.detail}`,
        `     remedy: ${item.remedy ?? "as the item says"}`,
      ];
    }),
    "",
  ];
}

/**
 * What stops the deployment, for a server's release ledger and its alert (`doctor --production
 * --ledger`, RLG15): the same block, its words composed by this file and observability-checks.ts
 * from names, ids, counts and times, but a doctor's finding is named by its code alone, since its
 * words can quote what a layer of overrides or a declaration said. The whole report goes to the
 * terminal beside it.
 */
export function ledgerLines(items: readonly PreflightItem[]) {
  return stoppingBlock(
    items.map((item) =>
      item.finding === undefined
        ? item
        : {
            kind: item.kind,
            stops: item.stops,
            market: item.market,
            detail: `the doctor's finding ${item.finding}, in full on the terminal.`,
            remedy: "as pnpm ctl doctor --production says",
          }
    )
  );
}

/** The notes before markets open, counted by kind, in one line. */
function noteSummary(notes: readonly PreflightItem[], markets: number) {
  const parts = noteKinds.flatMap(([kind, words]) => {
    const n = notes.filter((item) => item.kind === kind).length;
    return n === 0 ? [] : [`${count(n)} ${words}`];
  });
  return `${count(notes.length)} notes that stop nothing, before ${count(markets)} ${markets === 1 ? "market" : "markets"} can open: ${parts.join(", ")}. \`pnpm ctl doctor --production --all\` lists them (\`--market <id>\` one market's).`;
}

/**
 * One line per thing, so it can be read, and so a script or a person can tick them off. What stops
 * the deployment comes first and again last; what stops nothing about the deployment itself is
 * listed, and what stands before a market opens is counted, and listed only with `all` or for the
 * one market asked about (RLG1).
 */
export function preflightLines(
  items: readonly PreflightItem[],
  options: { readonly all?: boolean | undefined } = {}
) {
  const stopping = items.filter((item) => item.stops);
  const shut = items.filter((item) => !item.stops);
  const general = shut.filter((item) => item.market === undefined);
  const marketNotes = shut.filter((item) => item.market !== undefined);
  const markets = [
    ...new Set(marketNotes.flatMap((item) => item.market ?? [])),
  ];
  const block = stoppingBlock(items);
  return [
    ...block,
    ...(general.length === 0
      ? []
      : [
          `Notes on this deployment that stop nothing (${count(general.length)}):`,
          ...general.map((item) => `  ${headings[item.kind]}: ${item.detail}`),
        ]),
    ...(marketNotes.length === 0
      ? []
      : options.all === true
        ? markets.flatMap((market) =>
            [`before ${market} can open:`].concat(
              marketNotes
                .filter((item) => item.market === market)
                .map((item) => `  ${headings[item.kind]}: ${item.detail}`)
            )
          )
        : [noteSummary(marketNotes, markets.length)]),
    "These are research readings for counsel, not legal advice. Nothing here says a law is satisfied.",
    ...(stopping.length === 0 ? [] : ["", ...block]),
    stopping.length === 0
      ? "This deployment can start. Anything above stops a market and not the server."
      : `This deployment cannot start: ${count(stopping.length)} to fix, each named in the block above.`,
  ];
}

/** The same split as data, for `--json`: what stops, then the notes in full (RLG1). */
export function preflightData(items: readonly PreflightItem[]) {
  return {
    stopping: items
      .filter((item) => item.stops)
      .map((item) => ({
        kind: item.kind,
        stops: item.stops,
        market: item.market,
        detail: item.detail,
        decision: decisionOf(item),
        remedy: item.remedy,
      })),
    notes: items.filter((item) => !item.stops),
  };
}
