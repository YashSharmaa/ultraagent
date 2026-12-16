/**
 * What a console page does with a column that should only ever hold a code, and with what is in
 * its address. Neither can put a person's words on the screen.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Instant, ShownCode, timeLeft } from "../_components/cells";
import { queryCode, queryText, sinceFrom } from "../_lib/query";

const now = Date.parse("2026-11-05T12:00:00Z");

function shown(value: string | null | undefined) {
  return renderToStaticMarkup(<ShownCode value={value} />);
}

describe("what a page does with a column", () => {
  it("shows a code", () => {
    expect(shown("market.waitlist")).toContain("market.waitlist");
    expect(shown("__none__")).toContain("__none__");
    expect(shown("ca-pipeda/access-30-days")).toContain(
      "ca-pipeda/access-30-days"
    );
  });

  it("does not show a sentence, whatever column it got into", () => {
    const sentence = "hello my doctor said this is private";
    expect(shown(sentence)).not.toContain("doctor");
    expect(shown(sentence)).toContain("not a code");
    expect(shown("x".repeat(200))).toContain("not a code");
    expect(shown("<script>alert(1)</script>")).not.toContain("<script>");
  });

  it("shows a dash for nothing", () => {
    expect(shown(null)).toContain("-");
    expect(shown(undefined)).toContain("-");
    expect(shown("")).toContain("-");
  });
});

describe("what a page does with a query", () => {
  it("keeps a code and drops anything else", () => {
    expect(queryCode("us")).toBe("us");
    expect(queryCode(["us", "in"])).toBe("us");
    expect(queryCode("has a space")).toBeUndefined();
    expect(queryCode("")).toBeUndefined();
    expect(queryCode(undefined)).toBeUndefined();
    expect(queryText("  a  ")).toBe("a");
    expect(queryText("   ")).toBeUndefined();
  });

  it("takes a window only from the choices on offer", () => {
    expect(sinceFrom("7d", ["1d", "7d"], now).choice).toBe("7d");
    expect(sinceFrom("7d", ["1d", "7d"], now).since.getTime()).toBe(
      now - 7 * 24 * 60 * 60 * 1000
    );
    expect(sinceFrom("24h", ["24h"], now).since.getTime()).toBe(
      now - 24 * 60 * 60 * 1000
    );
    expect(sinceFrom("999d", ["1d", "7d"], now).choice).toBe("1d");
    expect(sinceFrom(undefined, ["30d"], now).choice).toBe("30d");
  });
});

describe("what a page says about time", () => {
  it("counts down, and says when it has passed", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(timeLeft(now + 3 * day, now)).toBe("3 days left");
    expect(timeLeft(now - 3 * day, now)).toBe("3 days over");
    expect(timeLeft(now + 5 * 60 * 60 * 1000, now)).toBe("5 hours left");
    expect(timeLeft(now + 1000, now)).toBe("1 hours left");
  });

  it("states an instant in UTC", () => {
    expect(renderToStaticMarkup(<Instant at={now} />)).toContain(
      "2026-11-05 12:00:00 UTC"
    );
  });
});
