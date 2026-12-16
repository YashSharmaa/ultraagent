/**
 * With no reading because triage failed or was late, a message that could matter gets the fixed
 * referral in its gentler words (legal review 2026-11-06). Made-up messages. Decision LB14.
 */
import { describe, expect, it } from "vitest";
import { possibleWhenUnread } from "@core/safety/crisis";

describe("the crisis line when nobody could read the message", () => {
  it("refers gently on a wide match, and clearly on words said outright", () => {
    expect(possibleWhenUnread("i just feel like a burden to everyone")).toEqual(
      {
        signal: "self_harm",
        strength: "possible",
      }
    );
    expect(possibleWhenUnread("i want to kill myself")?.strength).toBe("clear");
  });

  it("says nothing on ordinary words or a joke", () => {
    expect(possibleWhenUnread("what's the weather tomorrow")).toBeUndefined();
    expect(
      possibleWhenUnread("this traffic is killing me lol")
    ).toBeUndefined();
  });
});
