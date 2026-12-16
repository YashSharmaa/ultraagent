/**
 * Watch links and taking over from one, on real SQL (decision SW3): a watch is minted once a job,
 * its token worked out again from the row and found by its hash alone; a hand-over open on the task
 * means none; their chat words are a hand-over's only once they take it over; of two taps on Take
 * over one wins; a hand-back makes it a watch again; and the worker's next step waits a take-over
 * out, takes the browser back once it is handed back, and learns what they pressed. Made-up people,
 * and the schema as the tree has it before the wave's migration.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  adoptLiveWatch,
  claimLiveHandoff,
  liveHandoffForToken,
  mintLiveHandoff,
  mintLiveWatch,
  noteLivePersonCommitted,
  openLiveHandoffOfUser,
  returnLiveWatch,
  settleLiveHandoff,
  takeLiveWatch,
  watchInteractionOf,
  watchTokenOf,
} from "@db/services/live-handoffs";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));

const { heldThroughTakeOver, takeOverWaited } =
  await import("@agent/lib/live/watch");

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-09T12:00:00Z");
let userId = "";
let conversationId = "";

function watchFor(taskId: string, browserSessionId: string) {
  return mintLiveWatch(database, {
    userId,
    workspaceId: "w",
    browserSessionId,
    taskId,
    conversationId,
    channel: "telegram",
    market: "us",
    now,
    linkMs: 60 * 60_000,
  });
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  ({ userId, conversationId } = await seedPerson(database, {
    chat: 6161,
    disclosedAt: new Date(now),
  }));
});

afterAll(async () => {
  await client.close();
});

describe("a watch link (SW3)", () => {
  it("is minted once a job, its token worked out from the row and found by its hash", async () => {
    const task = "11111111-1111-4111-8111-111111111111";
    const first = await watchFor(task, "local-chromium~a");
    const again = await watchFor(task, "local-chromium~a");
    expect(first?.fresh).toBe(true);
    expect(again?.fresh).toBe(false);
    expect(again?.row.id).toBe(first?.row.id);
    expect(again?.token).toBe(first?.token);
    expect(first?.token).toBe(await watchTokenOf(first?.row.id ?? ""));
    expect(first?.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const found = await liveHandoffForToken(database, first?.token ?? "");
    expect(found?.kind).toBe("watch");
    expect(found?.reason).toBe("person_asked");
    expect(found?.interactionId).toBe(watchInteractionOf(task));
    // Another browser of the same job gets none: the task's watch is its first browser's.
    await expect(watchFor(task, "local-chromium~b")).resolves.toBeUndefined();
  });

  it("is not minted while the task has a hand-over open", async () => {
    const task = "22222222-2222-4222-8222-222222222222";
    await mintLiveHandoff(database, {
      userId,
      workspaceId: "w",
      browserSessionId: "local-chromium~c",
      taskId: task,
      interactionId: "ask-1",
      conversationId,
      channel: "telegram",
      market: "us",
      reason: "captcha",
      now,
      linkMs: 10 * 60_000,
    });
    await expect(watchFor(task, "local-chromium~c")).resolves.toBeUndefined();
  });
});

describe("taking over from a watch (SW3)", () => {
  const task = "33333333-3333-4333-8333-333333333333";
  const session = "local-chromium~d";

  it("takes their chat words as a hand-over's only once they take it over, and one tap wins", async () => {
    const minted = await watchFor(task, session);
    if (!minted) throw new Error("no watch");
    const claim = await claimLiveHandoff(database, {
      token: minted.token,
      surface: "mini_app",
      mayMove: true,
      now,
      sessionMs: 60 * 60_000,
    });
    expect(claim.kind).toBe("opened");
    // Only watching: "stop" in the chat is an ordinary turn, not the end of a hand-over.
    const before = await openLiveHandoffOfUser(database, userId, "telegram");
    expect(before?.id === minted.row.id).toBe(false);
    const taken = await takeLiveWatch(database, {
      id: minted.row.id,
      now: now + 1000,
      sessionMs: 15 * 60_000,
    });
    expect(taken?.takenAt).not.toBeNull();
    await expect(
      takeLiveWatch(database, {
        id: minted.row.id,
        now: now + 1100,
        sessionMs: 15 * 60_000,
      })
    ).resolves.toBeUndefined();
    const after = await openLiveHandoffOfUser(database, userId, "telegram");
    expect(after?.id).toBe(minted.row.id);
  });

  it("is waited out by the worker's next step, which takes it back once handed back and learns what they pressed", async () => {
    const minted = await watchFor(task, session);
    if (!minted) throw new Error("no watch");
    await noteLivePersonCommitted(database, minted.row.id);
    let released = 0;
    const waiting = takeOverWaited(session, () => {
      released += 1;
      return Promise.resolve();
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    expect(released).toBe(0);
    const back = await returnLiveWatch(database, {
      row: minted.row,
      now: now + 5000,
      watchMs: 60 * 60_000,
      filled: 1,
    });
    expect(back?.takenAt).toBeNull();
    expect(back?.returnedAt).not.toBeNull();
    expect(back?.interactionId).toBe(watchInteractionOf(task));
    await expect(waiting).resolves.toEqual({ personCommitted: true });
    expect(released).toBe(1);
    // A hand-back racing another ending: only the row as it was read moves.
    await expect(
      returnLiveWatch(database, {
        row: minted.row,
        now: now + 6000,
        watchMs: 60 * 60_000,
      })
    ).resolves.toBeUndefined();
  });

  it("is never taken back while a hand-over the worker asked for is open on it", async () => {
    const minted = await watchFor(task, session);
    if (!minted) throw new Error("no watch");
    const adopted = await adoptLiveWatch(database, {
      id: minted.row.id,
      interactionId: "ask-2",
      reason: "login",
      now: now + 7000,
      sessionMs: 15 * 60_000,
    });
    expect(adopted?.interactionId).toBe("ask-2");
    expect(adopted?.takenAt).not.toBeNull();
    await expect(
      takeOverWaited(session, () => Promise.resolve())
    ).resolves.toBeUndefined();
    await settleLiveHandoff(database, {
      id: minted.row.id,
      to: "returned",
      now: now + 8000,
    });
  });

  it("says the browser is theirs while a take-over holds it, and no longer once handed back or past its session (FS6)", async () => {
    const held = "44444444-4444-4444-8444-444444444444";
    const browser = "local-chromium~f";
    const minted = await watchFor(held, browser);
    if (!minted) throw new Error("no watch");
    const claim = await claimLiveHandoff(database, {
      token: minted.token,
      surface: "mini_app",
      mayMove: true,
      now,
      sessionMs: 60 * 60_000,
    });
    expect(claim.kind).toBe("opened");
    // Only watching holds nothing.
    await expect(heldThroughTakeOver(browser, now + 500)).resolves.toBe(false);
    const taken = await takeLiveWatch(database, {
      id: minted.row.id,
      now: now + 1000,
      sessionMs: 15 * 60_000,
    });
    expect(taken?.takenAt).not.toBeNull();
    // Theirs past the worker's 20 seconds, so a job that ends now leaves it with them.
    await expect(heldThroughTakeOver(browser, now + 25_000)).resolves.toBe(
      true
    );
    // Not once its session is over, whatever the row still says.
    await expect(heldThroughTakeOver(browser, now + 16 * 60_000)).resolves.toBe(
      false
    );
    await returnLiveWatch(database, {
      row: minted.row,
      now: now + 30_000,
      watchMs: 60 * 60_000,
    });
    await expect(heldThroughTakeOver(browser, now + 31_000)).resolves.toBe(
      false
    );
  });

  it("takes nothing back for a browser no watch holds", async () => {
    await expect(
      takeOverWaited("local-chromium~nobody", () => Promise.resolve())
    ).resolves.toBeUndefined();
  });
});
