/**
 * CX-COUNT's estimators (context review rank 2; decision IN13), as counts a read-only transaction
 * returns: per route, the calls, the warm calls, the cached and written tokens; the cold first call
 * of each trace on a route; the gaps between one subject's calls; the tries by attempt code; the
 * compactions by outcome; and how many `model.call` spans carry the fields this round added. Every
 * label printed is a code our own code supplies to the query: no text column's contents is ever
 * selected, and `subject_ref` is only grouped by, never read.
 */
import { llmRouteSchema } from "@core/control-plane/types";

/** A VALUES list of our own codes, each checked to be one before it goes into the query. */
function valuesOf(codes: readonly string[]) {
  for (const code of codes) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/u.test(code)) {
      throw new Error(`Not a code: ${code.slice(0, 40)}`);
    }
  }
  return codes.map((code) => `('${code}')`).join(", ");
}

const attempts = ["first", "sentinel", "rerun", "retry", "hedge"] as const;
const spanOutcomes = ["ok", "failed", "skipped"] as const;
const newSpanFields = [
  "fixed_tokens",
  "cache_write_tokens",
  "unsent_tool_tokens",
  "tools_fingerprint",
  "work",
] as const;

/** Each query, by what it estimates, over the last `days` days. */
export function cxCountQueries(days: number) {
  const window = `interval '${String(Math.max(1, Math.floor(days)))} days'`;
  const routes = valuesOf(llmRouteSchema.options);
  return {
    route: `WITH routes(code) AS (VALUES ${routes}),
      win AS (SELECT * FROM cost_ledger WHERE at > now() - ${window} AND kind = 'model')
      SELECT r.code, count(w.*)::int AS calls,
        count(w.*) FILTER (WHERE w.cached_tokens > 0)::int AS warm_calls,
        coalesce(sum(w.input_tokens), 0)::bigint AS input_tokens,
        coalesce(sum(w.cached_tokens), 0)::bigint AS cached_tokens,
        coalesce(sum(w.cache_write_tokens), 0)::bigint AS cache_write_tokens,
        count(w.*) FILTER (WHERE w.cache_write_tokens > 0)::int AS calls_with_writes,
        coalesce(sum(w.cost_micros), 0)::bigint AS cost_micros
      FROM routes r LEFT JOIN win w ON w.route = r.code GROUP BY r.code ORDER BY r.code`,
    firstCall: `WITH routes(code) AS (VALUES ${routes}),
      win AS (SELECT * FROM cost_ledger WHERE at > now() - ${window} AND kind = 'model' AND trace_id IS NOT NULL),
      firsts AS (SELECT DISTINCT ON (trace_id, route) route, cached_tokens FROM win ORDER BY trace_id, route, at)
      SELECT r.code, count(f.*)::int AS first_calls,
        count(f.*) FILTER (WHERE coalesce(f.cached_tokens, 0) = 0)::int AS cold_first_calls
      FROM routes r LEFT JOIN firsts f ON f.route = r.code GROUP BY r.code ORDER BY r.code`,
    gaps: `WITH routes(code) AS (VALUES ${routes}),
      win AS (SELECT subject_ref, route, at FROM cost_ledger WHERE at > now() - ${window} AND kind = 'model' AND subject_ref IS NOT NULL),
      gaps AS (SELECT route, extract(epoch FROM at - lag(at) OVER (PARTITION BY subject_ref, route ORDER BY at)) AS gap FROM win)
      SELECT r.code,
        count(g.gap) FILTER (WHERE g.gap < 60)::int AS lt_1m,
        count(g.gap) FILTER (WHERE g.gap >= 60 AND g.gap < 300)::int AS m1_5,
        count(g.gap) FILTER (WHERE g.gap >= 300 AND g.gap < 1800)::int AS m5_30,
        count(g.gap) FILTER (WHERE g.gap >= 1800 AND g.gap < 3600)::int AS m30_60,
        count(g.gap) FILTER (WHERE g.gap >= 3600 AND g.gap < 43200)::int AS h1_12,
        count(g.gap) FILTER (WHERE g.gap >= 43200)::int AS ge_12h
      FROM routes r LEFT JOIN gaps g ON g.route = r.code GROUP BY r.code ORDER BY r.code`,
    attempt: `WITH attempts(code) AS (VALUES ${valuesOf(attempts)}),
      win AS (SELECT * FROM cost_ledger WHERE at > now() - ${window} AND kind = 'model')
      SELECT a.code, count(w.*)::int AS calls, coalesce(sum(w.cost_micros), 0)::bigint AS cost_micros
      FROM attempts a LEFT JOIN win w ON w.attempt = a.code GROUP BY a.code ORDER BY a.code`,
    compaction: `WITH outcomes(code) AS (VALUES ${valuesOf(spanOutcomes)}),
      win AS (SELECT * FROM telemetry_spans WHERE name = 'compaction.run' AND started_at > now() - ${window})
      SELECT o.code, count(w.*)::int AS runs, coalesce(sum(w.duration_ms), 0)::float8 AS duration_ms
      FROM outcomes o LEFT JOIN win w ON w.outcome = o.code GROUP BY o.code ORDER BY o.code`,
    spanFields: `WITH fields(code) AS (VALUES ${valuesOf(newSpanFields)}),
      win AS (SELECT attributes FROM telemetry_spans WHERE name = 'model.call' AND started_at > now() - ${window})
      SELECT f.code, (SELECT count(*) FROM win)::int AS spans,
        (SELECT count(*) FROM win WHERE win.attributes ? f.code)::int AS carrying
      FROM fields f ORDER BY f.code`,
  } as const;
}
