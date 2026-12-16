/**
 * A quick recommendation job sends at most 3 messages in all (FRS2, the cofounder's test of
 * 2026-11-15: "on it", a board, the browser's screen and a five-bubble answer). On real SQL, the
 * real Telegram adapter and a fake Bot API: while the job runs its 12 seconds, beside another
 * errand of theirs, the job's card, the browser's screen and the board send nothing; then the page
 * goes, and its answer, held to the founders' shape beside a page, is one bubble. Made-up people
 * and places.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { bubbleCap } from "@config/settings";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { handBackBubbles } from "@core/orchestration/fan-in";
import type { PageSnapshot } from "@core/ports/browser";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import { createErrand } from "@db/services/errands";
import { readTask } from "@db/services/tasks";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
  telegramComposition,
} from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them: a
// closed-beta tester there is told and guarded as everyone else is (CBT2), which its own tests hold.
vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

// The boundary's browser step off: the page's view is as v0.33.7 read it, its words as written.
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  boundaryOn: () => Promise.resolve(false),
}));

const { refreshJobCard } = await import("@agent/lib/orchestration/status");
const { refreshBoard } = await import("@agent/lib/messaging/board");
const { noteScreen } =
  await import("@agent/subagents/browser-agent/lib/screen");
const { viewOf } = await import("@agent/subagents/browser-agent/lib/reading");
const { sendOwed } = await import("@agent/lib/messaging/delivery");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");

const client = new PGlite();
const database = drizzle(client);
const token = "777002:quick-job-test-token-never-to-appear";
const chat = 6161;
const quickJob = "5a1b2c3d-0000-4000-8000-000000000011";
const longJob = "5a1b2c3d-0000-4000-8000-000000000012";
const start = Date.parse("2026-11-16T01:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
let fake: FakeTelegram;
let conversationId = "";
let userId = "";

function at(seconds: number) {
  vi.setSystemTime(start + seconds * 1000);
}

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Everything that reached their chat: words and pictures. */
const toThem = () =>
  [
    ...fake.callsTo("sendMessage"),
    ...fake.callsTo("sendPhoto"),
    ...fake.callsTo("sendMediaGroup"),
  ].filter((call) => call.params.chat_id === String(chat));

const listing: PageSnapshot = {
  url: "https://spots.example/city-centre/meeting",
  title: "Meeting spots in the city centre",
  text: "Brew Lab, quiet, A$5.50. The Reading Room, booths, A$23. Hearth Café, back room, A$14.",
  elements: [],
  fingerprint: "listing",
  signals: {
    captcha: false,
    twoFactor: false,
    login: false,
    blocked: false,
    legalNotice: false,
    canvas: false,
  },
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  const { telegram, composition: base } = telegramComposition(fake, token);
  const us = controlPlane.markets.us;
  if (!us) throw new Error("no us market");
  // The founders' standing (FD1): the screen and the board both on.
  const plane = buildEffectiveControlPlane({
    file: {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: {
          ...us,
          status: "internal",
          features: { ...us.features, nowBoard: true, liveScreen: true },
        },
      },
    },
    declarations,
    layers: [],
  }).plane;
  state.composition = {
    ...base,
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      channel: telegram,
      authorize: () => Promise.resolve({ outcome: "allow" }),
      available: () => Promise.resolve(false),
      media: {
        normalizeImage: (request: { readonly bytes: Uint8Array }) =>
          Promise.resolve({
            bytes: request.bytes,
            mediaType: "image/jpeg",
            width: 780,
            height: 1600,
            droppedFrames: 0,
          }),
      },
      browser: {
        capture: () => Promise.reject(new Error("no capture in this test")),
      },
    }),
  };
  ({ userId, conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(start - 60 * 60_000),
  }));
  // Another errand of theirs, open a while: with the quick job, two are open.
  for (const [id, label, kind, since] of [
    [longJob, "Flat hunt", "research", -20 * 60],
    [quickJob, "Meeting spots", "browser", 0],
  ] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they began.
    await seedJob(database, {
      id,
      conversationId,
      userId,
      label,
      kind,
      createdAt: new Date(start + since * 1000),
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each its own errand, as 7A gives them.
    await createErrand(database, {
      conversationId,
      userId,
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      kind: "job",
      sourceId: id,
      label,
      now: start + since * 1000,
    });
  }
});

afterAll(async () => {
  vi.useRealTimers();
  await fake.close();
  await client.close();
});

describe("a quick recommendation job (FRS2)", { timeout: 30_000 }, () => {
  it("sends its first line, its page and one answer: 3 messages in all", async () => {
    const conversation = {
      channel: "telegram" as const,
      conversationId: String(chat),
    };
    // 1. The "on it" line, start_task's first line, as the turn sends it.
    await sendOwed({
      conversationId,
      conversation,
      market: "us",
      subjectHash: "h",
      key: "turn-1:reply:0",
      body: "I'll find a few good spots for that.",
      bubbles: ["I'll find a few good spots for that."],
    });
    expect(toThem()).toHaveLength(1);

    // While it runs, with the chat quiet past the board's 20 s: the card, the screen and the
    // board each look, and none of them sends a thing.
    const task = await readTask(database, quickJob);
    if (!task) throw new Error("no task");
    const context = toolContextFor({
      auth: { current: taskWorkerAuth(task), initiator: null },
    });
    for (const seconds of [4, 8, 12]) {
      at(seconds);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One moment of the job at a time.
      await noteScreen(
        context,
        "local-chromium~q1",
        // oxlint-disable-next-line eslint/no-await-in-loop -- The page's one view, as the tools hand it on.
        await viewOf(context, listing, "local-chromium~q1"),
        {
          taken: { bytes: new Uint8Array(64), mediaType: "image/png" },
        }
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As the card's tick would.
      await refreshJobCard(quickJob);
    }
    at(25);
    await expect(refreshBoard(conversationId)).resolves.toBe("off");
    await pause(500);
    expect(toThem()).toHaveLength(1);

    // 2 and 3. The page goes as its card (one picture), then the answer, held to the shape beside
    // a page: the answer alone, in one bubble of 30 words at most.
    const answer = handBackBubbles({
      why: "Brew Lab on Lonsdale St is the quietest for a work chat, with big tables and fast wifi. The Reading Room suits a meeting after five, and Hearth Café has a back room.",
      notes: [],
      cap: { ...bubbleCap, bubbles: 1 },
    });
    expect(answer.bubbles).toHaveLength(1);
    await sendOwed({
      conversationId,
      conversation,
      market: "us",
      subjectHash: "h",
      key: `proactive:result:${quickJob}:page`,
      body: "[page] Meeting spots",
      bubbles: [],
      file: {
        name: "page.png",
        mediaType: "image/png",
        bytes: new Uint8Array(64),
        caption: "Meeting spots in the city centre",
      },
    });
    await sendOwed({
      conversationId,
      conversation,
      market: "us",
      subjectHash: "h",
      key: `proactive:result:${quickJob}`,
      body: answer.bubbles.join("\n"),
      bubbles: answer.bubbles,
    });
    expect(toThem()).toHaveLength(3);
  });
});
