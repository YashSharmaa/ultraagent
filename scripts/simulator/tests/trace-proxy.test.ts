import { describe, expect, it } from "vitest";
import type { LiveBudget } from "../../lib/live-budget";
import {
  backgroundMarkers,
  lookBackMarkers,
  noteTakerMarker,
} from "../../lib/off-turn";
import {
  hasToolsOff,
  loggablePath,
  startTraceProxy,
  startedSince,
  withoutSecondTries,
} from "../trace-proxy";
import type { WireMark, WireRecord } from "../trace-proxy";

// A record has more on it, and these are what tells a second try from another call.
const call = (at: number, more: Partial<WireRecord> = {}) =>
  // SAFETY: `withoutSecondTries` reads only these fields of a record.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only what this reads.
  ({
    at,
    path: "/v1/responses",
    model: "m",
    inputChars: 100,
    status: 200,
    ...more,
  }) as WireRecord;

/** The vendor, answering at once: what reaches it is counted, and nothing leaves this machine. */
const vendor: typeof fetch = () =>
  Promise.resolve(
    new Response(
      'event: response.completed\ndata: {"type":"response.completed"}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } }
    )
  );

/** A budget that is never reached, in front of that vendor: all the proxy asks of one. */
const budget: LiveBudget = {
  limitUsd: 1,
  spentUsd: () => 0,
  reached: () => false,
  note: () => undefined,
  noteUsd: () => undefined,
  noteQuotaGone: () => undefined,
  noteKeyRefused: () => undefined,
  refusedKeys: () => new Map(),
  guard: () => vendor,
  asVendor: () => vendor,
  summary: () => "",
};

/** A model request's body, as the server sends one. */
const bodyOf = (text: string) =>
  JSON.stringify({ model: "m", input: [{ role: "user", content: text }] });

describe("what counts as one model call", () => {
  it("folds a second try into the call it is a second try of", () => {
    expect(
      withoutSecondTries([call(1000), call(4500)]).map(({ at }) => at)
    ).toEqual([1000]);
  });

  it.each([
    ["a next turn, later on", call(9000)],
    ["a call straight after", call(1500)],
    ["what a different model was asked", call(4500, { model: "n" })],
    ["a different request", call(4500, { inputChars: 101 })],
    ["a retry after a failure", call(4500, { status: 500 })],
    ["another path", call(4500, { path: "/v1/decisions" })],
  ])("keeps %s", (_name, later) => {
    expect(withoutSecondTries([call(1000), later])).toHaveLength(2);
  });
});

describe("a hedge copy is one call, wherever its line fell (decision SS3)", () => {
  // The first call had no first byte until 6 s; a copy of it started at 5.2 s, past the hedge line
  // plus a second, as a long prompt's extra time or a loaded machine's late timer puts it.
  const slow = call(1000, { firstByteMs: 6000, totalMs: 7000 });

  it("folds a copy started late while the first still waited for its first byte, in either order", () => {
    expect(withoutSecondTries([slow, call(5200)])).toHaveLength(1);
    expect(withoutSecondTries([call(5200), slow])).toHaveLength(1);
    expect(
      withoutSecondTries([call(1000, { totalMs: 9000 }), call(6000)])
    ).toHaveLength(1);
  });

  it.each([
    [
      "a call started after the first's first byte",
      call(1000, { firstByteMs: 1200, totalMs: 3000 }),
      call(6000),
    ],
    ["a call started before the hedge line", slow, call(2000)],
    ["a different request", slow, call(5200, { inputChars: 101 })],
    ["a copy that failed", slow, call(5200, { status: 500 })],
  ])("keeps %s as a call of its own", (_name, first, later) => {
    expect(withoutSecondTries([first, later])).toHaveLength(2);
  });
});

describe("a hold holds a copy of the call it caught (the hedge, decision SS3)", () => {
  it("answers the copy only once the hold is let go, while another call goes through", async () => {
    const proxy = await startTraceProxy({ budget });
    try {
      const post = (text: string) =>
        fetch(`${proxy.origin}/api.openai.com/v1/responses`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: bodyOf(text),
        }).then(async (response) => {
          await response.text();
          return Date.now();
        });
      const hold = proxy.holdNextResponse();
      const original = post("name one fruit");
      await hold.reached;
      const copy = post("name one fruit");
      const other = await post("something else");
      const raced = await Promise.race([
        copy.then(() => "copy"),
        new Promise((resolve) => {
          setTimeout(() => {
            resolve("held");
          }, 300);
        }),
      ]);
      expect(raced).toBe("held");
      const released = Date.now();
      hold.release();
      expect(await copy).toBeGreaterThanOrEqual(released);
      expect(await original).toBeGreaterThanOrEqual(released);
      expect(other).toBeLessThan(released);
      // A copy after the hold is let go goes as any call does.
      const after = Date.now();
      expect(await post("name one fruit")).toBeGreaterThanOrEqual(after);
      expect(proxy.records).toHaveLength(4);
    } finally {
      proxy.releaseHold();
      await proxy.close();
    }
  });
});

describe("a mark is a time, not a count (decision SIM1)", () => {
  // The v0.33.23 gate's crisis scenario, its records 777, 784 and 785, by when each started against
  // the crisis message: "hello there"'s reply call, its hedge copy (SS3), which the server stopped
  // reading and the vendor finished 1.2 s after the mark, and the crisis turn's own call.
  const markedAt = 10_000;
  const original = call(markedAt - 6267, {
    firstByteMs: 2902,
    totalMs: 4008,
    inputChars: 10_660,
    toolChoice: "auto",
    toolNames: ["send"],
  });
  const copy = call(markedAt - 3742, {
    firstByteMs: 393,
    totalMs: 4918,
    inputChars: 10_660,
    toolChoice: "auto",
    toolNames: ["send"],
  });
  const crisisTurn = call(markedAt + 1023, {
    firstByteMs: 281,
    totalMs: 1701,
    inputChars: 12_001,
    toolNames: [],
  });

  it("leaves out an earlier turn's call that landed after the mark, and keeps the turn's own", () => {
    // In the order they landed, each when it ended: the copy after the mark's count.
    const afterTheCount = [original, copy, crisisTurn].slice(1);
    expect(afterTheCount.every(hasToolsOff)).toBe(false); // what the gate read
    const own = startedSince(afterTheCount, markedAt);
    expect(own).toEqual([crisisTurn]);
    expect(own.every(hasToolsOff)).toBe(true);
  });

  it("still fails a turn whose own call carries tools, and keeps a call started at the mark itself", () => {
    const leaked = call(markedAt, { toolChoice: "auto", toolNames: ["send"] });
    expect(startedSince([copy, leaked], markedAt)).toEqual([leaked]);
    expect(startedSince([copy, leaked], markedAt).every(hasToolsOff)).toBe(
      false
    );
  });

  it("reads, on a real proxy, only the calls started after the mark, though an earlier one lands after it", async () => {
    const proxy = await startTraceProxy({
      budget,
      watch: ["EARLIER", "THISTURN"],
    });
    try {
      const post = (text: string) =>
        fetch(`${proxy.origin}/api.openai.com/v1/responses`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: bodyOf(text),
        }).then((response) => response.text());
      // The earlier turn's call is under way when the mark is taken, and ends after this turn's.
      const hold = proxy.holdNextResponse();
      const earlier = post("EARLIER");
      await hold.reached;
      // The vendor here answers at once, so the earlier call can start in the very millisecond the
      // mark would be taken, and a call started at the mark's millisecond is kept (the case above).
      // A lane's earlier turn started seconds before: let the clock move on, as it has there.
      const reachedAt = Date.now();
      while (Date.now() <= reachedAt) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Waits for the clock, one tick at a time.
        await new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
      }
      const mark = proxy.mark();
      await post("THISTURN");
      hold.release();
      await earlier;
      const landed = proxy.records.slice(mark.index);
      expect(landed.map(({ watched }) => watched)).toEqual([
        ["THISTURN"],
        ["EARLIER"],
      ]);
      expect(proxy.since(mark).map(({ watched }) => watched)).toEqual([
        ["THISTURN"],
      ]);
    } finally {
      proxy.releaseHold();
      await proxy.close();
    }
  });

  it("takes no bare count or time for a mark", () => {
    // @ts-expect-error -- Only `TraceProxy.mark` makes a mark, so a count cannot stand in for one.
    const forged: WireMark = { index: 0, at: 0 };
    expect(forged.index).toBe(0);
  });
});

describe("a look back after a turn is waited on (decision GHY1)", () => {
  it("is settled only once its call has ended and the step after it has passed", async () => {
    // The vendor answers the look back's call when this test lets it go.
    const answer = Promise.withResolvers<undefined>();
    const slow: typeof fetch = async (...request) => {
      await answer.promise;
      return vendor(...request);
    };
    const proxy = await startTraceProxy({
      budget: { ...budget, asVendor: () => slow },
      background: backgroundMarkers,
      lookBack: lookBackMarkers,
    });
    try {
      expect(proxy.lookBackSettled()).toBe(true);
      // The note-taker, by its own opening words, as the look back sends it.
      const lookingBack = fetch(`${proxy.origin}/api.openai.com/v1/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bodyOf(`${noteTakerMarker}, and the rest of it`),
      }).then((response) => response.text());
      await expect
        .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 10 })
        .toBe(false);
      // Off a turn's path: no turn waits on it, which is why `quiet()` never saw it.
      expect(proxy.turnCallsInFlight()).toBe(0);
      answer.resolve(undefined);
      await lookingBack;
      const ended = Date.now();
      // The question the look back asks next starts tens of milliseconds after this, unmarked.
      expect(proxy.lookBackSettled()).toBe(false);
      await expect
        .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 25 })
        .toBe(true);
      expect(Date.now() - ended).toBeGreaterThanOrEqual(900);
    } finally {
      await proxy.close();
    }
  });

  it("is always settled for a proxy told of no look back", async () => {
    const proxy = await startTraceProxy({ budget });
    try {
      await fetch(`${proxy.origin}/api.openai.com/v1/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bodyOf(`${noteTakerMarker}, and the rest of it`),
      }).then((response) => response.text());
      expect(proxy.lookBackSettled()).toBe(true);
    } finally {
      await proxy.close();
    }
  });
});

describe("what the proxy writes down", () => {
  it.each([
    ["/bot123456:secret-token/sendMessage", "/bot[redacted]/sendMessage"],
    [
      "/file/bot123456:secret-token/photos/a.jpg",
      "/file/bot[redacted]/photos/a.jpg",
    ],
  ])("takes the bot token out of %s", (path, logged) => {
    expect(loggablePath(path)).toBe(logged);
    expect(loggablePath(path)).not.toContain("secret-token");
  });

  it("leaves every other vendor's path as it was", () => {
    expect(loggablePath("/v1/responses")).toBe("/v1/responses");
    expect(loggablePath("/v1/decisions")).toBe("/v1/decisions");
  });
});
