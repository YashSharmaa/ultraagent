/**
 * A date that shows no order of its own (03/04) reads as its market writes dates: month first in a
 * US market, a state's own included, and day first everywhere else (SD1, B3Y2). Five call sites
 * once compared the market to "us" alone, so in `us-ny`, `us-ca` and `us-co` a statement's dates, a
 * money message, a forwarded card and a memory's end day read day first.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import controlPlane from "@config/control-plane";
import { datesIn, readsDayFirst } from "@core/actions/values";
import { isUsMarket } from "@core/memory/moments";
import { describe, expect, it } from "vitest";

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "tests" ? [] : sourceFiles(path);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

describe("a market's day order", () => {
  it("is month first in every US market, a state's own included, and day first in every other", () => {
    const markets = Object.keys(controlPlane.markets);
    expect(markets).toEqual(
      expect.arrayContaining(["us-ny", "us-ca", "us-co"])
    );
    expect(
      markets.filter((market) => !readsDayFirst(market)).toSorted()
    ).toEqual(["us", "us-ca", "us-co", "us-ny"]);
    expect(readsDayFirst(undefined)).toBe(true);
    // The same markets as the EQ gate's US rule, which money and documents may not import.
    expect(
      markets.filter((market) => readsDayFirst(market) === isUsMarket(market))
    ).toEqual([]);
  });

  it("reads 03/04 as the fourth of March in New York and the third of April in India", () => {
    const now = Date.parse("2026-02-01T12:00:00Z");
    const read = (market: string) =>
      datesIn("pay it on 03/04", now, "UTC", readsDayFirst(market)).map(
        ({ month, day }) => [month, day]
      );
    expect(read("us-ny")).toEqual([[3, 4]]);
    expect(read("in")).toEqual([[4, 3]]);
  });

  it("is read through readsDayFirst wherever the agent, the app or the database passes one", () => {
    const comparing = ["agent", "app", "db", "compose"]
      .flatMap(sourceFiles)
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .map((line, index) => ({ path, line: index + 1, text: line }))
      )
      .filter(
        ({ text }) =>
          /\bdayFirst\s*:/u.test(text) &&
          !/readsDayFirst\(|options\.dayFirst|readonly dayFirst/u.test(text)
      )
      .map(({ path, line }) => `${path}:${String(line)}`);
    expect(comparing).toEqual([]);
  });
});
