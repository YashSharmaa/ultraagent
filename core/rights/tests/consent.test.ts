import { describe, expect, it } from "vitest";
import {
  checkinsAllowed,
  consentStanding,
  consentWithdrawalIn,
} from "../consent";
import type { ConsentEntry } from "../consent";

const day = (n: number) => new Date(2026, 0, n);

describe("where someone's consent stands", () => {
  it("is none until they have been asked, which is not a yes", () => {
    expect(consentStanding([])).toEqual({
      ai_processing: { state: "none" },
      proactive: { state: "none" },
      health_facts: { state: "none" },
      proactive_help: { state: "none" },
      checkins: { state: "none" },
    });
  });

  it("is the newest entry for that scope, whatever order they come in", () => {
    const standing = consentStanding([
      { scope: "proactive", action: "withdrawn", at: day(5) },
      { scope: "proactive", action: "given", at: day(1) },
      { scope: "proactive", action: "given", at: day(3) },
      { scope: "health_facts", action: "given", at: day(2) },
      { scope: "health_facts", action: "withdrawn", at: day(4) },
      { scope: "health_facts", action: "given", at: day(9) },
    ]);
    expect(standing.proactive).toEqual({ state: "withdrawn", since: day(5) });
    expect(standing.health_facts).toEqual({ state: "given", since: day(9) });
    expect(standing.ai_processing).toEqual({ state: "none" });
  });

  it("reads two in the same millisecond as the withdrawal, in either order", () => {
    const given = { scope: "checkins", action: "given", at: day(2) } as const;
    const withdrawn = {
      scope: "checkins",
      action: "withdrawn",
      at: day(2),
    } as const;
    expect(consentStanding([given, withdrawn]).checkins.state).toBe(
      "withdrawn"
    );
    expect(consentStanding([withdrawn, given]).checkins.state).toBe(
      "withdrawn"
    );
  });
});

describe("a withdrawal in plain words", () => {
  it.each([
    ["no check-ins", "checkins"],
    ["check-in mat karo", "checkins"],
    ["stop check-ins", "proactive"],
    ["Forget my health details", "health_facts"],
    ["delete my medical info", "health_facts"],
    ["remove my health data", "health_facts"],
  ])("takes %j as %s", (text, scope) => {
    expect(consentWithdrawalIn(text)).toBe(scope);
  });

  it("leaves a longer sentence to a model, which has a tool for it", () => {
    expect(
      consentWithdrawalIn("forget my health details from the form you filled")
    ).toBeUndefined();
    expect(consentWithdrawalIn("my health is fine")).toBeUndefined();
    expect(consentWithdrawalIn("how are you")).toBeUndefined();
  });
});

function allowed(entries: readonly ConsentEntry[]) {
  return checkinsAllowed(consentStanding(entries));
}

describe("a follow-up nobody asked for (decisions EQ5 and EQ7)", () => {
  it("needs a check-ins yes, which nobody asked about is not", () => {
    expect(allowed([])).toBe(false);
    expect(allowed([{ scope: "checkins", action: "given", at: day(1) }])).toBe(
      true
    );
  });

  it("never takes a yes to speaking up as a yes to check-ins", () => {
    expect(
      allowed([
        { scope: "proactive_help", action: "given", at: day(1) },
        { scope: "proactive", action: "given", at: day(1) },
        { scope: "ai_processing", action: "given", at: day(1) },
      ])
    ).toBe(false);
  });

  it("stops at the narrow stop, and comes back on their yes", () => {
    const stopped: ConsentEntry[] = [
      { scope: "checkins", action: "given", at: day(1) },
      { scope: "checkins", action: "withdrawn", at: day(2) },
    ];
    expect(allowed(stopped)).toBe(false);
    expect(
      allowed([...stopped, { scope: "checkins", action: "given", at: day(3) }])
    ).toBe(true);
  });

  it("gives way to a stop of everything said after the yes, and not before it", () => {
    const yes: ConsentEntry = {
      scope: "checkins",
      action: "given",
      at: day(3),
    };
    expect(
      allowed([yes, { scope: "proactive", action: "withdrawn", at: day(4) }])
    ).toBe(false);
    // "check in again" after "stop check-ins": that yes is theirs.
    expect(
      allowed([yes, { scope: "proactive", action: "withdrawn", at: day(2) }])
    ).toBe(true);
    expect(
      allowed([yes, { scope: "proactive", action: "withdrawn", at: day(3) }])
    ).toBe(false);
  });

  it("ends when they leave AI processing altogether", () => {
    expect(
      allowed([
        { scope: "checkins", action: "given", at: day(1) },
        { scope: "ai_processing", action: "withdrawn", at: day(2) },
      ])
    ).toBe(false);
  });
});
