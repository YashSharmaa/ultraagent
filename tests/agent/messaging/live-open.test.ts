/**
 * Opening a live view, on real SQL (findings 31, 43 and 193; decision A2B6): a watch link's first
 * open tells the chat "Not you?" as a hand-over's does; a Mini App launch whose sign has gone
 * stale opens as a web link would, not as a link that has gone; and a watch whose job named no
 * site answers to the site its browser is on, so a stop of that site ends it. Made-up people, a
 * channel and a browser that only answer what they are asked.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type {
  RouteHandlerArgs,
  WebSocketMessage,
  WebSocketPeer,
} from "eve/channels";
import { z } from "zod";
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
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import type { LiveStream, LiveView } from "@core/ports/browser-live";
import { backgroundTasks } from "@db/schema/tasks";
import {
  liveHandoffForToken,
  mintLiveHandoff,
  mintLiveWatch,
  readLiveHandoff,
} from "@db/services/live-handoffs";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  plane?: ControlPlane;
  /** Where the browser is, as its navigations say. */
  page: string;
  /** What the channel says of a Mini App launch's sign. */
  appOpen:
    | { readonly ok: true }
    | { readonly ok: false; readonly code: string };
  readonly said: { readonly key: string; readonly body: string }[];
  /** The live view the browser opens, where a case draws one. */
  liveView?: LiveView | undefined;
}
const state = vi.hoisted((): Hoisted => ({
  page: "https://www.example-store.test/cabins",
  appOpen: { ok: true },
  said: [],
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: state.plane, signoffs: [] }),
    },
    stackFor: () => ({
      browser: {
        navigations: async function* () {
          yield { url: state.page, at: new Date().toISOString() };
        },
        openLiveView: () =>
          state.liveView
            ? Promise.resolve(state.liveView)
            : Promise.reject(new Error("No live view.")),
      },
      channel: {
        verifyAppOpen: async () => state.appOpen,
      },
    }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  },
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly key: string; readonly body: string }) => {
    state.said.push({ key: input.key, body: input.body });
    return "landed";
  },
}));

const { default: live } = await import("@agent/channels/live");
const { liveWithdrawnCode } = await import("@agent/lib/live/offer");

const declarations = adapterRegistry.map((each) => each.handling);

/** Every market at `internal`, where the founders watch and take over (FD1). */
function planeAt(stops: ControlPlane["browser"]["stops"] = []) {
  const markets = Object.fromEntries(
    Object.entries(controlPlane.markets).map(([id, market]) => [
      id,
      { ...market, status: "internal" as const },
    ])
  );
  const { plane } = buildEffectiveControlPlane({
    file: {
      ...controlPlane,
      markets,
      browser: { ...controlPlane.browser, stops },
    },
    declarations,
    layers: [],
  });
  return plane;
}

const client = new PGlite();
const database = drizzle(client);
let chat = 7100;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.plane = planeAt();
  state.page = "https://www.example-store.test/cabins";
  state.appOpen = { ok: true };
  state.said.length = 0;
  state.liveView = undefined;
});

/** A person with a browser job, on Telegram. */
async function aJob() {
  chat += 1;
  const { userId, conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(),
  });
  const taskId = randomUUID();
  await seedJob(database, {
    id: taskId,
    conversationId,
    userId,
    label: "A cabin for Saturday",
    createdAt: new Date(),
  });
  return { userId, conversationId, taskId };
}

async function aWatch() {
  const job = await aJob();
  const minted = await mintLiveWatch(database, {
    ...job,
    workspaceId: "w",
    browserSessionId: `local-chromium~${job.taskId}`,
    channel: "telegram",
    market: "us",
    now: Date.now(),
    linkMs: 60 * 60_000,
  });
  if (!minted) throw new Error("No watch was minted.");
  return minted;
}

/** What the open answers, as far as these cases read it. */
const answerSchema = z.looseObject({
  gone: z.boolean().optional(),
  id: z.string().optional(),
  key: z.string().optional(),
});

async function open(token: string, body: { readonly initData?: string } = {}) {
  const route = live.routes.find(
    (candidate) =>
      candidate.transport !== "websocket" &&
      candidate.method === "POST" &&
      candidate.path === "/live/:token/open"
  );
  if (!route || route.transport === "websocket") {
    throw new Error("The open route is unavailable.");
  }
  const response = await route.handler(
    new Request(`https://assistant.example/live/${token}/open`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    }),
    // SAFETY: opening reads the token and hands `to` on to an ending, which none of these reach.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The two parts the route reads.
    { params: { token }, to: () => undefined } as never as RouteHandlerArgs
  );
  return answerSchema.parse(await response.json());
}

describe("a watch link's first open (finding 193)", () => {
  it("tells their chat once that it was opened, as a hand-over's does", async () => {
    const watch = await aWatch();
    const answer = await open(watch.token);
    expect(answer.gone).toBeUndefined();
    const lines = state.said.filter((line) => line.key.endsWith(":opened"));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.body).toBe(
      (state.plane ?? controlPlane).copy.liveView.notYouText
    );
  });
});

describe("a Mini App launch whose sign has gone stale (finding 31)", () => {
  it("opens as a web link would, not as a link that has gone", async () => {
    const job = await aJob();
    const minted = await mintLiveHandoff(database, {
      ...job,
      workspaceId: "w",
      browserSessionId: `local-chromium~${job.taskId}`,
      interactionId: "ask-1",
      channel: "telegram",
      market: "us",
      reason: "login",
      now: Date.now(),
      linkMs: 10 * 60_000,
    });
    state.appOpen = { ok: false, code: "stale" };
    const answer = await open(minted.token, { initData: "auth_date=1" });
    expect(answer.gone).toBeUndefined();
    const row = await liveHandoffForToken(database, minted.token);
    expect(row?.surface).toBe("web");
  });

  it("is still refused when the sign belongs to someone else", async () => {
    const job = await aJob();
    const minted = await mintLiveHandoff(database, {
      ...job,
      workspaceId: "w",
      browserSessionId: `local-chromium~${job.taskId}`,
      interactionId: "ask-2",
      channel: "telegram",
      market: "us",
      reason: "login",
      now: Date.now(),
      linkMs: 10 * 60_000,
    });
    state.appOpen = { ok: false, code: "wrong_user" };
    expect(await open(minted.token, { initData: "auth_date=1" })).toEqual({
      gone: true,
    });
  });
});

describe("a watch on a site that was stopped (finding 43)", () => {
  it("answers to the site its browser is on when the job named none", async () => {
    const watch = await aWatch();
    const row = await liveHandoffForToken(database, watch.token);
    if (!row) throw new Error("The watch is gone.");
    expect(await liveWithdrawnCode(row)).toBeUndefined();
    state.plane = planeAt([
      {
        domain: "example-store.test",
        policy: "blocked",
        reason: "blocked",
        at: new Date().toISOString(),
      },
    ]);
    expect(await liveWithdrawnCode(row)).toBeDefined();
  });
});

/** A part of a stream with nothing to say: it ends at once. */
function nothing<T>(): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.resolve({ done: true, value: undefined }),
    }),
  };
}

/**
 * A stream that draws nothing until `end` is called, as a browser's does until it closes: its
 * frames end then, and every other part has nothing to say.
 */
function aStream() {
  const closed = Promise.withResolvers<undefined>();
  const stream: LiveStream = {
    frames: () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await closed.promise;
          return { done: true, value: undefined };
        },
      }),
    }),
    focus: nothing,
    signals: nothing,
    notices: nothing,
    tap: () => Promise.resolve(),
    touch: () => Promise.resolve(),
    insertText: () => Promise.resolve(),
    key: () => Promise.resolve(),
    scroll: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    ack: () => undefined,
    back: () => Promise.resolve(),
    pressedCommit: () => null,
    personFilled: () => 0,
    close: () => Promise.resolve(),
  };
  return {
    stream,
    end: () => {
      closed.resolve(undefined);
    },
  };
}

/** A phone's socket on the watch they opened, as Eve hands the route its hooks. */
async function aSocket(opened: { readonly id: string; readonly key: string }) {
  const route = live.routes.find(
    (candidate) =>
      candidate.transport === "websocket" && candidate.path === "/live/v/:id/ws"
  );
  if (route?.transport !== "websocket") {
    throw new Error("The socket route is unavailable.");
  }
  const hooks = await route.handler(
    new Request(`https://example.com/live/v/${opened.id}/ws`, {
      headers: { origin: "https://example.com" },
    }),
    // SAFETY: the socket reads its id and hands `to` on to an ending, which this case does not reach.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The two parts the route reads.
    {
      params: { id: opened.id },
      to: () => undefined,
    } as never as RouteHandlerArgs
  );
  const sent: string[] = [];
  const fake = {
    send(data: string) {
      sent.push(data);
    },
    close() {
      // Closed: nothing more reaches it.
    },
    terminate() {
      // Cut: nothing more reaches it.
    },
  };
  // SAFETY: the socket sends text to its peer, closes and cuts it, and reads nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The three parts the socket uses.
  const peer = fake as never as WebSocketPeer;
  await hooks.open?.(peer);
  const hello = JSON.stringify({
    t: "hello",
    key: opened.key,
    w: 390,
    h: 844,
    dpr: 2,
  });
  // SAFETY: the socket reads a message's text alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The one part the socket reads.
  const message = { text: () => hello } as never as WebSocketMessage;
  await hooks.message?.(peer, message);
  return { hooks, peer, sent };
}

describe("a watch whose job ends (SW3)", () => {
  it("tells the phone it ended when the job's browser closes before the next look", async () => {
    const watch = await aWatch();
    const drawn = aStream();
    state.liveView = { kind: "stream", stream: drawn.stream };
    const answer = await open(watch.token);
    const opened = { id: answer.id ?? "", key: answer.key ?? "" };
    const socket = await aSocket(opened);
    try {
      await vi.waitFor(() => {
        expect(socket.sent).toContain(
          JSON.stringify({ t: "mode", mode: "watch" })
        );
      });
      // The job ends, and its browser closes with it, inside the socket's 3-second look.
      await database
        .update(backgroundTasks)
        .set({ status: "done" })
        .where(eq(backgroundTasks.id, watch.row.taskId));
      drawn.end();
      await vi.waitFor(
        () => {
          expect(socket.sent).toContain(
            JSON.stringify({ t: "ended", how: "ended" })
          );
        },
        { timeout: 1500 }
      );
      expect((await readLiveHandoff(database, opened.id))?.state).not.toBe(
        "opened"
      );
    } finally {
      await socket.hooks.close?.(socket.peer, { code: 1000 });
    }
  });
});
