import { describe, expect, it } from "vitest";
import { checkedChip } from "../checked";

describe("the checked chip under a result's card (bet 11, decision FI15)", () => {
  it("says how many claims stood, and where they were checked", () => {
    expect(checkedChip({ kept: 3, hedged: 0, kind: "shopping" })).toBe(
      "✓ 3 of 3 checked on the stores' pages"
    );
    expect(checkedChip({ kept: 2, hedged: 1, kind: "flight" })).toBe(
      "✓ 2 of 3 checked on the airline sites' pages"
    );
    expect(checkedChip({ kept: 5, hedged: 2, kind: "research" })).toBe(
      "✓ 5 of 7 checked against their sources"
    );
  });

  it("says nothing where nothing stood, and never claims more than the judge kept", () => {
    expect(
      checkedChip({ kept: 0, hedged: 3, kind: "shopping" })
    ).toBeUndefined();
    expect(
      checkedChip({ kept: 0, hedged: 0, kind: "shopping" })
    ).toBeUndefined();
    expect(checkedChip({ kept: 1, hedged: 0, kind: "anything" })).toBe(
      "✓ 1 of 1 checked against what was read"
    );
  });
});
