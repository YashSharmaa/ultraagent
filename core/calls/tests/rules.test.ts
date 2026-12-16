import { describe, expect, it } from "vitest";
import { callOpening, callRefusal } from "../rules";

const opening = callOpening({ agentName: "Ava", onBehalfOf: "Priya" });
const call = {
  to: "+61291234567",
  numberSource: "business_listing",
  opening,
  approvalId: "approval-1",
} as const;
const daytime = { calledHour: 14, isBusiness: true };

describe("a call on someone's behalf", () => {
  it("opens by saying it is an AI, and for whom", () => {
    expect(opening).toBe(
      "Hi, this is Ava, an AI assistant calling on behalf of Priya."
    );
  });

  it("may go to a business they chose, in the day, with their yes", () => {
    expect(callRefusal(call, daytime)).toBeUndefined();
  });

  it.each(["911", "000", "112", "+112", "100"])("never dials %s", (to) => {
    expect(callRefusal({ ...call, to }, daytime)).toBe("emergency");
  });

  it("refuses a private person, the night, no opening and no yes", () => {
    expect(callRefusal(call, { ...daytime, isBusiness: false })).toBe(
      "not_a_business"
    );
    expect(callRefusal(call, { ...daytime, calledHour: 21 })).toBe(
      "quiet_hours"
    );
    expect(callRefusal(call, { ...daytime, calledHour: 7 })).toBe(
      "quiet_hours"
    );
    expect(
      callRefusal({ ...call, opening: "Hi, calling for Priya." }, daytime)
    ).toBe("no_opening");
    expect(callRefusal({ ...call, approvalId: " " }, daytime)).toBe(
      "no_approval"
    );
    expect(callRefusal({ ...call, to: "02 9123 4567" }, daytime)).toBe(
      "not_e164"
    );
  });
});
