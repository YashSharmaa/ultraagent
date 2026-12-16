/**
 * A deployment's facts on the ledger say what ran on each day, a change back included (cold audit
 * 93): a prompt deployed as A, then B, then A again is three rows, since the third day ran A and a
 * reader of the ledger would otherwise take it for B. A restart on the same prompt adds nothing,
 * and two replicas starting at once on a change add one row between them. On real SQL, with the
 * tree's migrations.
 */
import { PGlite } from "@electric-sql/pglite";
import { asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLedgerJobs } from "@compose/ledger-jobs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { deploymentEvents, deploymentFactKey } from "@core/audit/deployment";
import type { RecordedFact } from "@core/audit/deployment";
import type { DataHandling } from "@core/control-plane/types";
import { auditEvents } from "@db/schema/audit";
import { ledgerQueries } from "@db/services/audit/jobs";
import { appendAuditEvent } from "@db/services/audit/ledger";

const client = new PGlite();
const database = drizzle(client);
let clock = Date.parse("2026-11-19T00:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});
afterAll(async () => {
  await client.close();
});

function jobs() {
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: true,
    decisionSink: () => Promise.resolve(),
    readEnv: () => undefined,
  });
  return createLedgerJobs({
    queries: ledgerQueries(database),
    composition: {
      ...composition,
      ledger: {
        ...composition.ledger,
        record: async (event) => {
          clock += 60_000;
          await appendAuditEvent(database, event, {
            keyring: undefined,
            now: () => clock,
          });
          return true;
        },
      },
    },
    keyring: undefined,
    production: true,
    now: () => clock,
    declarations: [],
  });
}

async function promptsOnTheLedger() {
  const rows = await database
    .select({ reasonCode: auditEvents.reasonCode })
    .from(auditEvents)
    .where(eq(auditEvents.type, "ai.prompt_deployed"))
    .orderBy(asc(auditEvents.at));
  return rows.map((row) => row.reasonCode);
}

describe("a deployment's prompt on the ledger (cold audit 93)", () => {
  it("is a row for each change, a change back to an earlier prompt included", async () => {
    await jobs().recordDeploymentFacts("prompt-a");
    await jobs().recordDeploymentFacts("prompt-a");
    await jobs().recordDeploymentFacts("prompt-b");
    await jobs().recordDeploymentFacts("prompt-a");
    expect(
      await promptsOnTheLedger(),
      "a return to an earlier prompt left the ledger saying the later one ran"
    ).toEqual(["prompt-a", "prompt-b", "prompt-a"]);
  });

  it("adds nothing on a restart, and one row when two replicas start on a change", async () => {
    await jobs().recordDeploymentFacts("prompt-a");
    await Promise.all([
      jobs().recordDeploymentFacts("prompt-c"),
      jobs().recordDeploymentFacts("prompt-c"),
    ]);
    await jobs().recordDeploymentFacts("prompt-c");
    expect(await promptsOnTheLedger()).toEqual([
      "prompt-a",
      "prompt-b",
      "prompt-a",
      "prompt-c",
    ]);
  });

  it("names the prompt on the row that says the logging started", async () => {
    await jobs().recordDeploymentFacts("prompt-d");
    const [started] = await database
      .select({ reasonCode: auditEvents.reasonCode })
      .from(auditEvents)
      .where(eq(auditEvents.type, "audit.logging_started"))
      .orderBy(desc(auditEvents.at))
      .limit(1);
    expect(started?.reasonCode).toBe("prompt-d");
  });
});

/** A declaration, of which only `adapterId` is read when a sub-processor's fact is keyed. */
function vendor(adapterId: string): DataHandling {
  // SAFETY: deploymentEvents reads only `adapterId` from a declaration's handling.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A declaration nothing else reads.
  return { adapterId } as never;
}

/** The dedupe keys of one kind of fact among the events. */
function byType(
  all: ReturnType<typeof deploymentEvents>,
  type: string
): (string | undefined)[] {
  return all
    .filter((event) => event.type === type)
    .map((event) => event.dedupeKey);
}

describe("a model's route and a sub-processor on the ledger (cold audit 93, B2V12)", () => {
  const route = {
    market: "us",
    adapter: "llm-a",
    route: "chat",
    model: "model-a",
  } as const;
  const routeFact = {
    type: "ai.model_route_changed",
    market: "us",
    adapter: "llm-a",
    rule: "chat",
  } as const;
  function events(
    previous: readonly RecordedFact[],
    digest: string,
    model: string
  ) {
    return deploymentEvents({
      plane: { ...controlPlane, routeEvals: [], attestations: {} },
      policyVersion: "policy-1",
      declarations: [{ handling: vendor("vendor-a"), digest }],
      routes: [{ ...route, model }],
      now: Date.parse("2026-11-19T00:00:00Z"),
      previous: new Map(previous.map((row) => [deploymentFactKey(row), row])),
    });
  }

  it("is a row when the model goes back to an earlier one, and none on a restart", () => {
    const was = {
      ...routeFact,
      id: "row-b",
      reasonCode: "model-b",
      policyVersion: "policy-1",
    };
    expect(
      byType(events([was], "digest-a", "model-a"), "ai.model_route_changed"),
      "a model route changed back to an earlier model was keyed by its value alone, so no row says it ran again"
    ).toEqual(["route:us:llm-a:chat:model-a@row-b"]);
    const same = { ...was, reasonCode: "model-a" };
    expect(
      byType(events([same], "digest-a", "model-a"), "ai.model_route_changed")
    ).toEqual([]);
  });

  it("is a row when a sub-processor's declaration goes back to an earlier one, and none on a restart", () => {
    const was = {
      type: "subprocessor.changed",
      adapter: "vendor-a",
      id: "row-d",
      reasonCode: "digest-b",
      policyVersion: "policy-1",
    };
    expect(
      byType(events([was], "digest-a", "model-a"), "subprocessor.changed"),
      "a sub-processor's declaration changed back was keyed by its value alone, so no row says it ran again"
    ).toEqual(["subprocessor:vendor-a:digest-a@row-d"]);
    expect(
      byType(
        events([{ ...was, reasonCode: "digest-a" }], "digest-a", "model-a"),
        "subprocessor.changed"
      )
    ).toEqual([]);
  });
});
