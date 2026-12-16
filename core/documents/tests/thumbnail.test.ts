import { describe, expect, it } from "vitest";
import { pageOneSvg, thumbnailKindOf, topRowsSvg } from "../thumbnail";

describe("a made file's thumbnail (GAP-50)", () => {
  it("draws page one with its heading and words, escaped and loading nothing", () => {
    const svg = pageOneSvg(
      "Q3 report <draft>\nRevenue rose 12% & churn fell.\nNext steps follow."
    );
    expect(svg).toContain("Q3 report &lt;draft&gt;");
    expect(svg).toContain("Revenue rose 12% &amp; churn fell.");
    expect(svg).not.toMatch(/<image|href=|url\(/u);
  });

  it("draws a sheet's top rows with its header, and no sheet heading line", () => {
    const svg = topRowsSvg(
      "Sheet: Budget\nItem\tCost\tDue\nRent\t2450\t2026-12-01\n"
    );
    expect(svg).toContain(">Item<");
    expect(svg).toContain(">2450<");
    expect(svg).not.toContain("Sheet: Budget");
  });

  it("only draws for a PDF or a workbook", () => {
    expect(thumbnailKindOf("application/pdf")).toBe("page");
    expect(
      thumbnailKindOf(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      )
    ).toBe("sheet");
    expect(thumbnailKindOf("text/calendar")).toBeUndefined();
  });
});
