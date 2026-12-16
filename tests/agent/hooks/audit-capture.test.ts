/**
 * The capture hook, with the framework's own fold and the real ledger over real SQL: what a
 * finished tool leaves depends on the `tools` table, and nothing the tool says for itself. It
 * reads what a model wrote, so a planted word goes into every input here, and every table
 * this writes to is searched for it afterwards.
 */
import { inspect } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Fact } from "eve/events";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { JsonObject } from "@core/control-plane/types";
import { auditEvents, telemetryPoints, telemetrySpans } from "@db/schema/audit";
import { readAuditKeyring, rotatingRef } from "@db/services/audit/keys";
import {
  appendAuditEvent,
  readSubjectDetails,
} from "@db/services/audit/ledger";
import { writeMetricPoints, writeSpans } from "@db/services/telemetry";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { readEverySignoff } from "@tests/helpers/compliance";
import { hookContextFor } from "@tests/helpers/hook-context";
import { toolContextFor } from "@tests/helpers/tool-context";
import { viewOf } from "@tests/helpers/session-view";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const { keyring } = readAuditKeyring(() => undefined, false);
const subject = "a".repeat(32);
const traceId = "b".repeat(32);
const planted = "PLANTED-TOOL-INPUT-ZETA";

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
  /** What the usage meter was handed (OV8): a type and a code, never anything anyone wrote. */
  usage: {
    readonly event: { readonly type: string; readonly outcome?: string };
  }[];
}

const state = vi.hoisted((): HoistedWiring => ({ usage: [] }));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
  usageMeter: {
    note(note: HoistedWiring["usage"][number]) {
      state.usage.push(note);
    },
    flush: () => Promise.resolve(),
  },
}));

const { captureHook } = await import("@agent/lib/audit/capture");
const { confirmCommitment } = await import("@agent/tools/commitment");
const hook = captureHook();
const logged: string[] = [];

function compose(ledgerDown = false) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    readSignoffs: readEverySignoff,
    now: Date.now,
    readEnv: () => undefined,
    onObservabilityError: (line) => logged.push(line),
    ledgerWriter: {
      append: async (event) => {
        if (ledgerDown) throw new Error("The ledger is down.");
        await appendAuditEvent(testDb, event, { keyring, now: Date.now });
      },
      traceRef: (kind, value) =>
        keyring ? rotatingRef(keyring, kind, value, Date.now()) : undefined,
    },
    telemetrySink: {
      writeSpans: (spans) => writeSpans(testDb, spans),
      writeMetrics: (points) => writeMetricPoints(testDb, points),
    },
  });
}

const auth = messagingAuth({
  userId: "user-1",
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "us",
  route: "work",
  turnKey: "turn-1",
  inboundId: 7n,
  subjectHash: subject,
  traceId,
});

const scope = { runId: "run-1", turnId: "turn-1" };
const startedAt = "2026-11-05T10:00:00.000Z";
const settledAt = new Date("2026-11-05T10:00:03.000Z");

function requested(
  name: string,
  callId = "call-1",
  kind: "tool" | "agent" = "tool"
): Fact {
  return {
    type: "call.requested",
    data: {
      callId,
      capability: { kind, name },
      input: { text: planted },
      owner: { runId: "run-1" },
    },
    scope,
  };
}

function settledCall(
  outcome: "completed" | "failed" | "rejected",
  callId = "call-1",
  output: JsonObject = { text: planted }
): Extract<Fact, { type: "call.settled" }> {
  return {
    type: "call.settled",
    data: { callId, outcome, output },
    scope,
  };
}

function contextOf(facts: readonly Fact[], withAuth = true) {
  return hookContextFor({
    now: settledAt,
    auth: { current: withAuth ? auth : null, initiator: null },
    view: viewOf(
      facts.map((fact) => [fact]),
      startedAt
    ),
  });
}

async function runCall(
  name: string,
  outcome: "completed" | "failed" | "rejected" = "completed",
  callId = "call-1",
  output?: JsonObject
) {
  const settled = settledCall(outcome, callId, output);
  await hook.events["call.settled"]?.(
    settled,
    contextOf([
      requested(name, callId),
      { type: "call.started", data: { callId, taskId: "task-1" }, scope },
      settled,
    ])
  );
  await settledHook();
}

async function settledHook() {
  // The rows are written behind the framework, on purpose, so give them their turn.
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  await state.composition?.flushObservability();
}

const rows = () => testDb.select().from(auditEvents);

/** What a calendar write answers: the event it made, with its guests and its organiser. */
const eventMade = (attendees: string[]) => ({
  created: true,
  event: {
    id: "event-1",
    summary: "Prep for Series A call",
    attendees,
    organizer: "asha@example.com",
  },
});
const spans = () => testDb.select().from(telemetrySpans);

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
});

beforeEach(async () => {
  logged.length = 0;
  state.usage.length = 0;
  state.composition = compose();
  await pglite.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, telemetry_spans, telemetry_points CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await pglite.close();
});

describe("a tool that finished", () => {
  it("is a span on the turn's trace, with what it was and none of what it said", async () => {
    await runCall("web_search");
    const [span] = await spans();
    expect(span).toMatchObject({
      traceId,
      name: "tool.execute",
      outcome: "ok",
      durationMs: 3000,
    });
    expect(span?.attributes).toMatchObject({
      tool_name: "web_search",
      tool_call_id: "call-1",
      effect_class: "read",
      market: "us",
      channel: "telegram",
      turn_key: "turn-1",
    });
    expect(inspect(await spans(), { depth: null })).not.toContain(planted);
    expect(inspect(await rows(), { depth: null })).not.toContain(planted);
  });

  it("is not on the ledger just for having read the open web", async () => {
    await runCall("web_search");
    expect(await rows()).toEqual([]);
  });

  it("names how it ended", async () => {
    await runCall("web_search", "rejected", "call-rejected");
    await runCall("web_search", "failed", "call-failed");
    const ended = await spans();
    expect(
      Object.fromEntries(
        ended.map((span) => [span.attributes.tool_call_id, span.outcome])
      )
    ).toEqual({ "call-rejected": "denied", "call-failed": "failed" });
    expect(
      ended
        .map((span) => String(span.errorTag))
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["failed", "rejected"]);
  });

  it("from a turn that is not on messaging leaves nothing", async () => {
    const settled = settledCall("completed");
    await hook.events["call.settled"]?.(
      settled,
      contextOf([requested("web_search"), settled], false)
    );
    await settledHook();
    expect(await spans()).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("a worker's call is a subagent's span, not a tool's", async () => {
    const settled = settledCall("completed");
    await hook.events["call.settled"]?.(
      settled,
      contextOf([requested("browser-agent", "call-1", "agent"), settled])
    );
    await settledHook();
    const [span] = await spans();
    expect(span?.name).toBe("subagent.run");
  });

  it.each([
    ["personal_info__update", "memory.write"],
    ["workstreams__save", "memory.write"],
    ["workstreams__forget", "memory.write"],
    ["workstreams__find", "memory.search"],
    ["workstreams__read", "memory.search"],
    ["fill_from_vault", "vault.fill"],
    ["manage_browsers", "browser.session"],
  ])("%s has a span of its own, %s, under its tool's", async (tool, name) => {
    await runCall(tool);
    const all = await spans();
    const own = all.find((span) => span.name === name);
    const parent = all.find((span) => span.name === "tool.execute");
    expect(own?.parentSpanId).toBe(parent?.spanId);
    expect(own?.attributes.tool_name).toBe(tool);
  });

  it("a tool with nothing more to say has only the one span", async () => {
    await runCall("web_search");
    expect((await spans()).map((span) => span.name)).toEqual(["tool.execute"]);
  });

  it("the same id every time, so the model call that asked for it can find it", async () => {
    await runCall("web_search");
    const [span] = await spans();
    const { toolSpanId } = await import("@agent/lib/messaging/trace");
    expect(span?.spanId).toBe(toolSpanId("call-1"));
  });
});

describe("a browser step or a fetch that did not go through (BW23)", () => {
  async function stopped(
    name: string,
    callId: string,
    data: Pick<
      Extract<Fact, { type: "call.settled" }>["data"],
      "outcome" | "error" | "cause"
    >
  ) {
    const settled: Extract<Fact, { type: "call.settled" }> = {
      type: "call.settled",
      data: { callId, ...data },
      scope,
    };
    await hook.events["call.settled"]?.(
      settled,
      contextOf([requested(name, callId), settled])
    );
    await settledHook();
  }

  it("says why on its span, as a code from the closed list, and never the error's words", async () => {
    await stopped("browser_act", "call-site", {
      outcome: "failed",
      error: { code: "TOOL_FAILED", message: planted, name: "stop.one_site" },
    });
    await stopped("browser_act", "call-pod", {
      outcome: "failed",
      error: {
        code: "TOOL_FAILED",
        message: planted,
        name: "stop.service_failed",
      },
    });
    await stopped("browser_act", "call-gate", {
      outcome: "rejected",
      cause: { policy: "approval" },
    });
    await stopped("web_fetch", "call-read", {
      outcome: "rejected",
      cause: { policy: "approval" },
    });
    await stopped("browser_act", "call-no", {
      outcome: "rejected",
      cause: { interactionId: "interaction-1" },
    });
    // A name that is no code of ours is `other`, whatever it says.
    await stopped("browser_act", "call-odd", {
      outcome: "failed",
      error: { code: "TOOL_FAILED", message: planted, name: `stop.${planted}` },
    });
    const said = new Map(
      (await spans()).map((span): [unknown, unknown] => [
        span.attributes.tool_call_id,
        span.attributes.reason_code,
      ])
    );
    expect(Object.fromEntries(said)).toEqual({
      "call-site": "one_site",
      "call-pod": "service_failed",
      "call-gate": "commit_gate",
      "call-read": "read_gate",
      "call-no": "declined",
      "call-odd": "other",
    });
    expect(inspect(await spans(), { depth: null })).not.toContain(planted);
  });

  it("says it on the call's own span alone, so a tool with a named span of its own trips no alarm", async () => {
    // manage_browsers and fill_from_vault are on the browser port and write a named span beside
    // their call's (`browser.session`, `vault.fill`), where `reason_code` is not allowed: carried
    // there, it was dropped and counted as an unknown attribute, which pages (AL8).
    await stopped("manage_browsers", "call-open", {
      outcome: "failed",
      error: {
        code: "TOOL_FAILED",
        message: planted,
        name: "stop.site_refused",
      },
    });
    await stopped("fill_from_vault", "call-fill", {
      outcome: "rejected",
      cause: { policy: "approval" },
    });
    const written = await spans();
    expect(
      written
        .filter((span) => span.name === "tool.execute")
        .map((span) => String(span.attributes.reason_code))
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["site_refused", "tool_gate"]);
    expect(
      written
        .filter((span) => span.name !== "tool.execute")
        .toSorted((left, right) => left.name.localeCompare(right.name))
        .map((span) => [span.name, span.attributes.reason_code])
    ).toEqual([
      ["browser.session", undefined],
      ["vault.fill", undefined],
    ]);
    const alarms = await testDb.select().from(telemetryPoints);
    expect(
      alarms.filter((point) => point.name === "telemetry.unknown_attribute")
    ).toEqual([]);
  });

  it("says it on the job's own trace, for a job's browser child", async () => {
    const jobTrace = "c".repeat(32);
    const jobTask = "22222222-2222-4222-8222-222222222222";
    const inJob = {
      authenticator: "task-worker",
      principalId: "better-auth:user-1",
      principalType: "user" as const,
      attributes: {
        taskId: jobTask,
        rootId: jobTask,
        attempt: "1",
        market: "us",
        channel: "telegram",
        subjectHash: subject,
        traceId: jobTrace,
        grantedTools: "run_browser",
        kind: "browser",
      },
    };
    const settle = (callId: string, name: string) => {
      const settled: Extract<Fact, { type: "call.settled" }> = {
        type: "call.settled",
        data: {
          callId,
          outcome: "failed",
          error: { code: "TOOL_FAILED", message: planted, name },
        },
        scope,
      };
      return hook.events["call.settled"]?.(
        settled,
        hookContextFor({
          now: settledAt,
          auth: { current: null, initiator: inJob },
          view: viewOf(
            [[requested("browser_act", callId)], [settled]],
            startedAt
          ),
        })
      );
    };
    await settle("call-away", "stop.one_site");
    await settle("call-pod", "stop.service_failed");
    await settledHook();
    expect(
      (await spans()).map((span) => [
        span.traceId,
        span.attributes.turn_key,
        span.attributes.tool_call_id,
        span.attributes.reason_code,
      ])
    ).toEqual([
      [jobTrace, `task:${jobTask}`, "call-away", "one_site"],
      [jobTrace, `task:${jobTask}`, "call-pod", "service_failed"],
    ]);
    expect(inspect(await spans(), { depth: null })).not.toContain(planted);
  });

  it("says nothing more for a step that went through, or for another tool", async () => {
    await runCall("browser_act");
    await runCall("web_search", "failed", "call-search");
    expect((await spans()).map((span) => span.attributes.reason_code)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("an irreversible tool", () => {
  it("that worked leaves what it did, and that the action ended, on the person's chain", async () => {
    await runCall("gmail-send");
    const written = await rows();
    expect(
      written
        .map((row) => row.type)
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["action.irreversible_done", "send.third_party"]);
    const done = written.find((row) => row.type === "action.irreversible_done");
    expect(done).toMatchObject({
      decision: "completed",
      effectClass: "irreversible",
      reasonCode: "gmail-send",
      traceId,
      market: "us",
    });
    expect(done?.subjectRef).toBeTruthy();
    expect(done?.targetRef).toBeTruthy();
    expect(done?.targetRef).not.toContain("call-1");
  });

  // v0.31.0 wrote `action.irreversible_done` for an unsubscribe that failed on a missing permission
  // and for one whose question ran out: the ending is written as what it was (OQ6).
  it("that failed says it ended, and does not claim what it did not do", async () => {
    await runCall("gmail-send", "failed");
    const written = await rows();
    expect(written.map((row) => row.type)).toEqual([
      "action.irreversible_stopped",
    ]);
    expect(written[0]?.decision).toBe("failed");
  });

  it.each(["rejected", "failed"] as const)(
    "an unsubscribe that %s is stopped on the ledger, never done (OQ6)",
    async (outcome) => {
      await runCall("mail-unsubscribe", outcome);
      const written = await rows();
      expect(written.map((row) => row.type)).not.toContain(
        "action.irreversible_done"
      );
      expect(
        written.find((row) => row.type === "action.irreversible_stopped")
      ).toMatchObject({ decision: outcome, reasonCode: "mail-unsubscribe" });
    }
  );

  // The cold check of 2026-11-22: an unsubscribe where no sender took it ran to the end with
  // nothing that can't be undone, and was written done.
  it("an unsubscribe that ran to the end with no sender unsubscribed is stopped, not done", async () => {
    await runCall("mail-unsubscribe", "completed", "call-1", {
      irreversibleDone: false,
      unsubscribed: [],
      didNotTakeIt: ["Kirana Weekly"],
      movedToTrash: 1,
    });
    const written = await rows();
    expect(written.map((row) => row.type)).not.toContain(
      "action.irreversible_done"
    );
    expect(
      written.find((row) => row.type === "action.irreversible_stopped")
    ).toMatchObject({
      decision: "nothing_done",
      reasonCode: "mail-unsubscribe",
    });
  });

  it("one that unsubscribed someone, even if it stopped part-way, is done", async () => {
    await runCall("mail-unsubscribe", "completed", "call-1", {
      irreversibleDone: true,
      unsubscribed: ["Kirana Weekly"],
      stoppedPartWay: "Something stopped it part-way.",
    });
    expect((await rows()).map((row) => row.type)).toContain(
      "action.irreversible_done"
    );
  });

  it("a vault fill that did not happen says so, and does not claim it was used", async () => {
    await runCall("fill_from_vault", "rejected");
    const types = (await rows()).map((row) => row.type);
    expect(types).toContain("vault.use_refused");
    expect(types).not.toContain("vault.item_used");
  });

  it("a vault fill that happened says that, and nothing about refusing", async () => {
    await runCall("fill_from_vault", "completed");
    const types = (await rows()).map((row) => row.type);
    expect(types).toContain("vault.item_used");
    expect(types).not.toContain("vault.use_refused");
  });

  it("in a background worker, with no turn, is on the ledger under the job's person and trace", async () => {
    const workerTrace = "c".repeat(32);
    const settled = settledCall("completed", "call-worker");
    const facts: Fact[] = [
      requested("fill_from_vault", "call-worker"),
      {
        type: "call.started",
        data: { callId: "call-worker", taskId: "task-1" },
        scope,
      },
      settled,
    ];
    await hook.events["call.settled"]?.(
      settled,
      hookContextFor({
        now: settledAt,
        auth: {
          current: {
            authenticator: "task-worker",
            principalId: "better-auth:user-1",
            principalType: "user",
            attributes: {
              taskId: "6f1c2b9e-2f4b-4a51-9c8e-1d2a3b4c5d6e",
              rootId: "6f1c2b9e-2f4b-4a51-9c8e-1d2a3b4c5d6e",
              attempt: "1",
              market: "us",
              channel: "telegram",
              subjectHash: subject,
              traceId: workerTrace,
              grantedTools: "fill_from_vault",
            },
          },
          initiator: null,
        },
        view: viewOf(
          facts.map((fact) => [fact]),
          startedAt
        ),
      })
    );
    await settledHook();
    const written = await rows();
    expect(written.map((row) => row.type)).toContain("vault.item_used");
    expect(
      written.find((row) => row.type === "action.irreversible_done")
    ).toMatchObject({ traceId: workerTrace, market: "us" });
    expect(inspect(written, { depth: null })).not.toContain(planted);
  });

  // A send held for its 20 s and taken back ran to the end and sent nothing (BD3, decision XA5).
  it.each([
    ["gmail-send", { sent: false, undone: true }, "user", "undone"],
    ["outlook-send", { sent: false, undone: true }, "user", "undone"],
    ["mail-send-drafts", { sent: 0, undone: true }, "user", "undone"],
    ["mail-send-drafts", { sent: 0 }, "agent", "mail-send-drafts"],
    ["on-behalf-reply", { sent: false }, "agent", "on-behalf-reply"],
    // tools-7: a message to someone else that was taken back, refused or went nowhere.
    [
      "people-say",
      { done: false, sent: false, undone: true, note: "x" },
      "user",
      "undone",
    ],
    [
      "people-say",
      { done: false, sent: false, note: "x" },
      "agent",
      "people-say",
    ],
  ])(
    "%s that sent nothing (%j) says a send was stopped, never that one went",
    async (tool, output, actor, reason) => {
      await runCall(tool, "completed", "call-1", output);
      const written = await rows();
      const types = written.map((row) => row.type);
      expect(types).not.toContain("send.third_party");
      expect(types).toContain("send.blocked");
      expect(written.find((row) => row.type === "send.blocked")).toMatchObject({
        actorKind: actor,
        reasonCode: reason,
      });
    }
  );

  // The week's brief counts emails, not sends: a batch is one row that says how many (F63, CWK9).
  it("a batch of drafts sent on one yes says how many went, and a single send says nothing", async () => {
    await runCall("mail-send-drafts", "completed", "call-1", { sent: 3 });
    await runCall("gmail-send", "completed", "call-2", { sent: true });
    const sends = (await rows()).filter(
      (row) => row.type === "send.third_party"
    );
    expect(
      sends
        .map((row) => [row.reasonCode, row.itemCount])
        .toSorted(([one], [other]) => String(one).localeCompare(String(other)))
    ).toEqual([
      ["gmail-send", null],
      ["mail-send-drafts", 3],
    ]);
  });

  // "Did you send it?" may answer no for a calendar hold only where its row shows nobody else was
  // on it, since the calendar emails an event's guests itself (SXS2-C2-15's cold check): the
  // ending row keeps how many, and never who.
  it("a calendar write's ending row counts the guests besides its organiser, and no address (was not)", async () => {
    await runCall(
      "calendar-create-event",
      "completed",
      "call-1",
      eventMade([])
    );
    await runCall(
      "calendar-create-event",
      "completed",
      "call-2",
      eventMade(["asha@example.com", "ravi@example.com", "mei@example.com"])
    );
    // A delete's result names nobody, so its row says nothing either way.
    await runCall("calendar-delete-event", "completed", "call-3", {
      deleted: true,
    });
    await runCall("calendar-create-event", "failed", "call-4", eventMade([]));
    const endings = (await rows()).filter((row) =>
      row.type.startsWith("action.irreversible_")
    );
    expect(
      endings
        .map((row) => [row.reasonCode, row.decision, row.itemCount])
        .toSorted((one, other) =>
          JSON.stringify(one).localeCompare(JSON.stringify(other))
        )
    ).toEqual(
      [
        ["calendar-create-event", "completed", 0],
        ["calendar-create-event", "completed", 2],
        ["calendar-delete-event", "completed", null],
        ["calendar-create-event", "failed", null],
      ].toSorted((one, other) =>
        JSON.stringify(one).localeCompare(JSON.stringify(other))
      )
    );
    expect(inspect(await rows(), { depth: null })).not.toMatch(
      /ravi@example\.com|mei@example\.com/u
    );
  });

  // A message to someone else through us is a send to a third party (PX3, AF14), and the row holds
  // the tool's name and the subject's hash, never what was said.
  it("a people-say that finished is one send to a third party, with none of its words", async () => {
    await runCall("people-say");
    const written = await rows();
    expect(written.map((row) => [row.type, row.reasonCode])).toEqual([
      ["send.third_party", "people-say"],
    ]);
    expect(inspect(written, { depth: null })).not.toContain(planted);
  });

  it("seen twice is one row", async () => {
    await runCall("gmail-send");
    await runCall("gmail-send");
    expect(await rows()).toHaveLength(2);
  });

  it("a ledger that is down is loud, and the framework's path does not throw", async () => {
    state.composition = compose(true);
    await expect(runCall("gmail-send")).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("send.third_party");
    expect(logged.join("\n")).toContain("action.irreversible_done");
  });
});

describe("a tool that reads a connection someone made", () => {
  it("is one row per turn per connector, the same row the gate would write", async () => {
    await runCall("gmail-search", "completed", "call-1");
    await runCall("gmail-search", "completed", "call-2");
    const written = await rows();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: "connector.read",
      effectClass: "read",
      tier: "R13",
      traceId,
    });
    expect(written[0]?.targetKind).toBe("connector");
  });
});

describe("an approval", () => {
  const openedFact = (
    id: string,
    callId: string
  ): Extract<Fact, { type: "interaction.opened" }> => ({
    type: "interaction.opened",
    data: {
      interactionId: id,
      request: { kind: "approval", prompt: `Send ${planted}?` },
      subject: { callId },
    },
    scope,
  });

  function openedWith(input: string, id: string, callId: string) {
    const opened = openedFact(id, callId);
    return hook.events["interaction.opened"]?.(
      opened,
      hookContextFor({
        now: settledAt,
        auth: { current: auth, initiator: null },
        view: viewOf(
          [
            [
              {
                type: "call.requested",
                data: {
                  callId,
                  capability: { kind: "tool", name: "gmail-send" },
                  input: { text: input },
                  owner: { runId: "run-1" },
                },
                scope,
              },
            ],
            [opened],
          ],
          startedAt
        ),
      })
    );
  }

  it("asked for is bound to the exact action, by a hash nobody can read back", async () => {
    await openedWith(`${planted} one`, "approval-1", "call-1");
    await openedWith(`${planted} two`, "approval-2", "call-2");
    await settledHook();
    const written = await rows();
    expect(written.map((row) => row.type)).toEqual([
      "approval.requested",
      "approval.requested",
    ]);
    expect(written[0]?.targetKind).toBe("action");
    expect(written[0]?.targetRef).toMatch(/^[a-f0-9]+$/u);
    expect(written[0]?.targetRef).not.toBe(written[1]?.targetRef);
    expect(inspect(written, { depth: null })).not.toContain(planted);
  });

  it("the same action asks the same hash, so a grant cannot be moved to another", async () => {
    await openedWith(`${planted} one`, "approval-1", "call-1");
    await openedWith(`${planted} one`, "approval-2", "call-2");
    await settledHook();
    const written = await rows();
    expect(written[0]?.targetRef).toBe(written[1]?.targetRef);
  });

  it.each([
    ["accepted", "approval.granted", "ok"],
    ["declined", "approval.denied", "denied"],
    ["expired", "approval.expired", "denied"],
  ] as const)(
    "settled as %s writes %s and how long it took",
    async (outcome, type, spanOutcome) => {
      const opened = openedFact("approval-1", "call-1");
      const settled: Extract<Fact, { type: "interaction.settled" }> = {
        type: "interaction.settled",
        data: { interactionId: "approval-1", outcome },
        scope,
      };
      await hook.events["interaction.settled"]?.(
        settled,
        contextOf([
          requested("gmail-send"),
          {
            type: "call.started",
            data: { callId: "call-1", taskId: "task-1" },
            scope,
          },
          opened,
          settled,
        ])
      );
      await settledHook();
      const written = await rows();
      expect(written.map((row) => row.type)).toEqual([type]);
      expect(written[0]?.approvalId).toBe("approval-1");
      const [wait] = await spans();
      expect(wait).toMatchObject({
        name: "approval.wait",
        outcome: spanOutcome,
      });
      const points = await testDb.select().from(telemetryPoints);
      expect(
        points
          .map((point) => point.name)
          .toSorted((left, right) => left.localeCompare(right))
      ).toEqual(["approval.latency", "approval.rate"]);
      // A tool's own question, which no taint gate raised, is counted as such (EV7, LA9).
      expect(
        points.find((point) => point.name === "approval.rate")?.labels
      ).toMatchObject({ result: outcome, gate: "none", hold: "none" });
      // Their own counts get the answer, and an expiry is no answer of theirs (OV8).
      expect(
        state.usage
          .filter(({ event }) => event.type === "approval")
          .map(({ event }) => event.outcome)
      ).toEqual(
        outcome === "accepted"
          ? ["granted"]
          : outcome === "declined"
            ? ["denied"]
            : []
      );
    }
  );

  it("a question that is not an approval is nothing to the ledger", async () => {
    const opened: Extract<Fact, { type: "interaction.opened" }> = {
      type: "interaction.opened",
      data: {
        interactionId: "question-1",
        request: { kind: "question", prompt: "Which?", allowFreeform: true },
        subject: { callId: "call-1" },
      },
      scope,
    };
    await hook.events["interaction.opened"]?.(
      opened,
      contextOf([requested("ask_question")])
    );
    await settledHook();
    expect(await rows()).toEqual([]);
  });
});

describe("a browser", () => {
  async function runWith(
    name: string,
    input: Readonly<Record<string, string>>,
    callId: string
  ) {
    const settled = settledCall("completed", callId);
    const asked = requested(name, callId);
    await hook.events["call.settled"]?.(
      settled,
      contextOf([
        asked.type === "call.requested"
          ? { ...asked, data: { ...asked.data, input } }
          : asked,
        { type: "call.started", data: { callId, taskId: "task-1" }, scope },
        settled,
      ])
    );
    await settledHook();
  }
  const opened = async () =>
    (await rows()).filter((row) => row.type === "browser.session_opened");

  it("is on the record as opened when one is opened", async () => {
    await runWith("manage_browsers", { action: "create" }, "call-1");
    expect(await opened()).toHaveLength(1);
  });

  it.each(["list", "get", "delete", "not an action"])(
    "is not on the record as opened by asking it to %s",
    async (action) => {
      await runWith("manage_browsers", { action }, "call-1");
      expect(await opened()).toEqual([]);
    }
  );

  it("is not on the record because a worker was started, which can stop before it opens anything", async () => {
    await runWith("run_browser", { task: planted }, "call-1");
    expect(await opened()).toEqual([]);
    expect(inspect(await rows(), { depth: null })).not.toContain(planted);
  });

  it("is one browser to the person asking, however many calls it took on that trace", async () => {
    await runWith("run_browser", { task: planted }, "call-1");
    await runWith("manage_browsers", { action: "create" }, "call-2");
    await runWith("manage_browsers", { action: "create" }, "call-3");
    expect(await opened()).toHaveLength(1);
  });
});

describe("a commitment they said yes to", () => {
  const terms = {
    what: "A table for two on Friday",
    payee: "The Corner Bistro",
    amountMinor: 8500,
    currency: "USD",
    terms: "Free to cancel until noon that day.",
  };
  const running = () =>
    toolContextFor({
      auth: { current: auth, initiator: null },
      callId: "call-commit",
    });

  it("has its money terms on the record by the time it says so", async () => {
    const said = await confirmCommitment.execute(terms, running());
    expect(said).toMatchObject({ approved: true });
    await state.composition?.flushObservability();
    const [row] = await rows();
    expect(row).toMatchObject({
      type: "purchase.intent_created",
      tier: "R60",
      reasonCode: "commitment_approved",
      traceId,
    });
    if (!keyring) throw new Error("A development keyring was expected.");
    const opened = await readSubjectDetails(testDb, {
      subjectHash: subject,
      keyring,
    });
    expect(opened[0]?.detail).toMatchObject({
      amountMinor: 8500,
      currency: "USD",
      payee: "The Corner Bistro",
    });
  });

  // What a person hears comes from what this returns, so nothing may come back as yes.
  it("does not say yes when what they agreed to could not be recorded", async () => {
    state.composition = compose(true);
    await expect(confirmCommitment.execute(terms, running())).rejects.toThrow(
      "could not record"
    );
    expect(logged.join(" ")).toContain("purchase.intent_created");
    expect(await rows()).toEqual([]);
  });
});

describe("a compaction", () => {
  const change = (
    type: "context.started" | "context.settled",
    data: JsonObject
  ): never =>
    // SAFETY: the framework's own context facts, in the shape its schema gives them.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A fact's data is opaque here.
    ({ type, data, scope }) as never;
  const compactionSpans = async () =>
    (await spans()).filter((row) => row.name === "compaction.run");
  const at = (iso: string) =>
    hookContextFor({
      now: new Date(iso),
      auth: { current: auth, initiator: null },
      view: viewOf([], startedAt),
    });

  it("is spanned by outcome and its turn's route, with what started it and how long it took (CX-COUNT)", async () => {
    await hook.events["context.started"]?.(
      change("context.started", {
        changeId: "change-1",
        kind: "compaction",
        trigger: { inputTokens: 91_000 },
      }),
      at("2026-11-05T10:00:00.000Z")
    );
    await hook.events["context.settled"]?.(
      change("context.settled", {
        changeId: "change-1",
        kind: "compaction",
        outcome: "completed",
      }),
      at("2026-11-05T10:00:04.500Z")
    );
    await settledHook();
    const [span] = await compactionSpans();
    expect(span?.outcome).toBe("ok");
    expect(span?.durationMs).toBe(4500);
    expect(span?.attributes).toMatchObject({
      market: "us",
      route: "work",
      trigger: "threshold",
      input_tokens: 91_000,
    });
  });

  it("asked for at a turn's end says manual, and one cut short is skipped, never failed", async () => {
    await hook.events["context.started"]?.(
      change("context.started", { changeId: "change-2", kind: "compaction" }),
      at("2026-11-05T10:00:00.000Z")
    );
    await hook.events["context.settled"]?.(
      change("context.settled", {
        changeId: "change-2",
        kind: "compaction",
        outcome: "interrupted",
      }),
      at("2026-11-05T10:00:01.000Z")
    );
    await hook.events["context.settled"]?.(
      change("context.settled", {
        changeId: "change-3",
        kind: "compaction",
        outcome: "failed",
      }),
      at("2026-11-05T10:00:02.000Z")
    );
    await settledHook();
    const found = await compactionSpans();
    expect(found.map((span) => span.outcome).toSorted()).toEqual([
      "failed",
      "skipped",
    ]);
    const manual = found.find((span) => span.outcome === "skipped");
    expect(manual?.attributes).toMatchObject({ trigger: "manual" });
    // A settle whose start this process never saw says nothing it does not know.
    const unseen = found.find((span) => span.outcome === "failed");
    expect(unseen?.attributes.trigger).toBeUndefined();
    expect(unseen?.durationMs).toBe(0);
  });
});

describe("both agents", () => {
  it("run the same hook, so a worker's tool cannot go unseen", async () => {
    const root = await import("@agent/hooks/audit-capture");
    const worker =
      await import("@agent/subagents/browser-agent/hooks/audit-capture");
    const handled = [
      "call.settled",
      "interaction.opened",
      "interaction.settled",
      "context.started",
      "context.settled",
      "task.ended",
    ];
    expect(Object.keys(root.default.events)).toEqual(handled);
    expect(Object.keys(worker.default.events)).toEqual(handled);
  });
});
