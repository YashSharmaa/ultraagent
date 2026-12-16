/**
 * The simulation's reaction checks and the look-back wait together (decision GHY1), through the real
 * trace proxy and the checks' own `nothingHeard`: a call a reaction starts after the mark still fails
 * the check, named by its path and questions and never by a word of the body, and the wait on the
 * look back holds for every look-back call and for nothing else. At $0: the vendor is a fake here.
 */
import { describe, expect, it } from "vitest";
import type { LiveBudget } from "../../lib/live-budget";
import {
  backgroundMarkers,
  lookBackMarkers,
  noteTakerMarker,
} from "../../lib/off-turn";
import { nothingHeard } from "../channels";
import { startTraceProxy } from "../trace-proxy";

const vendor: typeof fetch = () =>
  Promise.resolve(
    new Response(
      'event: response.completed\ndata: {"type":"response.completed"}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } }
    )
  );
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

/** A forwarded request's body as text: the proxy forwards the bytes it took. */
const bodyText = (body: RequestInit["body"]) =>
  body instanceof Uint8Array ? Buffer.from(body).toString("latin1") : "";
const words = "kal shaam 5 baje milte hain, call me on 98101 23456";
const responses = (text: string) =>
  JSON.stringify({ model: "m", input: [{ role: "user", content: text }] });
const decisions = (names: readonly string[], text = words) =>
  JSON.stringify({
    model: "m",
    input: text,
    prompt_cache_key: "x",
    questions: names.map((name) => ({ name, type: "predicate", text })),
  });

async function post(origin: string, path: string, body: string) {
  return fetch(`${origin}/api.openai.com/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  }).then((response) => response.text());
}

async function proxyWith(asVendor: () => typeof fetch = () => vendor) {
  return startTraceProxy({
    budget: { ...budget, asVendor },
    background: backgroundMarkers,
    lookBack: lookBackMarkers,
  });
}

describe("nothing heard, beside the look-back wait (GHY1)", () => {
  it("a reaction's own decision call fails the check and is named without words", async () => {
    const proxy = await proxyWith();
    try {
      const mark = proxy.mark();
      await post(proxy.origin, "decisions", decisions(["reaction", "danger"]));
      const heard = nothingHeard(proxy, mark, "no model heard it");
      expect(heard.silent).toBe(false);
      expect(heard.what).toMatch(
        /^no model heard it; it heard decisions\[reaction\+danger\] \+\d+ ms$/u
      );
      expect(heard.what).not.toMatch(/baje|98101|shaam/u);
    } finally {
      await proxy.close();
    }
  });

  it("a reaction's own reply call fails the check", async () => {
    const proxy = await proxyWith();
    try {
      const mark = proxy.mark();
      await post(proxy.origin, "responses", responses(words));
      const heard = nothingHeard(proxy, mark, "no model heard it");
      expect(heard.silent).toBe(false);
      expect(heard.what).toMatch(/it heard responses \+\d+ ms$/u);
      expect(heard.what).not.toMatch(/baje|98101/u);
    } finally {
      await proxy.close();
    }
  });

  it("a call before the mark is not heard", async () => {
    const proxy = await proxyWith();
    try {
      await post(proxy.origin, "decisions", decisions(["danger"]));
      await new Promise((resolve) => setTimeout(resolve, 5));
      const mark = proxy.mark();
      const heard = nothingHeard(proxy, mark, "no model heard it");
      expect(heard).toEqual({ silent: true, what: "no model heard it" });
    } finally {
      await proxy.close();
    }
  });

  it("several calls of a reaction are each named", async () => {
    const proxy = await proxyWith();
    try {
      const mark = proxy.mark();
      await Promise.all([
        post(proxy.origin, "decisions", decisions(["a_question"])),
        post(proxy.origin, "decisions", decisions(["b_question", "c"])),
        post(proxy.origin, "responses", responses("hola, ¿qué tal?")),
      ]);
      const heard = nothingHeard(proxy, mark, "no model heard it");
      expect(heard.silent).toBe(false);
      expect(heard.what).toContain("decisions[a_question]");
      expect(heard.what).toContain("decisions[b_question+c]");
      expect(heard.what).toContain("responses +");
      expect(heard.what).not.toContain("hola");
    } finally {
      await proxy.close();
    }
  });

  it("an unmarked call made while a look back is in flight is still a turn call and still heard", async () => {
    const hold = Promise.withResolvers<undefined>();
    const proxy = await proxyWith(() => async (...request) => {
      const [, init] = request;
      if (bodyText(init?.body).includes(noteTakerMarker)) await hold.promise;
      return vendor(...request);
    });
    try {
      const lookingBack = post(
        proxy.origin,
        "responses",
        responses(`${noteTakerMarker}, rest`)
      );
      await expect
        .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 10 })
        .toBe(false);
      const mark = proxy.mark();
      const own = post(proxy.origin, "decisions", decisions(["reaction"]));
      await own;
      const heard = nothingHeard(proxy, mark, "no model heard it");
      expect(heard.silent).toBe(false);
      expect(heard.what).toContain("decisions[reaction]");
      hold.resolve(undefined);
      await lookingBack;
    } finally {
      hold.resolve(undefined);
      await proxy.close();
    }
  });

  it(
    "two look-back calls at once: settled only after both end and the step after",
    { timeout: 20_000 },
    async () => {
      const first = Promise.withResolvers<undefined>();
      const second = Promise.withResolvers<undefined>();
      const proxy = await proxyWith(() => async (...request) => {
        const body = bodyText(request[1]?.body);
        if (body.includes('"moment-keep-v1"')) await first.promise;
        if (body.includes('"moment-age-v1"')) await second.promise;
        return vendor(...request);
      });
      try {
        const a = post(
          proxy.origin,
          "decisions",
          JSON.stringify({ prompt_cache_key: "moment-keep-v1" })
        );
        const b = post(
          proxy.origin,
          "decisions",
          JSON.stringify({ prompt_cache_key: "moment-age-v1" })
        );
        await expect
          .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 10 })
          .toBe(false);
        first.resolve(undefined);
        await a;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        expect(proxy.lookBackSettled()).toBe(false);
        second.resolve(undefined);
        await b;
        expect(proxy.lookBackSettled()).toBe(false);
        await expect
          .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 25 })
          .toBe(true);
      } finally {
        first.resolve(undefined);
        second.resolve(undefined);
        await proxy.close();
      }
    }
  );

  it("a look-back call the vendor fails still settles", async () => {
    const proxy = await proxyWith(
      () => () => Promise.reject(new Error("down"))
    );
    try {
      await post(proxy.origin, "responses", responses(noteTakerMarker)).catch(
        () => ""
      );
      await expect
        .poll(() => proxy.lookBackSettled(), { timeout: 5000, interval: 25 })
        .toBe(true);
    } finally {
      await proxy.close();
    }
  });

  it("a background call that is not the look back does not hold the wait", async () => {
    const hold = Promise.withResolvers<undefined>();
    const proxy = await proxyWith(() => async (...request) => {
      await hold.promise;
      return vendor(...request);
    });
    try {
      const pending = post(
        proxy.origin,
        "responses",
        responses("<findings> x")
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(proxy.lookBackSettled()).toBe(true);
      expect(proxy.turnCallsInFlight()).toBe(0);
      hold.resolve(undefined);
      await pending;
    } finally {
      hold.resolve(undefined);
      await proxy.close();
    }
  });
});
