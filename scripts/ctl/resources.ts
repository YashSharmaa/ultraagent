/**
 * `pnpm ctl resources` (observability plan 3.6): what each service is using, from the same
 * function `/ops/api/v1/resources` answers with (OV31), so `--json` prints exactly that answer's
 * `data` (R18). A service that has reported nothing says "not measured", never nothing. The read
 * is on the ledger first (OV15).
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { resourcesAnswer } from "@app/ops/api/v1/answers/views";
import { opsViewContext } from "./alerts";
import { refusedIfUnreachable } from "./errors";
import { readOnTheLedger, requireDatabase, sinceFrom } from "./ledger";
import type { LedgerContext } from "./ledger";

export const resourcesUsage = `  resources [--since 24h] [--json]  Each service's CPU, memory, heap and restarts; "not measured" where silent`;

const megabyte = 1_048_576;

export async function runResources<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: { readonly json: boolean; readonly since?: string | undefined }
) {
  const database = requireDatabase(context);
  const since = sinceFrom(options.since, "24h", context.now());
  await readOnTheLedger(context, "resources");
  const viewContext = await opsViewContext(context);
  const { data } = await refusedIfUnreachable(
    resourcesAnswer(database, viewContext, { since })
  );
  if (options.json) {
    context.print(JSON.stringify(data, null, 2));
    return;
  }
  context.print(`resources since ${since.toISOString()}`);
  for (const service of data.services) {
    if (!service.measured) {
      context.print(`${service.service.padEnd(10)} not measured`);
      continue;
    }
    for (const point of data.latest) {
      if (
        point.service !== service.service ||
        point.name !== "resource.memory_bytes"
      ) {
        continue;
      }
      const limit = data.latest.find(
        (each) =>
          each.name === "resource.memory_limit_bytes" &&
          each.service === point.service &&
          each.instance === point.instance
      );
      const share =
        limit && limit.value > 0
          ? `, ${((point.value / limit.value) * 100).toFixed(0)}% of its limit`
          : "";
      context.print(
        `${service.service.padEnd(10)} ${(point.instance ?? "-").padEnd(12)} ${(point.value / megabyte).toFixed(0)} MB${share}`
      );
    }
    const restarts = data.restarts
      .filter((row) => row.service === service.service)
      .reduce((sum, row) => sum + row.count, 0);
    const killed = data.oomKills
      .filter((row) => row.service === service.service)
      .reduce((sum, row) => sum + row.count, 0);
    context.print(
      `${service.service.padEnd(10)} restarts ${String(restarts)}, out-of-memory kills ${String(killed)}`
    );
  }
  for (const point of data.cell) {
    context.print(
      `${point.name.padEnd(24)} ${(point.state ?? point.kind ?? "").padEnd(12)} ${String(point.value)}`
    );
  }
  for (const row of data.compute) {
    context.print(
      `machines in ${row.market ?? "-"} for ${row.work ?? "-"}: ${String(row.uses ?? 0)} uses, ${(row.cpuSeconds ?? 0).toFixed(0)} CPU-seconds, ${(row.memoryGbSeconds ?? 0).toFixed(0)} GB-seconds`
    );
  }
}
