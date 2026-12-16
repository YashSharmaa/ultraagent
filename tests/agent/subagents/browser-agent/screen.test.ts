/**
 * The browser's own screen in the chat (decision SW4, GAP-03, B-01, B-11), on real SQL, the real
 * Telegram adapter and a fake Bot API: a job's browser is one picture that is sent once and then
 * changed in place, a frame that looks the same as the last is skipped, the caption is code's own
 * words, [Stop] and [Open page] (or [Open the store] on a cart) go under it, and it stops changing
 * for good at the payment step. At beta it does not show at all. Made-up people and pages, and the
 * schema as the tree has it before the wave's migration.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { PageElement, PageSnapshot } from "@core/ports/browser";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import { readLiving } from "@db/services/living";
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
import { oneReplySwitch } from "@tests/helpers/one-reply-switch";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

// A browser run's state outside eve's own runtime, as the milestone tests hold it, so the job's
// booking flow (PCM16) is read from the run as a worker's tools leave it.
vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them: a
// closed-beta tester there is told and guarded as everyone else is (CBT2), which its own tests hold.
vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal()
  )
);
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

// The boundary's browser step off: each page's view is as v0.33.7 read it, its words as written.
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  boundaryOn: () => Promise.resolve(false),
}));

const { noteScreen: noteView } =
  await import("@agent/subagents/browser-agent/lib/screen");
const { viewOf } = await import("@agent/subagents/browser-agent/lib/reading");

/** A step on a page, through the page's one view, as the tools hand it on (SCV-PV7). */
async function noteScreen(
  ...[on, id, page, options]: [
    Parameters<typeof noteView>[0],
    string,
    PageSnapshot,
    Parameters<typeof noteView>[3]?,
  ]
) {
  return noteView(on, id, await viewOf(on, page, id), options);
}
const { milestoneOfPage } = await import("@core/browser/milestone");
const { updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");

const client = new PGlite();
const database = drizzle(client);
const token = "777001:screen-test-token-never-to-appear";
const chat = 5151;
const rootId = "6b1c2d3e-4f50-4a61-8b72-0123456789cd";
const start = Date.parse("2026-11-09T11:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
let fake: FakeTelegram;
let now = start;

function at(seconds: number) {
  now = start + seconds * 1000;
  vi.setSystemTime(now);
}

/** A picture whose 16×16 grey shade is one of two, so a change is a change. */
function picture(shade: "light" | "dark" | "split") {
  return new Uint8Array([
    shade === "light" ? 1 : shade === "dark" ? 2 : 3,
    ...Array.from({ length: 63 }, () => 0),
  ]);
}

function sampleOf(bytes: Uint8Array) {
  const kind = bytes[0];
  const rgba = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const value = kind === 1 ? 240 : kind === 2 ? 20 : x < 8 ? 240 : 20;
      const cell = (y * 16 + x) * 4;
      rgba.set([value, value, value, 255], cell);
    }
  }
  return { width: 16, height: 16, rgba };
}

let refs = 0;
function element(role: string, name: string, extra: Partial<PageElement> = {}) {
  refs += 1;
  return { ref: `e${String(refs)}`, role, name, ...extra };
}

function reading(
  url: string,
  title: string,
  text: string,
  elements: readonly PageElement[]
): PageSnapshot {
  return {
    url,
    title,
    text,
    elements,
    fingerprint: `${url}:${String(elements.length)}`,
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
  };
}

const results = reading(
  "https://www.valisetta.example/search?q=cabin",
  "Search: cabin – Valisetta",
  "Cabin Pro ₹14,999",
  [element("button", "Add to cart")]
);
const product = reading(
  "https://www.valisetta.example/products/cabin-pro",
  "Cabin Pro – Valisetta",
  "Cabin Pro ₹14,999 In stock",
  [element("button", "Add to cart")]
);
const cart = reading(
  "https://www.valisetta.example/cart",
  "Your cart – Valisetta",
  "Cabin Pro ₹14,999 Subtotal ₹14,999",
  [element("button", "Check out")]
);
const payment = reading(
  "https://www.valisetta.example/checkouts/cn/abc/payment",
  "Payment – Valisetta",
  "Payment method Total ₹14,999",
  [
    element("textbox", "Card number", { fieldKind: "cc-number", secret: true }),
    element("button", "Pay now"),
  ]
);

function composition(status: "internal" | "beta") {
  const { telegram, composition: base } = telegramComposition(fake, token);
  const us = controlPlane.markets.us;
  if (!us) throw new Error("no us market");
  // As a deploy sets a market's standing: the file itself, under the founders' overlay (FD1).
  const plane = buildEffectiveControlPlane({
    file: {
      ...controlPlane,
      markets: { ...controlPlane.markets, us: { ...us, status } },
    },
    declarations,
    layers: [],
  }).plane;
  return {
    ...base,
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      channel: telegram,
      media: {
        normalizeImage: (request: { readonly bytes: Uint8Array }) =>
          Promise.resolve({
            bytes: request.bytes,
            mediaType: "image/jpeg",
            width: 780,
            height: 1600,
            droppedFrames: 0,
            sample: sampleOf(request.bytes),
          }),
      },
      browser: {
        capture: () => Promise.reject(new Error("no capture in this test")),
      },
    }),
  };
}

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * The screen's sends settle in the background: wait for them, and then for what it writes down
 * after a send, so the clock this test holds still is only moved once the frame is done.
 */
async function drawn(check: () => boolean) {
  for (let tries = 0; tries < 800; tries += 1) {
    if (check()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The last look, then out.
      await pause(200);
      return;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
    await pause(10);
  }
  throw new Error("timed out waiting for the screen");
}

const photos = () =>
  fake
    .callsTo("sendPhoto")
    .filter((call) => call.params.chat_id === String(chat));
const swaps = () => fake.callsTo("editMessageMedia");
/** What a swap of the picture said under it. */
const mediaOf = (index: number) =>
  z
    .object({ caption: z.string().optional() })
    .parse(JSON.parse(z.string().parse(swaps()[index]?.params.media)));

let context: ReturnType<typeof toolContextFor>;
let conversationId = "";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  state.composition = composition("internal");
  const seeded = await seedPerson(database, {
    chat,
    disclosedAt: new Date(start),
  });
  conversationId = seeded.conversationId;
  const { userId } = seeded;
  await seedJob(database, {
    id: rootId,
    conversationId,
    userId,
    label: "Cabin bag under ₹16,000",
    kind: "browser",
    // Started 15 s before the clock below, so its frames are past a short job's wait (FRS2).
    createdAt: new Date(start - 15_000),
  });
  const task = await readTask(database, rootId);
  if (!task) throw new Error("no task");
  context = toolContextFor({
    auth: { current: taskWorkerAuth(task), initiator: null },
  });
});

afterAll(async () => {
  vi.useRealTimers();
  await fake.close();
  await client.close();
});

describe("the screen is a picture while the job works (PCM5, PCM16)", () => {
  it("a choose question's results and product pages on Telegram at internal: no frame, no message, though the screen shows there", async () => {
    oneReplySwitch.on = false;
    at(5);
    await expect(
      noteScreen(context, "local-chromium~s1", results, {
        milestone: milestoneOfPage(results),
        taken: { bytes: picture("light"), mediaType: "image/png" },
      })
    ).resolves.toBe(false);
    // A plain look at a page, as every step that is no milestone asks for one (SW4).
    await expect(
      noteScreen(context, "local-chromium~s1", product)
    ).resolves.toBe(false);
    await pause(600);
    expect(photos()).toEqual([]);
    expect(swaps()).toEqual([]);
    oneReplySwitch.on = undefined;
  });
});

describe(
  "the browser's own screen in the chat (SW4)",
  { timeout: 20_000 },
  () => {
    // The screen as a market listed in `oneReply.offIn` has it: where one reply holds, its first
    // frame never goes (ONR6, "the browser's screen sends no first frame"), as the first case shows.
    // The job is in a booking flow as its run holds it (a yes to book at a total, WQ3), so a
    // picture of where its browser is may go at all (PCM16).
    beforeAll(() => {
      oneReplySwitch.on = true;
      updateRun("local-chromium~s1", (run) => ({
        ...run,
        bookPending: { site: "valisetta.example", total: "₹14,999" },
      }));
    });
    afterAll(() => {
      oneReplySwitch.on = undefined;
    });

    it("sends no frame of the screen where one reply holds, past a short job's 15 s as well (ONR6)", async () => {
      // 16 s into the job, a second before the clock the next cases start from.
      at(1);
      await noteScreen(context, "local-chromium~s1", results, {
        milestone: milestoneOfPage(results),
        taken: { bytes: picture("light"), mediaType: "image/png" },
      });
      await pause(600);
      expect(photos()).toEqual([]);
      expect(swaps()).toEqual([]);
      oneReplySwitch.on = false;
    });

    it("sends nothing while the job is younger than a short job's 15 s, as its text card (FRS2)", async () => {
      at(-10);
      await noteScreen(context, "local-chromium~s1", results, {
        milestone: milestoneOfPage(results),
        taken: { bytes: picture("light"), mediaType: "image/png" },
      });
      await pause(600);
      expect(photos()).toHaveLength(0);
      expect(swaps()).toHaveLength(0);
    });

    it("goes once, as a picture with code's own words, Stop and Open page", async () => {
      at(5);
      const milestone = milestoneOfPage(results);
      await expect(
        noteScreen(context, "local-chromium~s1", results, {
          milestone,
          taken: { bytes: picture("light"), mediaType: "image/png" },
        })
      ).resolves.toBe(true);
      await drawn(() => photos().length === 1);
      const [sent] = photos();
      const caption = z.string().parse(sent?.params.caption);
      expect(caption).toContain("Cabin bag under ₹16,000 · 0:20");
      expect(caption).toContain(
        'On valisetta.example, the results for "cabin".'
      );
      expect(caption).toContain("Nothing is confirmed yet.");
      const markup = z.string().parse(sent?.params.reply_markup);
      expect(markup).toContain('"callback_data":"c:t:6b1c2d3e:stop"');
      expect(markup).toContain("https://www.valisetta.example/search?q=cabin");
      // The screen is the job's card where it shows: LM5's text card settles with nothing sent.
      const card = await readLiving(database, {
        conversationId,
        kind: "job",
        subjectId: rootId,
      });
      expect(card?.status).toBe("settled");
      expect(card?.providerMessageId).toBeNull();
    });

    it("changes in place for a new page, and not for the same frame again", async () => {
      at(10);
      await noteScreen(context, "local-chromium~s1", product, {
        milestone: milestoneOfPage(product),
        taken: { bytes: picture("dark"), mediaType: "image/png" },
      });
      await drawn(() => swaps().length === 1);
      expect(photos()).toHaveLength(1);
      const media = mediaOf(0);
      expect(media.caption).toContain("the product page for Cabin Pro");
      at(15);
      await noteScreen(context, "local-chromium~s1", product, {
        milestone: milestoneOfPage(product),
        taken: { bytes: picture("dark"), mediaType: "image/png" },
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      expect(swaps()).toHaveLength(1);
    });

    it("says Open the store on a page of their session, never the cart's own address", async () => {
      at(20);
      await noteScreen(context, "local-chromium~s1", cart, {
        milestone: milestoneOfPage(cart),
        taken: { bytes: picture("split"), mediaType: "image/png" },
      });
      await drawn(() => swaps().length === 2);
      const markup = z.string().parse(swaps()[1]?.params.reply_markup);
      expect(markup).toContain(
        '"text":"Open the store","url":"https://valisetta.example/"'
      );
      expect(markup).not.toContain("/cart");
    });

    it("stops changing for good at the payment step", async () => {
      at(25);
      await noteScreen(context, "local-chromium~s1", payment, {
        milestone: milestoneOfPage(payment),
        taken: { bytes: picture("light"), mediaType: "image/png" },
      });
      await drawn(() => swaps().length === 3);
      const media = mediaOf(2);
      expect(media.caption).toContain(
        "card details only ever go in on your own device"
      );
      expect(media.caption).toContain("Nothing is paid or confirmed yet.");
      at(30);
      await noteScreen(context, "local-chromium~s1", results, {
        taken: { bytes: picture("dark"), mediaType: "image/png" },
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      expect(swaps()).toHaveLength(3);
      expect(photos()).toHaveLength(1);
    });
  }
);

describe("at beta", () => {
  it("does not show: the milestone pictures go as before", async () => {
    state.composition = composition("beta");
    const second = await readTask(database, rootId);
    if (!second) throw new Error("no task");
    const other = toolContextFor({
      auth: {
        current: {
          ...taskWorkerAuth(second),
          attributes: {
            ...taskWorkerAuth(second).attributes,
            rootId: "7c2d3e4f-5061-4b72-8c83-123456789abc",
          },
        },
        initiator: null,
      },
    });
    await expect(
      noteScreen(other, "local-chromium~s2", results, {
        milestone: milestoneOfPage(results),
        taken: { bytes: picture("light"), mediaType: "image/png" },
      })
    ).resolves.toBe(false);
  });
});
