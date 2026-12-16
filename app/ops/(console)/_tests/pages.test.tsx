/**
 * Every console page, rendered with what it really reads, on real SQL, with a person's words
 * planted in the columns it shows. `scripts/e2e-ops.ts` does this through a real server with a
 * real turn in the database, and scans the framework's payload too. This one runs with the
 * rest of the tests, so a page that starts showing a column does not wait for that.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { rolloutLines } from "@core/compliance/report";
import { auditEvents, costLedger, deliveredMessages } from "@db/schema/audit";
import { costDaily } from "@db/schema/costs";
import { telemetrySpans } from "@db/schema/audit";
import { complianceIncidents } from "@db/schema/compliance";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import { rightsRequests } from "@db/schema/rights";
import { promptActive, promptAudit, promptVersions } from "@db/schema/registry";
import { chatFeedback, feedbackMarks } from "@db/schema/feedback";
import { mintFounderAccess } from "@shared/identity/founder-access";
import {
  mintOperatorSession,
  readOperatorSession,
} from "@shared/identity/operator-access";
import { testHandling } from "@tests/helpers/control-plane";

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface HoistedWiring {
  cookie?: string;
  /** A founder signed in to the sitting for changes (PRG117). */
  founder?: string;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_session" && state.cookie !== undefined
          ? { value: state.cookie }
          : name === "ops_founder" && state.founder !== undefined
            ? { value: state.founder }
            : undefined,
    }),
}));

// The cost and service-level pages read through the operator API's answers (F29, OPS3-7), as
// its login roles; here both roles are this one database.
vi.mock("@app/ops/_lib/pool", () => ({
  readAs: async <T,>(
    _reader: string,
    read: (database: typeof testDb) => Promise<T>
  ) => read(testDb),
}));

const { readRunningPlane } = await import("@app/_lib/running-plane");
const { default: OverviewPage } = await import("../page");
const { default: MarketsPage } = await import("../markets/(list)/page");
const { default: MarketPage } = await import("../markets/[id]/page");
const { default: AdaptersPage } = await import("../adapters/(list)/page");
const { default: AdapterPage } = await import("../adapters/[id]/page");
const { default: DecisionsPage } = await import("../decisions/page");
const { default: AuditPage } = await import("../audit/page");
const { default: TracesPage } = await import("../traces/(search)/page");
const { default: TracePage } = await import("../traces/[id]/page");
const { default: SloPage } = await import("../slo/page");
const { default: PortalPage } = await import("../portal/page");
const { default: CostPage } = await import("../cost/page");
const { default: IncidentsPage } = await import("../incidents/page");
const { default: RightsPage } = await import("../rights/page");
const { default: PromptsPage } = await import("../prompts/(list)/page");
const { default: PromptPage } = await import("../prompts/[...id]/page");
const { default: FeedbackPage } = await import("../feedback/page");
const { default: WaitlistPage } = await import("../waitlist/page");

const token = "operator-token-for-a-test-0123456789";
/** The server's own sign-in secret, which a founder's say takes as well as the token (PRG125). */
const serverSecret = "a-server-sign-in-secret-for-a-test-0123456789";
const planted = "a sentence somebody wrote to the agent";
/** One word in a name off the closed list. It reads as a code, so only the list can stop it. */
const plantedWord = "PLANTEDONEWORD";
const traceId = "e".repeat(32);
/** Words a person approved for our team, which `/ops/feedback` is there to show. */
const approvedNote =
  "The calendar never shows my meetings when I ask for today.";
/** A limit's mark, which no page may show. */
const markKey = "f".repeat(64);

const noParams = { params: Promise.resolve({}) };
const noQuery = { searchParams: Promise.resolve({}) };

/** What the agent's server would answer, for one made-up adapter. */
const records = {
  policyVersion: "v1",
  adapters: [
    {
      id: "fake-vendor",
      port: "search",
      status: "built",
      devOnly: false,
      family: null,
      requiredEnv: ["FAKE_KEY"],
      optionalEnv: [],
      available: false,
      missingEnv: ["FAKE_KEY"],
      killed: true,
      listedBy: 3,
      handling: {
        requiredAttestations: [],
        ...testHandling("fake-vendor", "search"),
      },
      declarationIssues: [],
    },
  ],
};

const pages: readonly (readonly [
  string,
  string,
  () => Promise<ReactElement> | ReactElement,
  string,
])[] = [
  ["overview", "ops.overview", () => OverviewPage(), "Open rights requests"],
  [
    "markets",
    "ops.markets",
    () => MarketsPage({ ...noParams, ...noQuery }),
    "What blocks the next status",
  ],
  [
    "one market",
    "ops.market",
    () => MarketPage({ params: Promise.resolve({ id: "us" }), ...noQuery }),
    "us-tcpa",
  ],
  ["adapters", "ops.adapters", () => AdaptersPage(), "fake-vendor"],
  [
    "one adapter",
    "ops.adapter",
    () =>
      AdapterPage({
        params: Promise.resolve({ id: "fake-vendor" }),
        ...noQuery,
      }),
    "Vendor Inc",
  ],
  [
    "decisions",
    "ops.decisions",
    () => DecisionsPage({ ...noParams, ...noQuery }),
    "not a code",
  ],
  [
    "the audit ledger",
    "ops.audit",
    () => AuditPage({ ...noParams, ...noQuery }),
    // Its filter offers every type on every page, so only a reason shows a row was read.
    "ops.audit",
  ],
  [
    "traces",
    "ops.traces",
    () => TracesPage({ ...noParams, ...noQuery }),
    traceId,
  ],
  [
    "one trace",
    "ops.trace",
    () => TracePage({ params: Promise.resolve({ id: traceId }), ...noQuery }),
    "not a code",
  ],
  [
    "service levels",
    "ops.slo",
    () => SloPage({ ...noParams, ...noQuery }),
    "Tool-free reply",
  ],
  [
    "the sign-up funnel",
    "ops.portal",
    () => PortalPage({ ...noParams, ...noQuery }),
    "Of the step before",
  ],
  // Its groups come from `cost_daily`, whose every column the database holds to a code (XE15), so
  // a planted value never reaches it: the page says what it counts, and nothing planted.
  [
    "cost",
    "ops.cost",
    () => CostPage({ ...noParams, ...noQuery }),
    "Spend per market",
  ],
  ["incidents", "ops.incidents", () => IncidentsPage(), "Held back"],
  // It has to be the law's deadline that is counted down, and not our own target beside it.
  ["rights", "ops.rights", () => RightsPage(), ">5 days over<"],
  // The registry's pages show product words, never anyone's: a version whose words do not match
  // its digest, as one written behind the commands' back would not, is not shown (batch 0).
  ["prompts", "ops.prompts", () => PromptsPage(), "question/signs-as-them"],
  [
    "one prompt",
    "ops.prompt",
    () =>
      PromptPage({
        params: Promise.resolve({ id: ["question", "signs-as-them"] }),
        ...noQuery,
      }),
    "will sign and send under their own name",
  ],
  // The one page that shows a person's words, and only the words they said yes to sending us
  // (FBK12): a note, its area's count for its day, and never a mark the limits keep.
  [
    "feedback from the chat",
    "ops.feedback",
    () => FeedbackPage({ ...noParams, ...noQuery }),
    approvedNote,
  ],
  // The landing site's list (WLM33): an empty list here; its rows are held in its own test.
  [
    "waitlist",
    "ops.waitlist",
    () => WaitlistPage({ ...noParams, ...noQuery }),
    "Nobody here.",
  ],
];

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  vi.stubEnv("BETTER_AUTH_SECRET", serverSecret);
  state.cookie = mintOperatorSession(Date.now())?.value;
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(records)));
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  await testDb.insert(controlPlaneDecisions).values({
    market: planted,
    port: planted,
    adapter: planted,
    rule: planted,
    policyVersion: planted,
    outcome: "deny",
    reason: planted,
    traceId,
  });
  await testDb.insert(telemetrySpans).values({
    traceId,
    spanId: "1234567890abcdef",
    name: "turn",
    startedAt: new Date(now),
    durationMs: 1,
    outcome: planted,
    // A sentence cannot get into a span's attributes now: the database refuses one (IN14, the
    // test at the end). The span still carries a key off the closed list, which no page shows.
    attributes: { market: "us", not_on_the_list: plantedWord },
  });
  await testDb.insert(deliveredMessages).values({
    traceId,
    channel: planted,
    adapter: planted,
    providerMessageId: planted,
    outcome: "native",
    kind: "reply",
  });
  await testDb.insert(deliveredMessages).values({
    traceId,
    channel: "imessage",
    adapter: "linq",
    providerMessageId: "message-from-a-provider",
    outcome: "native",
    kind: "reply",
  });
  // A note and a person's day mark keep the UTC day, never the time (FBK18): the database holds both.
  const today = Math.floor(now / day) * day;
  await testDb.insert(chatFeedback).values({
    words: approvedNote,
    area: "calendar",
    release: "v0.33.13",
    market: "us",
    channel: "telegram",
    createdAt: new Date(today),
    expiresAt: new Date(today + 180 * day),
  });
  await testDb.insert(feedbackMarks).values({
    kind: "stored",
    key: markKey,
    day: new Date(now).toISOString().slice(0, 10),
    lastAt: new Date(today),
  });
  await testDb.insert(promptVersions).values({
    artifactId: "question/signs-as-them",
    version: 2,
    body: planted,
    slots: {},
    promise: [],
    class: "tunable",
    digest: "pa-0000000000000000",
    seedVersion: 1,
    seedDigest: "pa-0000000000000000",
    proposedBy: planted,
    reason: planted,
  });
  await testDb.insert(costLedger).values({
    at: new Date(now),
    market: planted,
    port: "llm",
    adapter: planted,
    kind: "model",
    costMicros: 1,
  });

  await testDb.insert(complianceIncidents).values({
    markets: ["us"],
    noticedAt: new Date(now - day),
    summary: `From someone at planted@example.com: ${planted}`,
    openedBy: "someone",
  });
  await testDb.insert(rightsRequests).values({
    kind: "erase",
    status: "asked",
    subjectHash: planted,
    userId: planted,
    workspaceId: planted,
    channel: "imessage",
    market: "us",
    providerConversationId: planted,
    deliveryHint: planted,
    openedAt: new Date(now - 33 * day),
    dueAt: new Date(now - 5 * day - 1000),
    dueWords: "30 calendar days",
    dueSource: "ca-pipeda/access-30-days",
    targetAt: new Date(now - 20 * day),
    keepUntil: new Date(now + day),
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
  await pglite.close();
});

describe("the day's cost sums the cost page reads", () => {
  it("refuse a planted market, so the page's groups can never show one (XE15)", async () => {
    let refusedBy = "";
    try {
      await testDb.insert(costDaily).values({
        day: new Date().toISOString().slice(0, 10),
        market: planted,
        population: "tester",
        work: "turn.chat",
        port: "llm",
        adapter: "openai",
        kind: "model",
        model: "none",
        route: "none",
        attempt: "none",
      });
    } catch (error) {
      refusedBy = error instanceof Error ? String(error.cause) : "";
    }
    expect(refusedBy).toContain("cost_daily_market_code_check");
  });
});

describe.each(pages)("the %s page", (_name, reason, open, expected) => {
  it("shows what it is for, and none of what was planted", async () => {
    const html = renderToStaticMarkup(await open());
    expect(html).toContain(expected);
    expect(html).not.toContain(planted);
    expect(html).not.toContain(plantedWord);
    expect(html).not.toContain("planted@example.com");
    expect(html).not.toContain(markKey);
  });

  it("leaves one row on the ledger each time", async () => {
    const seen = async () =>
      testDb
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(eq(auditEvents.reasonCode, reason));
    const before = await seen();
    renderToStaticMarkup(await open());
    expect(await seen()).toHaveLength(before.length + 1);
  });
});

/** What the framework was told to do instead of showing a page. */
async function digestOf(page: Promise<unknown>) {
  const thrown = await page.then(
    () => undefined,
    (cause: unknown) => cause
  );
  return z.object({ digest: z.string() }).parse(thrown).digest;
}

describe("the feedback from the chat page (FBK18)", () => {
  it("shows the day a note came in, and no time to join it on", async () => {
    const html = renderToStaticMarkup(
      await FeedbackPage({ ...noParams, ...noQuery })
    );
    const today = new Date().toISOString().slice(0, 10);
    expect(html).toMatch(
      new RegExp(`datetime="${today}">${today}</time>`, "iu")
    );
    expect(html).not.toContain(`${today} 00:00:00 UTC`);
    expect(html).not.toContain(`${today}T00:00`);
  });
});

describe("the overview", () => {
  it("does not count a development market as serving anyone, as nobody can reach one", async () => {
    const world = await readRunningPlane(Date.now());
    const lines = rolloutLines(world);
    const dev = lines.filter(
      ({ market }) => world.plane.markets[market]?.devOnly
    );
    expect(dev.map(({ standing }) => standing)).toContain("live");
    const live = lines.filter(({ standing }) => standing === "live");
    const html = renderToStaticMarkup(await OverviewPage());
    expect(html).toContain(`${String(live.length - dev.length)} live,`);
  });
});

describe("finding a trace from what someone has", () => {
  const search = (reference: string) =>
    TracesPage({ ...noParams, searchParams: Promise.resolve({ reference }) });
  const toTheTrace = `/ops/traces/${traceId}`;

  it("goes there from a provider's message id", async () => {
    expect(await digestOf(search("message-from-a-provider"))).toContain(
      toTheTrace
    );
  });

  it("goes there from its own id", async () => {
    expect(await digestOf(search(traceId))).toContain(toTheTrace);
  });

  it("says so when nothing is on record", async () => {
    const html = renderToStaticMarkup(await search("nothing-like-it"));
    expect(html).toContain("Nothing is on record");
  });
});

// The registry's changes (the registry design's D1, step 2; PRG117): a founder's sign-in, then the
// forms, each posting to the one route that takes them with a token drawn for it.
describe("an artifact's changes", () => {
  const open = (query: Record<string, string> = {}) =>
    PromptPage({
      params: Promise.resolve({ id: ["question", "signs-as-them"] }),
      searchParams: Promise.resolve(query),
    });

  it("asks for a founder's sign-in first, from this sitting, and offers no change", async () => {
    const html = renderToStaticMarkup(await open());
    expect(html).toContain('action="/account/ops/signin"');
    expect(html).toMatch(/name="ticket" value="t1\.\d+\.[a-f0-9]{32}\./u);
    expect(html).toContain('name="back" value="question/signs-as-them"');
    expect(html).not.toContain('action="/ops/prompts/change/');
    const waiting = renderToStaticMarkup(await open({ founder: "code" }));
    expect(waiting).toContain('action="/account/ops/code"');
    expect(waiting).toContain("a six-digit code is on its way");
    // A state the agent never sends says nothing.
    const made = renderToStaticMarkup(await open({ founder: "made-up" }));
    expect(made).toContain('action="/account/ops/signin"');
    expect(made).not.toContain("made-up");
  });

  it("offers no founder's sign-in on a server without its own sign-in secret, and says why (PRG125)", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", undefined);
    try {
      const html = renderToStaticMarkup(await open());
      expect(html).not.toContain('action="/account/ops/signin"');
      expect(html).not.toContain('name="ticket"');
      expect(html).not.toContain('action="/ops/prompts/change/');
      expect(html).toContain("no sign-in secret of its own");
      expect(html).toContain("pnpm ctl prompt propose");
    } finally {
      vi.stubEnv("BETTER_AUTH_SECRET", serverSecret);
    }
  });

  it("offers a signed-in founder the changes, each with its own token, and no kill", async () => {
    const now = Date.now();
    const sitting = readOperatorSession(state.cookie, now);
    if (!sitting) throw new Error("The sitting should be open.");
    state.founder = mintFounderAccess({
      sitting,
      founder: "0123456789abcdef",
      now,
    })?.value;
    try {
      const html = renderToStaticMarkup(await open());
      expect(html).toContain(
        'action="/ops/prompts/change/question/signs-as-them"'
      );
      for (const change of ["propose", "rollback"]) {
        expect(html).toContain(`name="intent" value="${change}"`);
      }
      expect(html).not.toContain('value="kill"');
      expect(html).toMatch(/name="csrf" value="[A-Za-z0-9_-]{43}"/u);
      expect(html).toMatch(/name="seen" value="sv-[0-9a-f]{16}"/u);
      expect(html).toContain("founder:0123456789abcdef");
      expect(html).not.toContain('action="/account/ops/signin"');
      expect(html).not.toContain(planted);
    } finally {
      state.founder = undefined;
    }
  });

  it("draws its forms under a label that moves with every change on record, so a kill made again is not the kill it saw (PRG127)", async () => {
    const artifactId = "question/signs-as-them";
    const marker = "A change made while the page was open";
    const now = Date.now();
    const sitting = readOperatorSession(state.cookie, now);
    if (!sitting) throw new Error("The sitting should be open.");
    state.founder = mintFounderAccess({
      sitting,
      founder: "0123456789abcdef",
      now,
    })?.value;
    const seenOnPage = async () =>
      /name="seen" value="(sv-[0-9a-f]{16})"/u.exec(
        renderToStaticMarkup(await open())
      )?.[1];
    /** One change to what serves everywhere, as `setPromptActive` writes it: its row and its audit row. */
    const serve = async (
      action: "activated" | "killed",
      row: {
        readonly mode: "seed" | "version";
        readonly version: number | null;
        readonly killed: boolean;
      }
    ) => {
      await testDb
        .insert(promptActive)
        .values({
          artifactId,
          scope: "all",
          updatedBy: "dhruv",
          reason: marker,
          ...row,
        })
        .onConflictDoUpdate({
          target: [promptActive.artifactId, promptActive.scope],
          set: row,
        });
      await testDb.insert(promptAudit).values({
        actor: "dhruv",
        action,
        artifactId,
        version: row.version,
        scope: "all",
        reason: marker,
      });
    };
    const killed = { mode: "seed", version: null, killed: true } as const;
    try {
      await serve("killed", killed);
      const drawn = await seenOnPage();
      expect(drawn).toMatch(/^sv-[0-9a-f]{16}$/u);
      // Drawn again with nothing changed, it carries the same label.
      expect(await seenOnPage()).toBe(drawn);
      // Lifted, then killed again: its rows read as they did, and its label does not.
      await serve("activated", { mode: "version", version: 2, killed: false });
      await serve("killed", killed);
      expect(await seenOnPage()).not.toBe(drawn);
    } finally {
      state.founder = undefined;
      await testDb
        .delete(promptActive)
        .where(eq(promptActive.artifactId, artifactId));
      await testDb.delete(promptAudit).where(eq(promptAudit.reason, marker));
    }
  });
});

describe("an address that names no artifact", () => {
  it("is no page, and leaves no row", async () => {
    const reads = async () =>
      testDb
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(eq(auditEvents.reasonCode, "ops.prompt"));
    const before = await reads();
    expect(
      await digestOf(
        PromptPage({
          params: Promise.resolve({ id: ["question", "nothing-here"] }),
          ...noQuery,
        })
      )
    ).toContain("404");
    expect(await reads()).toHaveLength(before.length);
  });
});

describe("an address that is no trace id", () => {
  it("is no page, and leaves no row, so an address cannot write what it likes to the ledger", async () => {
    const reads = async () =>
      testDb
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(eq(auditEvents.type, "operator.trace_read"));
    const before = await reads();
    expect(
      await digestOf(
        TracePage({
          params: Promise.resolve({ id: "not-a-trace" }),
          ...noQuery,
        })
      )
    ).toContain("404");
    expect(await reads()).toHaveLength(before.length);
  });
});

describe("what a page says when it cannot read", () => {
  it("shows no page, and does not read anything, with no row on the ledger", async () => {
    await testDb.execute(sql`ALTER TABLE audit_chain_heads RENAME TO away`);
    try {
      await expect(DecisionsPage({ ...noParams, ...noQuery })).rejects.toThrow(
        /audit_chain_heads/u
      );
    } finally {
      await testDb.execute(sql`ALTER TABLE away RENAME TO audit_chain_heads`);
    }
  });

  it("says the agent's server did not answer, and keeps the rest of the console up", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(null, { status: 503 }))
    );
    const html = renderToStaticMarkup(await AdaptersPage());
    expect(html).toContain("did not answer");
    expect(html).not.toContain("fake-vendor");
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(records)));
  });
});

describe("a span's attributes", () => {
  // Before any page reads one, a sentence cannot get in: the database refuses it (IN14).
  it("refuse a sentence at the database, so no page could show one", async () => {
    await expect(
      testDb.insert(telemetrySpans).values({
        traceId,
        spanId: "0".repeat(16),
        name: "turn",
        startedAt: new Date(),
        durationMs: 1,
        outcome: "ok",
        attributes: { market: planted },
      })
    ).rejects.toMatchObject({
      cause: { constraint: "telemetry_spans_attributes_code_check" },
    });
  });
});

/** A checkpoint row as the overview reads it: its number, time and cell, the rest filler. */
const signedCheckpoint = (seq: number) => ({
  seq,
  version: 2,
  at: new Date(Date.parse("2026-11-23T10:07:00.000Z") + seq * 3_600_000),
  cell: seq === 1 ? "us-1" : "au-1",
  prevHash: "0".repeat(64),
  merkleRoot: "0".repeat(64),
  chainsChanged: 0,
  rowsTotal: 0,
  keyId: "a-key",
  signature: "a-signature",
});

// The founders' cell for a week (decisions OPH3, OPH4): the overview said "Last verify: failed"
// and nothing more, while two errors stood and nothing outside the host held a checkpoint.
describe("the ledger on the overview", () => {
  it("names every error the newest verify found, and says since when nothing outside holds a copy", async () => {
    const { readAuditKeyring } = await import("@db/services/audit/keys");
    const { appendAuditEvent } = await import("@db/services/audit/ledger");
    const { auditCheckpointAnchors, auditCheckpoints } =
      await import("@db/schema/audit");
    const { keyring } = readAuditKeyring(() => undefined, false);
    await testDb
      .insert(auditCheckpoints)
      .values([signedCheckpoint(1), signedCheckpoint(2), signedCheckpoint(3)]);
    await testDb.insert(auditCheckpointAnchors).values({
      checkpointSeq: 1,
      adapter: "local-file",
      key: "checkpoints/us-1/000000000001.json",
    });
    await appendAuditEvent(
      testDb,
      {
        type: "audit.verify_failed",
        actor: { kind: "system" },
        reasonCode: "checkpoint_cell_changed",
        rule: "checkpoint_cell_changed.anchor_unavailable",
      },
      { keyring, now: Date.now }
    );
    const html = renderToStaticMarkup(await OverviewPage());
    expect(html).toContain(", on checkpoint_cell_changed, anchor_unavailable");
    expect(html).toContain(
      "No copy outside the database: checkpoints 2 to 3 (2) have none, since"
    );
    expect(html).toContain("2026-11-23 12:07");
    expect(html).toContain(
      "The last copy sent was checkpoint 1, to local-file"
    );
    // A development folder is no store on this server's disk, so nothing says it is.
    expect(html).not.toContain("kept on this server");
    // Its copy went today, days after it was signed, and its row says so.
    expect(html).toContain(
      "Sent late: checkpoint 1&#x27;s copy went more than an hour"
    );
  });

  // No paid bucket (the founder, 2026-11-30; OPH28, OPH29): every copy is on this server's disk.
  it("says the copies are on this server with no copy off it, as a note and not an error", async () => {
    const { auditCheckpointAnchors } = await import("@db/schema/audit");
    await testDb.insert(auditCheckpointAnchors).values([
      {
        checkpointSeq: 2,
        adapter: "server-disk",
        key: "checkpoints/au-1/000000000002.json",
      },
      {
        checkpointSeq: 3,
        adapter: "server-disk",
        key: "checkpoints/au-1/000000000003.json",
      },
    ]);
    const html = renderToStaticMarkup(await OverviewPage());
    expect(html).not.toContain("No copy outside the database");
    const note =
      "Checkpoint copies are kept on this server, outside the database; no copy off the server. They show a change to or a loss of the ledger inside the database, not the loss of this server or a change by someone with root on it.";
    expect(html.replaceAll(/\s+/gu, " ")).toContain(note);
    const paragraph = /<p class="([^"]*)">Checkpoint copies are kept/u.exec(
      html
    );
    expect(paragraph?.[1]).toContain("text-muted-foreground");
    expect(paragraph?.[1]).not.toContain("text-destructive");
    expect(html.replaceAll(/\s+/gu, " ")).toContain(
      "Sent late: the copies of 3 checkpoints between 1 and 3 went more than an hour after each was signed"
    );
  });
});
