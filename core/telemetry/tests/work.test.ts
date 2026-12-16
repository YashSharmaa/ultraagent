/**
 * What a cost row says it served, and for which group (decisions OV4, OV18, OV26). No code comes
 * from anyone's words: a crisis turn is a reply, and a safety or age read is the message's own.
 */
import { describe, expect, it } from "vitest";
import {
  defaultPopulations,
  populationOf,
  viewPopulations,
} from "../population";
import {
  isWorkCode,
  workCodes,
  workFamilyOf,
  workOfCall,
  workOfDecideFamily,
  workOfLogicalRoute,
  workOfTurnRoute,
  workOfWorkerKind,
} from "../work";

describe("work codes", () => {
  it("hold no code a person's words could have chosen", () => {
    for (const code of workCodes) {
      expect(code).not.toMatch(
        /(^|\.)(crisis|safety|second_reading|age|health)/u
      );
    }
    expect(workOfDecideFamily("safety")).toBe("decide.message");
    expect(workOfDecideFamily("second_reading")).toBe("decide.message");
    expect(workOfDecideFamily("picture")).toBe("decide.picture");
    expect(workOfDecideFamily("judge")).toBe("decide.judge");
  });

  it("name a turn by its route, a degraded one apart, and a crisis turn as a reply", () => {
    expect(workOfTurnRoute("reply", false)).toBe("turn.reply");
    expect(workOfTurnRoute("coordinator", false)).toBe("turn.coordinator");
    expect(workOfTurnRoute("vision", false)).toBe("turn.vision");
    expect(workOfTurnRoute("reply", true)).toBe("turn.degraded");
  });

  it("name a job by its worker's kind, a new kind still a job", () => {
    expect(workOfWorkerKind("research")).toBe("job.research");
    expect(workOfWorkerKind("code")).toBe("job.code");
    expect(workOfWorkerKind("something-new")).toBe("job.other");
    expect(workOfLogicalRoute("browserWorker")).toBe("job.browser");
  });

  it("keep the family before the dot for rows past 35 days", () => {
    expect(workFamilyOf("decide.picture")).toBe("decide");
    expect(workFamilyOf("routine")).toBe("routine");
  });
});

describe("the fallback when a row is written", () => {
  it("takes what the trace carried, checked against the list", () => {
    expect(workOfCall({ stamped: "job.research", hasSubject: true })).toBe(
      "job.research"
    );
    expect(workOfCall({ stamped: "turn.crisis", hasSubject: true })).toBe(
      "unattributed"
    );
    expect(isWorkCode("Hello there")).toBe(false);
  });

  it("derives judge, memory, compaction and triage from the route", () => {
    expect(workOfCall({ route: "judge", hasSubject: true })).toBe("judge");
    expect(workOfCall({ route: "memory", hasSubject: true })).toBe("memory");
    expect(workOfCall({ route: "compaction", hasSubject: true })).toBe(
      "compaction"
    );
    expect(workOfCall({ route: "triage", hasSubject: true })).toBe(
      "turn.triage"
    );
  });

  it("calls work with nobody behind it the deployment's, and never a person's call that", () => {
    expect(workOfCall({ hasSubject: false })).toBe("deployment");
    expect(workOfCall({ stamped: "deployment", hasSubject: true })).toBe(
      "unattributed"
    );
    expect(workOfCall({ stamped: "unattributed", hasSubject: false })).toBe(
      "deployment"
    );
  });
});

describe("populations", () => {
  const internal = new Set(["f".repeat(32)]);

  it("names the founders, synthetic runs, testers and the public, and nobody", () => {
    expect(
      populationOf({ subject: "f".repeat(32), standing: "beta", internal })
    ).toBe("founder");
    expect(
      populationOf({
        subject: "a".repeat(32),
        standing: "beta",
        internal,
        channel: "simulator",
      })
    ).toBe("synthetic");
    expect(
      populationOf({ subject: "a".repeat(32), standing: "beta", internal })
    ).toBe("tester");
    expect(
      populationOf({ subject: "a".repeat(32), standing: "live", internal })
    ).toBe("public");
    expect(
      populationOf({ subject: undefined, standing: "live", internal })
    ).toBe("none");
  });

  it("keeps the founders in a default view at internal, and out of one from beta", () => {
    expect(defaultPopulations("internal")).toContain("founder");
    expect(defaultPopulations("beta")).toEqual(["tester", "public"]);
    expect(
      viewPopulations(
        {
          au: { status: "beta" },
          dev: { status: "live", devOnly: true },
          in: { status: "internal" },
        },
        undefined
      )
    ).toEqual(["tester", "public"]);
    expect(
      viewPopulations(
        { dev: { status: "live", devOnly: true }, in: { status: "internal" } },
        undefined
      )
    ).toContain("founder");
  });
});
