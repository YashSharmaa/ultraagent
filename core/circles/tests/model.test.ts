/**
 * Circles' rules in code (wave 9, 9A; decisions CR1, CR2 and CR10): what an invite may ask, the
 * grants it makes one way each, a scope live only on both yeses, and the two-person rule, failing
 * closed on a currency it cannot compare. Made up.
 */
import { describe, expect, it } from "vitest";
import {
  approvalBinding,
  capThatHolds,
  checkAsks,
  grantsOf,
  isLive,
  keptGrants,
  spendNeedsSecondYes,
  standingOf,
} from "../model";

describe("an invite's asks", () => {
  it("needs at least one, each scope once, a cap only on a spend approval", () => {
    expect(checkAsks([])).toBe("none_asked");
    expect(
      checkAsks([
        { scope: "eta", whose: "mine" },
        { scope: "eta", whose: "theirs" },
      ])
    ).toBe("repeated");
    expect(checkAsks([{ scope: "spend_approval", whose: "both" }])).toBe(
      "cap_missing"
    );
    expect(
      checkAsks([
        { scope: "eta", whose: "mine", capMinor: 100, currency: "INR" },
      ])
    ).toBe("cap_not_for_this");
    expect(
      checkAsks([{ scope: "eta", whose: "mine", windowMinutes: 30 }])
    ).toBe("window_not_for_this");
    expect(
      checkAsks([
        { scope: "care_reminders", whose: "theirs" },
        { scope: "escalate", whose: "theirs", windowMinutes: 60 },
        {
          scope: "spend_approval",
          whose: "both",
          capMinor: 2_000_000,
          currency: "INR",
        },
      ])
    ).toBeUndefined();
  });

  it("makes one grant a way: theirs is the invited person's, both is one each", () => {
    const grants = grantsOf([
      { scope: "care_reminders", whose: "theirs" },
      { scope: "eta", whose: "mine" },
      { scope: "free_busy", whose: "both" },
      { scope: "escalate", whose: "theirs" },
    ]);
    expect(
      grants.map((grant) => [grant.scope, grant.subjectIsInviter])
    ).toEqual([
      ["care_reminders", false],
      ["eta", true],
      ["free_busy", false],
      ["free_busy", true],
      ["escalate", false],
    ]);
    // An escalation nobody gave a window to waits an hour (F4, CR-01).
    expect(grants.at(-1)?.windowMinutes).toBe(60);
    expect(keptGrants(grants, [1, 4]).map((grant) => grant.scope)).toEqual([
      "eta",
      "escalate",
    ]);
  });
});

describe("a scope's standing", () => {
  it("is live only once both said yes, and never once ended", () => {
    expect(
      standingOf({
        subjectYesAt: undefined,
        viewerYesAt: 1,
        endedAt: undefined,
      })
    ).toBe("waiting_subject");
    expect(
      standingOf({
        subjectYesAt: 1,
        viewerYesAt: undefined,
        endedAt: undefined,
      })
    ).toBe("waiting_viewer");
    expect(
      isLive({ subjectYesAt: 1, viewerYesAt: 2, endedAt: undefined })
    ).toBe(true);
    expect(isLive({ subjectYesAt: 1, viewerYesAt: 2, endedAt: 3 })).toBe(false);
  });
});

describe("the two-person rule", () => {
  const cap = { capMinor: 2_000_000, currency: "INR" };

  it("holds a spend over the cap, and one in another currency (fail closed)", () => {
    expect(
      spendNeedsSecondYes(cap, { amountMinor: 2_499_900, currency: "INR" })
    ).toBe(true);
    expect(
      spendNeedsSecondYes(cap, { amountMinor: 2_000_000, currency: "INR" })
    ).toBe(false);
    expect(
      spendNeedsSecondYes(cap, { amountMinor: 1000, currency: "AUD" })
    ).toBe(true);
  });

  it("takes the lowest cap that holds it", () => {
    const caps = [
      { id: "a", capMinor: 5_000_000, currency: "INR" },
      { id: "b", capMinor: 1_000_000, currency: "INR" },
    ];
    expect(
      capThatHolds(caps, { amountMinor: 2_000_000, currency: "INR" })?.id
    ).toBe("b");
    expect(
      capThatHolds(caps, { amountMinor: 900_000, currency: "INR" })
    ).toBeUndefined();
  });

  it("binds an approval to where the money goes and exactly how much", () => {
    expect(
      approvalBinding({
        payee: "https://www.amazon.in/checkout",
        amountMinor: 2_499_900,
        currency: "INR",
      })
    ).toBe("amazon.in|2499900|INR");
    expect(
      approvalBinding({
        payee: "amazon.in",
        amountMinor: 2_499_900,
        currency: "INR",
      })
    ).not.toBe(
      approvalBinding({
        payee: "amazon.in",
        amountMinor: 2_499_800,
        currency: "INR",
      })
    );
  });
});
