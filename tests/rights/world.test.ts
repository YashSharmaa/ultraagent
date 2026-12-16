/**
 * Whatever makes a run, it is made keeping nothing, and no title it could have read from anyone.
 * The world is faked at its own edge, so these see exactly what would go into its table. That a
 * real server really does this, and what it leaves, is in `scripts/e2e-rights.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

type Handler = (request: Request) => Promise<Response>;
type WorldEvent = Readonly<Record<string, JsonValue>>;

interface FarSide {
  readonly events: { readonly runId: string; readonly data: WorldEvent }[];
  readonly attributes: JsonValue[][];
  handler?: Handler | undefined;
  /** What reading a run's log does, and what the world says of the run. */
  listing?: (() => Promise<never>) | undefined;
  run?: { readonly status: string; readonly expiredAt?: Date } | undefined;
}

const far = vi.hoisted((): FarSide => ({ events: [], attributes: [] }));

vi.mock("@workflow/world-postgres", () => ({
  createWorld: () => ({
    events: {
      create: (runId: string, data: WorldEvent) => {
        far.events.push({ runId, data });
        return Promise.resolve({});
      },
      get: () => "untouched",
      list: () =>
        far.listing?.() ??
        Promise.resolve({ data: ["an event"], cursor: null, hasMore: false }),
    },
    runs: {
      experimentalSetAttributes: (_runId: string, changes: JsonValue[]) => {
        far.attributes.push(changes);
        return Promise.resolve();
      },
      get: () =>
        far.run
          ? Promise.resolve(far.run)
          : Promise.reject(new Error("no such run")),
    },
    createQueueHandler: () => () => Promise.resolve(new Response("ran it")),
    registerHandler: (_prefix: string, handler: Handler) => {
      far.handler = handler;
    },
  }),
}));

const { createWorld, stampedAttributes, stampedEvent } =
  await import("@agent/lib/workflow-world");

const world = createWorld();

const stored = z.looseObject({
  eventData: z.looseObject({
    attributes: z.record(z.string(), z.string()).optional(),
    allowReservedAttributes: z.boolean().optional(),
    changes: z.array(z.looseObject({})).optional(),
  }),
});

function sent() {
  return stored.parse(far.events[0]?.data);
}

beforeEach(() => {
  far.events.length = 0;
  far.attributes.length = 0;
  far.listing = undefined;
  far.run = undefined;
});

describe("a new run", () => {
  it.each(["run_created", "run_started"])(
    "is told to keep nothing on %s, the way it arrived or not",
    async (eventType) => {
      await world.events.create(
        "wrun_1",
        // SAFETY: only what the wrapper reads. The world's own schema is not in this test.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial event at a faked edge.
        { eventType, eventData: { deploymentId: "d" } } as never
      );
      const { eventData } = sent();
      expect(eventData.attributes).toMatchObject({ $retention: "0" });
      // Without this the world refuses a name that starts with a dollar sign.
      expect(eventData.allowReservedAttributes).toBe(true);
    }
  );

  it("cannot be told to keep something, whoever asks", () => {
    expect(stampedAttributes({ $retention: "720" })).toMatchObject({
      $retention: "0",
    });
  });

  it("keeps the rest of what it was given", () => {
    expect(
      stampedAttributes({ $rootRunId: "wrun_0", $eve: "x" })
    ).toMatchObject({ $rootRunId: "wrun_0", $eve: "x" });
  });

  it("gets no title anyone could have written", () => {
    expect(
      stampedAttributes({ "$eve.title": "my diagnosis is asthma" })
    ).toMatchObject({ "$eve.title": "Conversation" });
  });

  it("keeps the two titles this application writes itself", () => {
    for (const title of [
      "Conversation 0a1b2c3d",
      "Scheduled run 6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
    ]) {
      expect(stampedAttributes({ "$eve.title": title })).toMatchObject({
        "$eve.title": title,
      });
    }
    // Anything that only starts like one is someone's words.
    expect(
      stampedAttributes({ "$eve.title": "Conversation about my diagnosis" })
    ).toMatchObject({ "$eve.title": "Conversation" });
  });
});

describe("a run that has started", () => {
  it("cannot take on a title by an event", async () => {
    await world.events.create(
      "wrun_1",
      // SAFETY: only what the wrapper reads. The world's own schema is not in this test.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial event at a faked edge.
      {
        eventType: "attr_set",
        eventData: {
          changes: [
            { key: "$eve.title", value: "a code someone relayed 123456" },
            { key: "$retention", value: "720" },
            { key: "other", value: "stays" },
          ],
        },
      } as never
    );
    expect(sent().eventData.changes).toEqual([
      { key: "$eve.title", value: "Conversation" },
      { key: "$retention", value: "0" },
      { key: "other", value: "stays" },
    ]);
  });

  it("cannot take one the other way a title can arrive either", async () => {
    await world.runs.experimentalSetAttributes?.(
      "wrun_1",
      [{ key: "$eve.title", value: "a code someone relayed 123456" }],
      undefined
    );
    expect(far.attributes[0]).toEqual([
      { key: "$eve.title", value: "Conversation" },
    ]);
  });
});

describe("everything else", () => {
  it("goes in exactly as it came", async () => {
    const step = { eventType: "step_completed", eventData: { result: "x" } };
    expect(stampedEvent(step)).toBe(step);
    // SAFETY: only what the wrapper reads. The world's own schema is not in this test.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial event at a faked edge.
    await world.events.create("wrun_1", step as never);
    expect(far.events[0]?.data).toBe(step);
  });
});

// At retention 0 the world clears a run's data at its end, and its own read of that log then fails
// on what it cleared. Since Eve's spec 9 a run's end can wake it once more, and each such wake was
// retried for days (decision HX29).
/** The world's own read of a log whose data it cleared, as it failed. */
const unreadable = () =>
  Promise.reject(new Error("eventData: expected object, received undefined"));

describe("a run's log", () => {
  it("reads as empty for a run the world cleared at its end, which the framework then skips", async () => {
    far.listing = unreadable;
    far.run = { status: "cancelled", expiredAt: new Date() };
    await expect(world.events.list({ runId: "wrun_1" })).resolves.toEqual({
      data: [],
      cursor: null,
      hasMore: false,
    });
  });

  it("fails as it did for a run still going, one never cleared, or one the world cannot find", async () => {
    far.listing = unreadable;
    far.run = { status: "running", expiredAt: new Date() };
    await expect(world.events.list({ runId: "wrun_1" })).rejects.toThrow(
      "eventData"
    );
    far.run = { status: "completed" };
    await expect(world.events.list({ runId: "wrun_1" })).rejects.toThrow(
      "eventData"
    );
    far.run = undefined;
    await expect(world.events.list({ runId: "wrun_1" })).rejects.toThrow(
      "eventData"
    );
  });

  it("is the world's own wherever it can read it", async () => {
    await expect(world.events.list({ runId: "wrun_1" })).resolves.toEqual({
      data: ["an event"],
      cursor: null,
      hasMore: false,
    });
  });
});

describe("the queue route", () => {
  it("runs what this process handed it, and refuses anything from a socket", async () => {
    const handler = world.createQueueHandler("__wkf_workflow_", () =>
      Promise.resolve()
    );
    const fromOutside = await handler(new Request("https://agent.example/q"));
    expect(fromOutside.status).toBe(404);

    let inside: Request | undefined;
    world.registerHandler("__wkf_workflow_", (request) => {
      inside = request;
      return handler(request);
    });
    const delivered = await far.handler?.(
      new Request("https://agent.example/q")
    );
    expect(inside).toBeDefined();
    expect(await delivered?.text()).toBe("ran it");
  });
});
