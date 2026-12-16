/** A person's turn past its cap on model calls answers in words (decision AB5). */
import { describe, expect, it } from "vitest";
import { abuseLimits } from "@core/abuse/limits";
import { pastChatTurnCap } from "@agent/lib/messaging/turn-steps";

describe("the cap on model calls in one turn", () => {
  it("lets the cap through, and stops every call after it, for that turn alone", () => {
    const calls = Array.from(
      { length: abuseLimits.chatTurn.modelCalls + 2 },
      () => pastChatTurnCap("turn-cap-a")
    );
    expect(calls.filter((past) => !past)).toHaveLength(
      abuseLimits.chatTurn.modelCalls
    );
    expect(calls.slice(-2)).toEqual([true, true]);
    expect(pastChatTurnCap("turn-cap-b")).toBe(false);
  });
});
