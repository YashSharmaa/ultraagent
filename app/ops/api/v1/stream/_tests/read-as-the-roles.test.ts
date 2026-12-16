/**
 * Every read under `app/ops` that runs as one of the operator API's two login roles goes through
 * as that role (decisions OV21, HKB1, OPH52). The other tests here hand a view the owner's
 * database, which may read anything, so a query on a column or a table no grant reaches passed
 * every one of them and answered 500 on the host: OPH3 made the console's overview read
 * `audit_events.rule`, OPH4 made it join `audit_checkpoint_anchors`, and `/ops/dashboard` and
 * `/ops/api/v1/overview` were refused ("permission denied for table audit_events").
 *
 * Here `readAs` is what production runs, on PGlite: the tree's schema, both roles granted exactly
 * `opsRoleStatements()`, and each read one `READ ONLY` transaction under `SET LOCAL ROLE`. The
 * database holds a day of the beta fixture and what a running host's ledger holds beside it: a
 * checkpoint whose copy went out late, a newer one not sent yet, and a failed verify, so every
 * branch a host takes sends its query. Postgres checks a column's grant when it plans a query,
 * whether or not a row comes back, so a read refused anywhere fails here in Postgres's own words.
 * Every person in the fixture is made up.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type { ControlPlane } from "@core/control-plane/types";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import {
  auditCheckpointAnchors,
  auditCheckpoints,
  auditEvents,
  telemetrySpans,
} from "@db/schema/audit";
import { usageAccounts } from "@db/schema/usage";
import { opsRoleStatements } from "@db/services/observability/grants";
import type { StreamSubscriber } from "../_lib/poller";
import {
  buildFixture,
  loneMarket,
  mainMarket,
  playFixture,
} from "./beta-fixture";

type Reader = "aggregate" | "person";
/** What a read is handed: the transaction itself, as the pool hands it. */
type ReadTransaction = Parameters<
  Parameters<PgliteDatabase["transaction"]>[0]
>[0];

interface Holder {
  db: PgliteDatabase | undefined;
  cookie: string | undefined;
  /** Each refused read: the role it ran as and Postgres's words. */
  refused: string[];
  /** Which roles read at all, so an empty `refused` means something. */
  readers: Set<Reader>;
}
const holder = vi.hoisted((): Holder => ({
  db: undefined,
  cookie: undefined,
  refused: [],
  readers: new Set(),
}));

function heldDatabase() {
  if (holder.db === undefined) throw new Error("No fixture database yet.");
  return holder.db;
}

vi.mock("@db", () => ({
  get db() {
    return heldDatabase();
  },
}));
// The pool's own read, on the fixture's database: the role's own grants, read only.
vi.mock("@app/ops/_lib/pool", async () => {
  const { sql: raw } = await import("drizzle-orm");
  const { opsRoles } = await import("@db/services/observability/grants");
  return {
    readAs: async <T>(
      reader: Reader,
      read: (database: ReadTransaction) => Promise<T>
    ) => {
      holder.readers.add(reader);
      try {
        return await heldDatabase().transaction(
          async (transaction) => {
            await transaction.execute(
              raw.raw(`SET LOCAL ROLE ${opsRoles[reader]}`)
            );
            return read(transaction);
          },
          { accessMode: "read only" }
        );
      } catch (error) {
        const cause =
          error instanceof Error && error.cause instanceof Error
            ? error.cause.message
            : String(error);
        holder.refused.push(`${reader}: ${cause}`);
        throw error;
      }
    },
  };
});
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_session" && holder.cookie !== undefined
          ? { value: holder.cookie }
          : undefined,
    }),
}));

/** Both fixture markets at `beta`, as a running plane says once a founder moves them there. */
function betaPlane(): ControlPlane {
  const markets = { ...controlPlane.markets };
  for (const market of [mainMarket, loneMarket]) {
    const entry = markets[market];
    if (!entry) throw new Error(`The plane has no ${market} market.`);
    markets[market] = { ...entry, status: "beta" };
  }
  return { ...controlPlane, markets };
}

vi.mock("@app/_lib/running-plane", () => ({
  readRunningPlane: (now: number) =>
    Promise.resolve({
      plane: betaPlane(),
      now,
      signoffs: [],
      rejected: [],
      unreadable: false,
    }),
}));
vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: (_world: LadderWorld, market: string) => ({
    status:
      market === mainMarket || market === loneMarket ? "beta" : "waitlist",
    heldBecause: undefined,
  }),
}));

const token = "operator-token-for-a-test-0123456789";
vi.stubEnv("OPS_ACCESS_TOKEN", token);

const opsRoot = join(import.meta.dirname, "..", "..", "..", "..");

/** The operator API's routes that read, each with what it is asked. */
const routes = {
  "api/v1/overview/route.ts": {
    route: await import("../../overview/route"),
    queries: ["?window=24h", "?window=1h"],
  },
  "api/v1/series/route.ts": {
    route: await import("../../series/route"),
    queries: ["?name=turn.delivered&window=24h&step=hour&by=market"],
  },
  "api/v1/spans/series/route.ts": {
    route: await import("../../spans/series/route"),
    queries: ["?name=tool.execute&window=24h&by=tool_name"],
  },
  "api/v1/spans/breakdown/route.ts": {
    route: await import("../../spans/breakdown/route"),
    queries: [
      "?name=tool.execute,subagent.run&by=tool_name,outcome&window=24h",
    ],
  },
  "api/v1/models/route.ts": {
    route: await import("../../models/route"),
    queries: ["?window=24h"],
  },
  "api/v1/tools/route.ts": {
    route: await import("../../tools/route"),
    queries: ["?window=24h"],
  },
  "api/v1/vendors/route.ts": {
    route: await import("../../vendors/route"),
    queries: ["?window=24h"],
  },
  // By work as the aggregate role, by person as the person role.
  "api/v1/cost/route.ts": {
    route: await import("../../cost/route"),
    queries: [
      "?by=work&window=7d",
      "?by=model&window=7d",
      "?by=user&window=7d",
    ],
  },
  "api/v1/traffic/route.ts": {
    route: await import("../../traffic/route"),
    queries: ["?window=24h"],
  },
  "api/v1/resources/route.ts": {
    route: await import("../../resources/route"),
    queries: ["?window=24h"],
  },
  "api/v1/slo/route.ts": {
    route: await import("../../slo/route"),
    queries: ["?window=24h"],
  },
  "api/v1/counters/route.ts": {
    route: await import("../../counters/route"),
    queries: ["?window=24h"],
  },
  "api/v1/alerts/route.ts": {
    route: await import("../../alerts/route"),
    queries: ["?window=7d"],
  },
  "api/v1/traces/route.ts": {
    route: await import("../../traces/route"),
    queries: [""],
  },
  "api/v1/kpis/route.ts": {
    route: await import("../../kpis/route"),
    queries: [""],
  },
  "api/v1/kpis/catalogue/route.ts": {
    route: await import("../../kpis/catalogue/route"),
    queries: [""],
  },
  "api/v1/cohorts/route.ts": {
    route: await import("../../cohorts/route"),
    queries: [""],
  },
  "api/v1/funnels/route.ts": {
    route: await import("../../funnels/route"),
    queries: ["?window=30d"],
  },
  "api/v1/economics/route.ts": {
    route: await import("../../economics/route"),
    queries: ["?month=2026-10&market=us"],
  },
  "api/v1/accounts/route.ts": {
    route: await import("../../accounts/route"),
    queries: [""],
  },
  "api/v1/meta/route.ts": {
    route: await import("../../meta/route"),
    queries: [""],
  },
  "api/v1/schema.json/route.ts": {
    route: await import("../../schema.json/route"),
    queries: [""],
  },
};

const accountRoute = await import("../../accounts/[alias]/route");
const inviteRoute = await import("../../accounts/by-invite/route");
const traceRoute = await import("../../traces/[id]/route");

const noProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};
const darkProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({ theme: "dark" }),
};

const costPage = await import("../../../../(console)/cost/page");
const sloPage = await import("../../../../(console)/slo/page");
const dashboardPage = await import("../../../../(console)/dashboard/page");

/** The console's pages that read as a role, each rendered as an operator's browser gets it. */
const pages = {
  "(console)/dashboard/page.tsx": [
    () => dashboardPage.default(noProps),
    () => dashboardPage.default(darkProps),
  ],
  "(console)/cost/page.tsx": [() => costPage.default(noProps)],
  "(console)/slo/page.tsx": [() => sloPage.default(noProps)],
} satisfies Readonly<
  Record<string, readonly (() => Promise<ReactElement> | ReactElement)[]>
>;

/** The one-record routes, read here with a record the fixture holds. */
const oneRecord = [
  "api/v1/accounts/[alias]/route.ts",
  "api/v1/accounts/by-invite/route.ts",
  "api/v1/traces/[id]/route.ts",
];

/** The live stream, read here by one tick of every topic. */
const streamed = ["api/v1/stream/route.ts", "api/v1/stream/_lib/poller.ts"];

/** A file under `app/ops`, outside the tests, that reads as one of the two roles. */
const readsAsARole =
  /\breadAs\(|\breadAnswer\(|\breader:\s*(?:\(|"aggregate"|"person")/u;

/** Every file under `app/ops` that reads as a role, as a path from it. */
function everyRoleReader() {
  return readdirSync(opsRoot, { recursive: true })
    .map(String)
    .filter((path) => /\.tsx?$/u.test(path))
    .filter((path) => !path.split("/").includes("_tests"))
    .filter((path) =>
      readsAsARole.test(readFileSync(join(opsRoot, path), "utf8"))
    )
    .toSorted();
}

/** Where a role is called from but nothing of the operator's own reads as it. */
const plumbing = {
  "(console)/_lib/answers.ts": "how a console page reads; its pages are above",
  "(console)/dashboard/_lib/read.ts": "the dashboard's read; its page is above",
  "api/v1/_lib/serve.ts": "how a route reads; its routes are above",
};

function asked(path: string) {
  return new Request(`https://example.com/ops/${path}`, {
    headers: { cookie: `ops_session=${holder.cookie ?? ""}` },
  });
}

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** What a running host's ledger holds beside a day of use: copies sent late and not yet sent. */
async function ledgerOfAHost(database: PgliteDatabase, dayStart: number) {
  const signed = (seq: number) => ({
    seq,
    at: new Date(dayStart + seq * hourMs),
    cell: "test-cell",
    prevHash: "0".repeat(64),
    merkleRoot: "1".repeat(64),
    chainsChanged: 1,
    rowsTotal: 10,
    keyId: "test-key",
    signature: "test-signature",
  });
  await database.insert(auditCheckpoints).values([signed(1), signed(2)]);
  // The first one's copy went out two hours after it was signed (OPH30); the second is not sent.
  await database.insert(auditCheckpointAnchors).values({
    checkpointSeq: 1,
    adapter: "server-disk",
    key: "checkpoints/test-cell/000000000001.json",
    anchoredAt: new Date(dayStart + 3 * hourMs),
  });
  // The newest verify failed, naming two errors (OPH3).
  const at = new Date(dayStart + 4 * hourMs);
  await database.insert(auditEvents).values({
    chainId: "test-verify-chain",
    seq: 1,
    prevHash: "0".repeat(64),
    rowHash: "2".repeat(64),
    at,
    type: "audit.verify_failed",
    tier: "R24",
    actorKind: "system",
    rule: "chain_broken.head_mismatch",
    reasonCode: "chain_broken",
    expiresAt: new Date(at.getTime() + 25 * 30 * 24 * hourMs),
  });
}

/** One tick of the live stream, every topic, for the cell and one market. */
async function tickTheStream(now: number) {
  const { streamPoller } = await import("../_lib/poller");
  const { streamTopics } = await import("../../answers/views");
  const poller = streamPoller();
  const sent: string[] = [];
  const leave: (() => void)[] = [];
  for (const market of [mainMarket, undefined]) {
    const subscriber: StreamSubscriber = {
      sitting: { id: "s".repeat(32), expiresAt: now + 30 * 60_000 },
      cookie: mintOperatorSession(now)?.value ?? "",
      topics: new Set(streamTopics),
      market,
      send(frame) {
        sent.push(frame);
      },
      close() {
        /* nothing to close */
      },
    };
    leave.push(poller.add(subscriber));
  }
  await poller.tick(now);
  for (const done of leave) done();
  return sent.filter((frame) => frame.startsWith("event: tick")).length;
}

/** Everything read as a role at one minute: each route's status and each page's markup. */
async function readEverything(database: PgliteDatabase, now: number) {
  holder.cookie = mintOperatorSession(now)?.value;
  const statuses: string[] = [];
  for (const [file, { route, queries }] of Object.entries(routes)) {
    const path = file.replace(/\/route\.ts$/u, "");
    for (const query of queries) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One route after the other.
      const response = await route.GET(asked(`${path}${query}`));
      statuses.push(`${path}${query} ${String(response.status)}`);
    }
  }
  // A founder's own channel, whose card opens (D2), found by its alias in this sitting.
  await database.insert(usageAccounts).values({
    identityRef: "f".repeat(32),
    personRef: "e".repeat(32),
    market: mainMarket,
    channel: "telegram",
    population: "founder",
    signedUpAt: new Date(now - 2 * dayMs),
    signupDay: new Date(now - 2 * dayMs).toISOString().slice(0, 10),
  });
  const listed = await routes["api/v1/accounts/route.ts"].route.GET(
    asked("api/v1/accounts?population=founder")
  );
  const listedText = await listed.text();
  const alias = /"alias":"(p[a-z2-9]{9})"/u.exec(listedText)?.[1];
  const card = await accountRoute.GET(asked(`api/v1/accounts/${alias ?? ""}`), {
    params: Promise.resolve({ alias: alias ?? "" }),
  });
  statuses.push(`accounts/{alias} ${String(card.status)}`);
  // An invite nobody took up: read as the person role, and a card that says so.
  const invite = await inviteRoute.GET(
    asked(`api/v1/accounts/by-invite?invite=${crypto.randomUUID()}`)
  );
  statuses.push(`accounts/by-invite ${String(invite.status)}`);
  const [span] = await database
    .select({ traceId: telemetrySpans.traceId })
    .from(telemetrySpans)
    .where(sql`${telemetrySpans.name} = 'turn'`)
    .limit(1);
  const trace = await traceRoute.GET(
    asked(`api/v1/traces/${span?.traceId ?? ""}`),
    { params: Promise.resolve({ id: span?.traceId ?? "" }) }
  );
  statuses.push(`traces/{id} ${String(trace.status)}`);
  const pagesRead: string[] = [];
  for (const [file, renders] of Object.entries(pages)) {
    for (const render of renders) {
      // A page that throws answers 500; every refusal is said below, in Postgres's words.
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other.
        const markup = renderToStaticMarkup(await render());
        pagesRead.push(`${file} ${String(markup.length > 0)}`);
      } catch {
        pagesRead.push(`${file} threw`);
      }
    }
  }
  const ticks = await tickTheStream(now);
  return { statuses, pagesRead, ticks, alias, traceId: span?.traceId };
}

afterAll(() => {
  vi.useRealTimers();
});

describe("every read as an operator role (OV21, OPH52)", () => {
  it("covers every file under app/ops that reads as a role", () => {
    const covered = new Set([
      ...Object.keys(routes),
      ...Object.keys(pages),
      ...oneRecord,
      ...streamed,
      ...Object.keys(plumbing),
    ]);
    const readers = everyRoleReader();
    // The scan finds what it is about, so an empty answer below means something.
    expect(readers).toContain("(console)/dashboard/_lib/read.ts");
    expect(readers).toContain("api/v1/overview/route.ts");
    expect(readers.filter((path) => !covered.has(path))).toEqual([]);
  });

  it("goes through as the role's own grants, on what a running host holds", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await applyTreeSchema(pglite, database);
    for (const statement of opsRoleStatements()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The migration's statements, in order.
      await pglite.exec(statement);
    }
    await database.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
    await database.execute(
      sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
    );
    holder.db = database;
    holder.refused = [];
    holder.readers = new Set();
    const fixture = buildFixture({
      testers: 6,
      cells: 12,
      seed: 6_52,
      rate: 3,
    });
    await ledgerOfAHost(database, fixture.dayStart);
    vi.useFakeTimers({ toFake: ["Date"] });
    let read: Awaited<ReturnType<typeof readEverything>> | undefined;
    try {
      await playFixture(database, fixture, async (now, hour) => {
        if (hour !== 23) return;
        vi.setSystemTime(now);
        read = await readEverything(database, now);
      });
    } finally {
      vi.useRealTimers();
      await pglite.close();
    }
    // Postgres's own words for every read a role was refused: none.
    expect(holder.refused).toEqual([]);
    expect([...holder.readers].toSorted()).toEqual(["aggregate", "person"]);
    // Every route answered, an invite nobody took up included (a card that says so).
    expect(read?.statuses.filter((line) => !line.endsWith(" 200"))).toEqual([]);
    expect(read?.pagesRead.filter((line) => !line.endsWith(" true"))).toEqual(
      []
    );
    // Two streams, each sent its tick; a card and a trace were there to open.
    expect(read?.ticks).toBe(2);
    expect(read?.alias).toBeDefined();
    expect(read?.traceId).toBeDefined();
  }, 600_000);
});
