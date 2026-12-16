import { describe, expect, it, vi } from "vitest";

type Handler = (request: Request) => Promise<Response>;

interface Feed {
  readonly runId: string;
  readonly onError?: ((cause: unknown) => void) | undefined;
  unsubscribed: boolean;
}

interface FakeWorld {
  readonly ran: string[];
  direct?: Handler;
  started: number;
  readonly feeds: Feed[];
  readonly holds: string[];
}

const world = vi.hoisted(() => {
  const state: FakeWorld = { ran: [], started: 0, feeds: [], holds: [] };
  return state;
});

vi.mock("@workflow/world-postgres", () => ({
  createWorld: () => ({
    queue: () => Promise.resolve({ messageId: "m" }),
    start: () => {
      world.started += 1;
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    events: {
      subscribe: (
        runId: string,
        _afterSlot: number,
        _onEvent: () => void,
        options?: { readonly onError?: (cause: unknown) => void }
      ) => {
        const feed: Feed = {
          runId,
          onError: options?.onError,
          unsubscribed: false,
        };
        world.feeds.push(feed);
        return () => {
          feed.unsubscribed = true;
        };
      },
    },
    createQueueHandler: () => (request: Request) => {
      world.ran.push(request.url);
      return Promise.resolve(new Response("ran", { status: 200 }));
    },
    registerHandler: (_prefix: string, handler: Handler) => {
      world.direct = handler;
    },
  }),
}));

// The database's side of a hold, at its owning boundary: what was held and let go, in order. No
// queue to look in, so the release of a gone holder's jobs finds nothing to do.
vi.mock("@db/services/workflow-holds", () => ({
  deliveryHolds: () => ({
    hold: (messageId: string) => {
      world.holds.push(`hold ${messageId}`);
      return Promise.resolve();
    },
    letGo: (messageId: string) => {
      world.holds.push(`let go ${messageId}`);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  }),
  hasWorldQueue: () => Promise.resolve(false),
  releaseJobsOfGoneHolders: () => Promise.resolve([]),
}));

const { createWorld, handBackRuns } = await import("../workflow-world");

const forged = () =>
  new Request("http://attacker.example/.well-known/workflow/v1/flow", {
    method: "POST",
    headers: {
      "x-vqs-queue-name": "__eve_wkf_workflow_x",
      "x-vqs-message-id": "msg_1",
      "x-vqs-message-attempt": "1",
    },
    body: JSON.stringify({ runId: "wrun_1", runInput: { input: [] } }),
  });

describe("the workflow world's queue route", () => {
  it("runs nothing for a request from a socket, and says nothing about why", async () => {
    world.ran.length = 0;
    const route = createWorld().createQueueHandler("__eve_", () =>
      Promise.resolve()
    );
    const response = await route(forged());
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(world.ran).toEqual([]);
  });

  it("runs a delivery this process made itself, through the handler it registered", async () => {
    world.ran.length = 0;
    const created = createWorld();
    const route = created.createQueueHandler("__eve_", () => Promise.resolve());
    // What the framework does at startup: it hands the world the route's own handler.
    created.registerHandler("__eve_", route);
    const delivery = forged();
    const response = await world.direct?.(delivery);
    expect(response?.status).toBe(200);
    expect(world.ran).toEqual([delivery.url]);
  });

  it("cannot be talked into it by anything a request can say", async () => {
    world.ran.length = 0;
    const created = createWorld();
    const route = created.createQueueHandler("__eve_", () => Promise.resolve());
    created.registerHandler("__eve_", route);
    const looksDelivered = new Request(forged(), {
      headers: {
        "x-vqs-queue-name": "__eve_wkf_workflow_x",
        "x-vqs-message-id": "msg_1",
        "x-vqs-message-attempt": "1",
        "x-workflow-postgres-executor-job": "1",
        "x-eve-workflow-delivery": "1",
      },
    });
    expect((await route(looksDelivered)).status).toBe(404);
    expect(world.ran).toEqual([]);
  });
});

const delivery = (messageId: string) =>
  new Request("http://localhost/.well-known/workflow/v1/flow", {
    method: "POST",
    headers: { "x-vqs-message-id": messageId },
    body: "{}",
  });

describe("a restart, on the world's side (C4)", () => {
  it("takes no job before the framework has handed the queue its handler, so none goes over HTTP to a route that refuses it", async () => {
    world.started = 0;
    const created = createWorld();
    // What the framework does at boot: start, and only then register.
    await created.start();
    expect(world.started).toBe(0);
    created.registerHandler("__eve_", () =>
      Promise.resolve(new Response("ran"))
    );
    await vi.waitFor(() => {
      expect(world.started).toBe(1);
    });
  });

  it("holds a delivery's message while it runs, and lets it go when it returns", async () => {
    world.holds.length = 0;
    const created = createWorld();
    created.registerHandler("__eve_", () =>
      Promise.resolve(new Response("ran"))
    );
    const response = await world.direct?.(delivery("msg_running"));
    expect(await response?.text()).toBe("ran");
    expect(world.holds).toEqual(["hold msg_running", "let go msg_running"]);
  });

  it("on the way out ends every live run feed with its error, and refuses one asked for after", async () => {
    world.feeds.length = 0;
    const created = createWorld();
    created.registerHandler("__eve_", () =>
      Promise.resolve(new Response("ran"))
    );
    const errors: unknown[] = [];
    const onError = (cause: unknown) => {
      errors.push(cause);
    };
    created.events.subscribe?.("wrun_parked", 3, () => undefined, { onError });
    expect(world.feeds).toHaveLength(1);
    await handBackRuns();
    // A delivery that only waits for the next message is told at once, and stops.
    expect(errors).toHaveLength(1);
    expect(world.feeds[0]?.unsubscribed).toBe(true);
    created.events.subscribe?.("wrun_later", 0, () => undefined, { onError });
    expect(world.feeds).toHaveLength(1);
    await Promise.resolve();
    expect(errors).toHaveLength(2);
  });

  it("on the way out hands a delivery back to the queue rather than running it here", async () => {
    let ran = 0;
    const created = createWorld();
    created.registerHandler("__eve_", () => {
      ran += 1;
      return Promise.resolve(new Response("ran"));
    });
    await handBackRuns();
    const response = await world.direct?.(delivery("msg_late"));
    expect(ran).toBe(0);
    expect(response?.status).toBe(200);
    // What the queue reads as "deliver again now", on a new job the next process takes.
    expect(await response?.json()).toEqual({ timeoutSeconds: 0 });
  });

  it("waits, on the way out, for a delivery still running here", async () => {
    let finish: (() => void) | undefined;
    const created = createWorld();
    created.registerHandler(
      "__eve_",
      () =>
        new Promise<Response>((resolve) => {
          finish = () => {
            resolve(new Response("ran"));
          };
        })
    );
    const running = world.direct?.(delivery("msg_long"));
    let handedBack = false;
    const handing = handBackRuns().then(() => {
      handedBack = true;
      return handedBack;
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(handedBack).toBe(false);
    finish?.();
    await running;
    await handing;
    expect(handedBack).toBe(true);
  });

  it("is asked of a world made by another copy of this module, as the build makes one for the framework and one for the drain", async () => {
    vi.resetModules();
    const other = await import("../workflow-world");
    expect(other.handBackRuns).not.toBe(handBackRuns);
    let ran = 0;
    const created = other.createWorld();
    created.registerHandler("__eve_", () => {
      ran += 1;
      return Promise.resolve(new Response("ran"));
    });
    // The drain's copy asks; the framework's copy's world answers.
    await handBackRuns();
    const response = await world.direct?.(delivery("msg_other_copy"));
    expect(ran).toBe(0);
    expect(await response?.json()).toEqual({ timeoutSeconds: 0 });
  });
});
