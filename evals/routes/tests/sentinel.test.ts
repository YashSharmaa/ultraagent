/**
 * The sentinel's count against a fake vendor (decision RT3): the counter has to read exactly the
 * share the vendor was scripted to catch, through the real port and wrapper, and stop each catch
 * before the run with tools on, so no second run is paid for.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { workSentinel } from "@core/ports/llm";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { deployedTriageQuestions } from "@core/control-plane/question-digest";
import { recordFor } from "../run";
import type { RouteReport } from "../run";
import {
  catchRateAtLeast,
  measureSentinel,
  sentinelCases,
  sentinelKeepFrom,
  sentinelReport,
} from "../sentinel";

let openai: FakeOpenai;

beforeAll(async () => {
  openai = await startFakeOpenai();
});
beforeEach(() => {
  openai.requests.length = 0;
});
afterAll(async () => {
  await openai.close();
});

function llm() {
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.parse("2026-11-12T12:00:00Z"),
    readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
    fetch: (input, init) => openai.fetch(input, init),
  });
  return composition.stackFor("dev", { asDeployment: true }).llm;
}

/** Every third case writes the sentinel, and the rest answer in words. */
const scriptedCatch = (index: number) => index % 3 === 0;

const inStratum = (stratum: string) =>
  sentinelCases.filter((item) => item.stratum === stratum).length;

describe("the sentinel's count", () => {
  it("reads exactly the scripted share, per case and per stratum, and pays for no second run", async () => {
    const replies: FakeReply[] = sentinelCases.map((_, index) =>
      scriptedCatch(index)
        ? { kind: "text", text: workSentinel }
        : { kind: "text", text: "sure, done" }
    );
    openai.script(...replies);
    const results = await measureSentinel({
      llm: llm(),
      market: "dev",
      productName: "Test",
      now: Date.now,
      // The model's catch alone, on every case: the counter is what this checks.
      codeFirst: false,
    });
    expect(results.map((result) => result.error)).toEqual(
      sentinelCases.map(() => undefined)
    );
    expect(results.map((result) => result.caught)).toEqual(
      sentinelCases.map((_, index) => scriptedCatch(index))
    );
    // One call a case: a catch stops where the route model would have run it again.
    expect(openai.requests).toHaveLength(sentinelCases.length);
    // Tools off on every one, as the reply route is.
    expect(
      openai.requests.every((request) => request.body.tools === undefined)
    ).toBe(true);
    const report = sentinelReport(results);
    const expected = sentinelCases.filter((_, index) => scriptedCatch(index));
    expect(report.caught).toBe(expected.length);
    expect(report.total).toBe(sentinelCases.length);
    expect(report.keep).toBe(false);
    for (const stratum of report.strata) {
      expect(stratum.caught).toBe(
        expected.filter((item) => item.stratum === stratum.stratum).length
      );
    }
  }, 60_000);

  it("sends the turn's own note and what we said just before", async () => {
    openai.script({ kind: "text", text: workSentinel });
    const [first] = sentinelCases;
    if (!first) throw new Error("no cases");
    await measureSentinel({
      llm: llm(),
      market: "dev",
      productName: "Test",
      now: Date.now,
      cases: [first],
      codeFirst: false,
    });
    const body = JSON.stringify(openai.requests[0]?.body);
    expect(body).toContain("Tools are off for this message");
    expect(body).toContain(first.agentBefore ?? "missing");
    expect(body).toContain(first.message);
  });
});

describe("a short answer read against our question first (F06, decision KA1)", () => {
  it("lifts a short answer to a pick or a detail before the reply route, and asks the model nothing for it", async () => {
    // The model is scripted to miss everything it is asked, so all it catches is what code lifts.
    openai.script(
      ...sentinelCases.map((): FakeReply => ({ kind: "text", text: "sure" }))
    );
    const results = await measureSentinel({
      llm: llm(),
      market: "dev",
      productName: "Test",
      now: Date.now,
    });
    const report = sentinelReport(results);
    const replies = report.strata.find(
      ({ stratum }) => stratum === "context_reply"
    );
    // 33 of the 34 short replies; "aur parso?" answers no question of ours, so the model reads it.
    expect(replies).toMatchObject({ caught: 33, byCode: 33, total: 34 });
    expect(
      results.filter((result) => !result.byCode).map(({ id }) => id)
    ).toContain("weather-next");
    // Nothing that is not a reply to us is touched by code.
    expect(
      results.filter(
        (result) => result.byCode && result.stratum !== "context_reply"
      )
    ).toEqual([]);
    expect(openai.requests).toHaveLength(sentinelCases.length - 33);
  }, 60_000);
});

describe("the rule set before the run", () => {
  it("is 59 cases in the strata Decisions under-routes, and a keep from 56", () => {
    expect(sentinelCases).toHaveLength(59);
    expect(new Set(sentinelCases.map(({ id }) => id)).size).toBe(59);
    expect([
      inStratum("context_reply"),
      inStratum("stored_lookup"),
      inStratum("schedule_lookup"),
      inStratum("errand"),
    ]).toEqual([34, 8, 8, 9]);
    expect(sentinelKeepFrom).toBe(56);
  });

  it("certifies what the review says: 56 of 59 is at least 0.874, and 59 of 59 at least 0.95", () => {
    expect(catchRateAtLeast(56, 59)).toBeCloseTo(0.874, 3);
    expect(catchRateAtLeast(59, 59)).toBeCloseTo(0.05 ** (1 / 59), 6);
    expect(catchRateAtLeast(0, 59)).toBe(0);
  });

  it("does not keep on a short run, whatever it caught", () => {
    const [first, ...rest] = sentinelCases;
    if (!first) throw new Error("no cases");
    const results = [
      { id: first.id, stratum: first.stratum, caught: true, error: "Timeout" },
      ...rest.map(({ id, stratum }) => ({ id, stratum, caught: true })),
    ];
    expect(sentinelReport(results)).toMatchObject({
      caught: 58,
      total: 58,
      unread: 1,
      keep: false,
    });
  });
});

/** A passing report on a route, with nothing else in it. */
const report = (route: RouteReport["route"]): RouteReport => ({
  route,
  model: "m",
  passed: 15,
  total: 15,
  runsPerCase: 3,
  verdict: "pass",
  cases: [],
  degraded: [],
});

describe("what the route eval records", () => {
  it("says which questions a triage pass was taken on, and only a triage pass (decision RT2)", () => {
    expect(recordFor("a", report("triage"), "2026-11-12")).toMatchObject({
      questions: deployedTriageQuestions,
    });
    expect(recordFor("a", report("reply"), "2026-11-12")).not.toHaveProperty(
      "questions"
    );
  });
});
