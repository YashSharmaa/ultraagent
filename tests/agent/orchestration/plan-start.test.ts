/**
 * One goal in parts of different kinds starts as one plan, on real SQL (decision SXS2-P3b-1). The
 * acceptance run's 19 asked for flights and a beachside stay for two, and the total: the coordinator
 * started them as two errands, each told to leave the other out, and two answers came six minutes
 * apart. Here one `start_task` with a plan makes one root under one errand, its flights a flight
 * search with that kind's plan, grant, limits and deadline, its stay a browser's, and the money put
 * aside split between them as each kind asks. Made-up people; no worker ever starts.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { workerKinds } from "@core/orchestration/kinds";
import * as Database from "@db";
import { errandSteps, errands } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { errandPlanSchema } from "@core/errands/model";
import { planKindsOfJob } from "@db/services/errands";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here. Without
    // it every start threw on the registry side's ceiling and no plan was ever written (PRG302).
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    // No model here: anything a start would ask the decision layer keeps what was given.
    stackFor: () => ({
      llm: { decide: () => Promise.reject(new Error("No model here.")) },
    }),
    meter: { flush: () => Promise.resolve() },
    telemetry: { newTraceId: () => "e".repeat(32) },
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: () => Promise.resolve({ outcome: "sent", parts: [] }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
const started = vi.hoisted((): string[] => []);
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: (_to: ScheduleToFn, worker: { readonly id: string }) => {
    started.push(worker.id);
    return Promise.resolve();
  },
  tickSoon: () => undefined,
  sendToWorker: () => Promise.resolve(),
  retireWorkers: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/status", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");
const { siblingsNoteOf } = await import("@agent/lib/errands/siblings");
const { restartErrand } = await import("@agent/lib/errands/restart");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

let count = 0;

/** A person's turn asking for a trip, ready for one `start_task`. */
async function aTurn(body: string) {
  count += 1;
  const externalId = `plan-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body,
  });
  const turnKey = `turn-${externalId}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: `plan${String(count).padStart(12, "0")}`,
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return { auth, turn, conversationId };
}

const trip =
  "Plan a short trip for two: Bengaluru to Goa, flying out Friday 18 December and back Monday 21 December. Find the best value direct flights and a nice beachside stay in North Goa under ₹9,000 a night, and give me the total. Don't book anything.";

describe("one goal in parts of different kinds (19)", () => {
  it("starts one root under one errand, each part its own kind's worker, with its kind's plan, limits and share", async () => {
    const { auth, turn, conversationId } = await aTurn(trip);
    started.length = 0;
    const answer = await startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label: "Goa trip for two",
        firstLine:
          "Checking direct flights and a North Goa stay for 18 to 21 December, for two.",
        assignment:
          "A short trip for two, Bengaluru to Goa, 18 to 21 December.",
        plan: [
          {
            kind: "flight",
            label: "Flights",
            assignment:
              "Best value direct flights for 2 adults, Bengaluru to Goa, out Friday 18 December, back Monday 21 December.",
          },
          {
            kind: "browser",
            label: "North Goa stay",
            assignment:
              "A nice beachside stay in North Goa for 2 adults, check-in 18 December, check-out 21 December, under ₹9,000 a night.",
          },
        ],
      }
    );
    expect(answer.started).toBe(true);
    const rows = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    const roots = rows.filter(({ id, rootId }) => id === rootId);
    expect(roots).toHaveLength(1);
    const [root] = roots;
    if (root === undefined) throw new Error("No root.");
    expect(root.assignment).toBe(
      "A short trip for two, Bengaluru to Goa, 18 to 21 December."
    );
    expect(root.budgetMicros).toBe(0);
    const parts = rows
      .filter(({ parentId }) => parentId === root.id)
      .toSorted((a, b) => a.label.localeCompare(b.label));
    expect(parts.map(({ kind, label }) => ({ kind, label }))).toEqual([
      { kind: "flight", label: "Flights" },
      { kind: "browser", label: "North Goa stay" },
    ]);
    const [flight, stay] = parts;
    if (flight === undefined || stay === undefined) throw new Error("No part.");
    // Each part runs as its own kind: the flight search's own plan, and each kind's limits.
    expect(flight.assignment).toContain("How a flight search goes:");
    expect(stay.assignment).not.toContain("How a flight search goes:");
    expect(flight.stepLimit).toBe(workerKinds.flight.stepLimit);
    expect(stay.stepLimit).toBe(workerKinds.browser.stepLimit);
    expect(flight.grantedTools).toContain("report_options");
    expect(stay.grantedTools).toContain("run_browser");
    expect(stay.grantedTools).toContain("show_photo");
    expect(flight.grantedTools).not.toContain("show_photo");
    // The money put aside goes to each as its kind asked, and the root ends with its last part.
    expect(flight.budgetMicros + stay.budgetMicros).toBeGreaterThan(0);
    expect(
      Math.abs(flight.budgetMicros - stay.budgetMicros)
    ).toBeLessThanOrEqual(1);
    expect(root.deadlineAt.getTime()).toBe(
      Math.max(flight.deadlineAt.getTime(), stay.deadlineAt.getTime())
    );
    // Both parts start at once, and one errand holds them, a step each by its label.
    expect(started.toSorted()).toEqual([flight.id, stay.id].toSorted());
    const [errand] = await database
      .select()
      .from(errands)
      .where(eq(errands.sourceId, root.id));
    expect(errand?.plan).toMatchObject({
      kind: "research",
      partKinds: ["flight", "browser"],
    });
    const steps = await database
      .select()
      .from(errandSteps)
      .where(eq(errandSteps.errandId, errand?.id ?? ""));
    expect(steps.map(({ label }) => label).toSorted()).toEqual([
      "Flights",
      "North Goa stay",
    ]);
    // Each part is told the plan's other parts by their labels, and to do only its own.
    // In the registry's words, from the deployed seeds (`message/job.plan-part`, PRG297).
    const told = (await siblingsNoteOf(seedPrompts, flight))?.text;
    expect(told).toContain("This is one part of a plan");
    expect(told).toContain("(North Goa stay)");
    expect(told).not.toContain("(Flights)");
    expect((await siblingsNoteOf(seedPrompts, stay))?.text).toContain(
      "(Flights)"
    );
  }, 30_000);

  it("starts again as its parts' own kinds, labels and limits on a restart", async () => {
    const { auth, turn, conversationId } = await aTurn(trip);
    await startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label: "Goa trip for two",
        firstLine: "Checking flights and a stay for two.",
        assignment: "A short trip for two to Goa.",
        plan: [
          { kind: "flight", label: "Flights", assignment: "Flights for two." },
          {
            kind: "browser",
            label: "North Goa stay",
            assignment: "A stay for two.",
          },
        ],
      }
    );
    const [errand] = await database
      .select()
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    if (errand === undefined) throw new Error("No errand.");
    const again = await restartErrand({
      errandId: errand.id,
      how: "restart",
      conversation: { channel: "simulator", conversationId: "thread" },
      // SAFETY: a restart's grant reads only authorize and available of the stack.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the two it reads.
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      } as never,
      ctl: { market: "dev", signal: new AbortController().signal },
      key: `restart-${errand.id}`,
    });
    expect(again.outcome).toBe("started");
    if (again.outcome !== "started") return;
    const parts = (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.parentId, again.rootId))
    ).toSorted((a, b) => a.label.localeCompare(b.label));
    expect(parts.map(({ kind, label }) => ({ kind, label }))).toEqual([
      { kind: "flight", label: "Flights" },
      { kind: "browser", label: "North Goa stay" },
    ]);
    expect(parts.map(({ stepLimit }) => stepLimit)).toEqual([
      workerKinds.flight.stepLimit,
      workerKinds.browser.stepLimit,
    ]);
    const steps = await database
      .select()
      .from(errandSteps)
      .where(eq(errandSteps.errandId, errand.id));
    expect(
      steps
        .filter(({ taskId }) => parts.some(({ id }) => id === taskId))
        .map(({ label }) => label)
        .toSorted()
    ).toEqual(["Flights", "North Goa stay"]);
  }, 30_000);

  it("keeps every part whole, and on keep going each part starts from all of it, told what the last try found (the step's cold checks)", async () => {
    const { auth, turn, conversationId } = await aTurn(trip);
    // A part's own words up to the 1,000 a part may have, and a flight part's plan on top.
    const long = `Best value direct flights for 2 adults, Bengaluru to Goa, out Friday 18 December, back Monday 21 December. ${"Nonstop only, morning or afternoon, with a checked bag. ".repeat(14)}`;
    await startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label: "Goa trip for two",
        firstLine: "Checking flights and a stay for two.",
        assignment: "A short trip for two to Goa.",
        plan: [
          { kind: "flight", label: "Flights", assignment: long },
          {
            kind: "browser",
            label: "North Goa stay",
            assignment: "A stay for two, 18 to 21 December.",
          },
        ],
      }
    );
    const [errand] = await database
      .select()
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    if (errand === undefined) throw new Error("No errand.");
    const kept = errandPlanSchema.parse(errand.plan);
    const first = (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId))
    ).find(({ kind }) => kind === "flight");
    if (first === undefined) throw new Error("No flight part.");
    // The flight part is kept as it was started, its plan's last step included: never cut at 1,000.
    expect(first.assignment.length).toBeGreaterThan(1000);
    expect(kept.parts?.[0]).toBe(first.assignment);
    expect(kept.parts?.[0]).toContain(
      "3. Then finish_task: one claim naming your pick by its number on the card and why, citing the options."
    );
    // What the last try told them, as its result's message keeps it.
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: `${proactiveKeyPrefix}result:${errand.sourceId}`,
      body: "IndiGo flies at 15:30. Without North Goa stay, I can't give the whole plan's total.",
    });
    const again = await restartErrand({
      errandId: errand.id,
      how: "keep_going",
      conversation: { channel: "simulator", conversationId: "thread" },
      // SAFETY: a restart's grant reads only authorize and available of the stack.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the two it reads.
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      } as never,
      ctl: { market: "dev", signal: new AbortController().signal },
      key: `keep-going-${errand.id}`,
    });
    expect(again.outcome).toBe("started");
    if (again.outcome !== "started") return;
    const parts = (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.parentId, again.rootId))
    ).toSorted((a, b) => a.label.localeCompare(b.label));
    expect(parts.map(({ kind }) => kind)).toEqual(["flight", "browser"]);
    for (const part of parts) {
      // Every part reads the carrying on, never the root alone, and does its part whole again.
      expect(part.assignment).toContain(
        "Do your part again and hand all of it back, the options you read included"
      );
      expect(part.assignment).toContain(
        "IndiGo flies at 15:30. Without North Goa stay"
      );
    }
    const [flight] = parts;
    expect(flight?.assignment.startsWith(first.assignment)).toBe(true);
  }, 30_000);

  it("keeps its parts' kinds on its errand as it starts and as it starts again, so its answer is one plan's (PRG302)", async () => {
    const { auth, turn, conversationId } = await aTurn(trip);
    await startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label: "Goa trip for two",
        firstLine: "Checking flights and a stay for two.",
        assignment: "A short trip for two to Goa.",
        plan: [
          { kind: "flight", label: "Flights", assignment: "Flights for two." },
          {
            kind: "browser",
            label: "North Goa stay",
            assignment: "A stay for two.",
          },
        ],
      }
    );
    const [errand] = await database
      .select()
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    if (errand === undefined) throw new Error("No errand.");
    // The merge's errand writer rebuilt the plan from its facts and left the kinds out, so every
    // reader of a plan (its one answer, its parts' notes, its cards, a restart) read none.
    expect(errandPlanSchema.parse(errand.plan).partKinds).toEqual([
      "flight",
      "browser",
    ]);
    expect(await planKindsOfJob(database, errand.sourceId)).toEqual([
      "flight",
      "browser",
    ]);
    const again = await restartErrand({
      errandId: errand.id,
      how: "restart",
      conversation: { channel: "simulator", conversationId: "thread" },
      // SAFETY: a restart's grant reads only authorize and available of the stack.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the two it reads.
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      } as never,
      ctl: { market: "dev", signal: new AbortController().signal },
      key: `restart-kinds-${errand.id}`,
    });
    expect(again.outcome).toBe("started");
    if (again.outcome !== "started") return;
    // The restart's plan is written again by the same writer: it keeps them too.
    expect(await planKindsOfJob(database, again.rootId)).toEqual([
      "flight",
      "browser",
    ]);
  }, 30_000);

  it("is one errand even when the same plan is started twice in the turn", async () => {
    const { auth, turn, conversationId } = await aTurn(trip);
    const start = () =>
      startTaskFromTurn(
        { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
        turn,
        {
          kind: "research",
          label: "Goa trip for two",
          firstLine: "Checking flights and a stay for two.",
          assignment: "A short trip for two to Goa.",
          plan: [
            { kind: "flight", label: "Flights", assignment: "Flights." },
            { kind: "browser", label: "North Goa stay", assignment: "A stay." },
          ],
        }
      );
    await start();
    const again = await start();
    expect(again.note).toContain("already under way");
    const roots = (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId))
    ).filter(({ id, rootId }) => id === rootId);
    expect(roots).toHaveLength(1);
  }, 30_000);
});
