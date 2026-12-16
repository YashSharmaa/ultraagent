import { describe, expect, it } from "vitest";
import { testNow, testPlane, testWorld } from "@tests/helpers/control-plane";
import { decide, decideMarketStatus } from "../decide";
import { parseInternalSubjects } from "../internal-subjects";
import { resolveMarketForPhone } from "../market-resolution";

describe("the list of operators", () => {
  it("reads channel and id, with spaces around them forgiven", () => {
    expect(
      parseInternalSubjects(" telegram:123456789 , simulator:someone ")
    ).toEqual({
      subjects: [
        { channel: "telegram", externalId: "123456789" },
        { channel: "simulator", externalId: "someone" },
      ],
      issues: [],
    });
  });

  it("is empty when unset or blank", () => {
    expect(parseInternalSubjects(undefined)).toEqual({
      subjects: [],
      issues: [],
    });
    expect(parseInternalSubjects("  ")).toEqual({ subjects: [], issues: [] });
  });

  it.each([
    "telegram",
    "telegram:",
    ":123",
    "telepathy:123",
    "telegram:@someone",
    "telegram:12 34",
    "web:123",
    "__proto__:1",
  ])("ignores the whole list when an entry is %j", (bad) => {
    const parsed = parseInternalSubjects(`telegram:1,${bad}`);
    expect(parsed.subjects).toEqual([]);
    expect(parsed.issues).toHaveLength(1);
  });

  it("names where the problem is and never repeats what the entry held", () => {
    const parsed = parseInternalSubjects("telegram:1,+15551234567");
    expect(parsed.issues[0]).toContain("entry 2");
    expect(parsed.issues[0]).not.toContain("5551234567");
  });
});

function withStatus(status: "internal" | "beta" | "off" | "waitlist" | "live") {
  return testPlane((input) => {
    const market = input.markets.us;
    if (market) market.status = status;
  });
}

describe("the internal status", () => {
  it("serves an operator", () => {
    expect(
      decideMarketStatus(
        { plane: withStatus("internal"), production: true, now: testNow },
        { market: "us", internalSubject: true }
      )
    ).toEqual([]);
  });

  it("serves nobody else", () => {
    const reasons = decideMarketStatus(
      { plane: withStatus("internal"), production: true, now: testNow },
      { market: "us" }
    );
    expect(reasons[0]?.code).toBe("market.internal");
  });

  it("is opened by an allowlist entry, a closed-beta tester who stands with the founders (FD2, CBT1)", () => {
    const reasons = decideMarketStatus(
      { plane: withStatus("internal"), production: true, now: testNow },
      { market: "us", betaAllowlisted: true }
    );
    expect(reasons).toEqual([]);
    expect(
      decideMarketStatus(
        { plane: withStatus("internal"), production: true, now: testNow },
        { market: "us" }
      )[0]?.code
    ).toBe("market.internal");
  });

  it.each(["beta", "off", "waitlist"] as const)(
    "gives an operator nothing in a market that is %s",
    (status) => {
      expect(
        decideMarketStatus(
          { plane: withStatus(status), production: true, now: testNow },
          { market: "us", internalSubject: true }
        ).length
      ).toBeGreaterThan(0);
    }
  );

  it("takes nothing away in a live market", () => {
    expect(
      decideMarketStatus(
        { plane: withStatus("live"), production: true, now: testNow },
        { market: "us" }
      )
    ).toEqual([]);
  });

  it("still runs every later step: an operator cannot pass a data policy by being one", () => {
    const world = testWorld(withStatus("internal"));
    const decision = decide(world, {
      market: "us",
      port: "llm",
      adapter: "llm-unknown",
      internalSubject: true,
    });
    expect(decision.outcome).toBe("deny");
    expect(decision.deniedAt).not.toBe("market");
  });

  it("counts as a market that can serve someone, for the phone gate", () => {
    const plane = testPlane((input) => {
      const market = input.markets.ca;
      if (market) market.status = "internal";
    });
    expect(resolveMarketForPhone(plane, "+14165550123")).toMatchObject({
      outcome: "market",
      market: "ca",
      serviceable: true,
    });
  });
});
