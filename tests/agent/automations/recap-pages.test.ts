/**
 * The weekly recap's sweep reads every conversation with standing work, a page a sweep (cold audit
 * 136, B2V13): it carries the last id it read to the next sweep, and starts again at the beginning
 * after a short page. The page itself (`standingConversations`, real SQL) is held in
 * `tests/db/proactive-help-rotation.test.ts`; here the sweep's own cursor is, with each
 * conversation stood in for as one with nothing to recap.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Database from "@db";
import type * as Automations from "@db/services/automations";
import type * as Proactive from "@db/services/proactive";

const state = vi.hoisted(() => ({
  afters: new Array<string | undefined>(),
  pages: new Array<string[]>(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/automations", async (original) => ({
  ...(await original<typeof Automations>()),
  standingConversations: async (
    _database: typeof Database.db,
    input: { readonly limit: number; readonly after?: string | undefined }
  ) => {
    state.afters.push(input.after);
    return state.pages.shift() ?? [];
  },
}));
// Nothing to recap for anyone: each conversation reads as gone.
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<typeof Proactive>()),
  readConversationForProactive: async () => undefined,
}));

const { sweepRecaps } = await import("@agent/lib/automations/recap");

/** A full page: as many ids as one sweep reads. */
function page(from: number) {
  return Array.from(
    { length: 500 },
    (_, index) => `conversation-${String(from + index).padStart(5, "0")}`
  );
}

beforeEach(() => {
  state.afters = [];
  state.pages = [];
});

describe("the weekly recap's sweep, page by page (cold audit 136, B2V13)", () => {
  it("starts the next sweep after the last one read, and again from the start after a short page", async () => {
    state.pages = [page(0), page(500), ["conversation-01000"], page(0)];
    await sweepRecaps();
    await sweepRecaps();
    await sweepRecaps();
    await sweepRecaps();
    expect(
      state.afters,
      "the recap sweep read the same first page every time, so past 500 conversations the rest never got their recap"
    ).toEqual([
      undefined,
      "conversation-00499",
      "conversation-00999",
      undefined,
    ]);
  });
});
