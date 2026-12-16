/**
 * `pnpm stress:report`: tokens and cost per person and per message, latency under load, CPU,
 * memory, browser memory and database growth per person, from our own records, with no content
 * (decision ST3). It reads the cost ledger, each turn's stage times, the metric points and
 * Postgres's sizes, and, when given them, the samples `pnpm stress:run` wrote and `docker stats`
 * lines from a host with Docker. It writes nothing anywhere.
 *
 *   pnpm stress:report                               the last hour, on DATABASE_URL
 *   pnpm stress:report --minutes 30
 *   pnpm stress:report --since 2026-11-07T10:00:00Z [--until ...]
 *   pnpm stress:report --database-url <url>
 *   pnpm stress:report --samples <run>/samples.jsonl  CPU, memory and browsers from a run
 *   pnpm stress:report --docker-stats <file>         from `docker stats --no-stream --format '{{json .}}'`
 *   pnpm stress:report --json <file>                 the same as JSON
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Pool } from "pg";
import {
  buildReport,
  formatReport,
  parseDockerStats,
  parseSamples,
  readTelemetry,
} from "./stress/report.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const url = option("database-url") ?? processEnvironment().DATABASE_URL;
if (!url) {
  console.error(
    "stress:report needs a database: --database-url <url>, or DATABASE_URL."
  );
  process.exit(1);
}
const until = option("until") ? Date.parse(option("until") ?? "") : Date.now();
const since = option("since")
  ? Date.parse(option("since") ?? "")
  : until - Number(option("minutes") ?? "60") * 60_000;
if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) {
  console.error("stress:report: --since has to be a time before --until.");
  process.exit(1);
}

const samplesPath = option("samples");
const samples = samplesPath
  ? parseSamples(readFileSync(samplesPath, "utf8")).filter(
      (one) => one.at >= since && one.at <= until
    )
  : [];
const dockerPath = option("docker-stats");
const docker = dockerPath
  ? parseDockerStats(readFileSync(dockerPath, "utf8"))
  : undefined;

const pool = new Pool({ connectionString: url, max: 2 });
try {
  const report = buildReport({
    since,
    until,
    telemetry: await readTelemetry(pool, { since, until }),
    samples,
    docker,
  });
  process.stdout.write(formatReport(report));
  const json = option("json");
  if (json) writeFileSync(json, `${JSON.stringify(report, undefined, 2)}\n`);
} finally {
  await pool.end();
}
