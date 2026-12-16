/**
 * Placement over a fleet of runners (HX35, SR23): the same name always lands on the same runner,
 * names spread across runners, adding a runner moves only the names that now rank it first, and
 * a runner takes a name only where it ranks first or second.
 */
import { describe, expect, it } from "vitest";
import {
  placedOn,
  placementOrder,
  runnerTagOf,
  runnersFrom,
} from "../placement";

const fleet = runnersFrom(
  "http://runner-1:3300, http://runner-2:3300, http://runner-3:3300/"
);
const names = Array.from({ length: 600 }, (_, index) =>
  index.toString(16).padStart(32, "0")
);

describe("placement", () => {
  it("reads a list of runners, each once, with a stable tag", () => {
    expect(fleet.map((runner) => runner.url)).toEqual([
      "http://runner-1:3300",
      "http://runner-2:3300",
      "http://runner-3:3300",
    ]);
    expect(runnerTagOf("http://runner-3:3300/")).toBe(
      runnerTagOf("http://RUNNER-3:3300")
    );
    expect(runnersFrom("http://a:1,http://a:1")).toHaveLength(1);
  });

  it("puts one name on the same runner every time, and spreads names across all of them", () => {
    const counts = new Map<string, number>();
    for (const name of names) {
      const first = placementOrder(name, fleet)[0]?.tag ?? "";
      expect(placementOrder(name, [...fleet].toReversed())[0]?.tag).toBe(first);
      counts.set(first, (counts.get(first) ?? 0) + 1);
    }
    expect(counts.size).toBe(3);
    for (const count of counts.values()) expect(count).toBeGreaterThan(120);
  });

  it("moves only the names that rank a new runner first when one is added", () => {
    const grown = runnersFrom(
      "http://runner-1:3300,http://runner-2:3300,http://runner-3:3300,http://runner-4:3300"
    );
    const newcomer = grown[3]?.tag;
    const moved = names.filter(
      (name) =>
        placementOrder(name, fleet)[0]?.tag !==
        placementOrder(name, grown)[0]?.tag
    );
    expect(moved.length).toBeGreaterThan(0);
    expect(
      moved.every((name) => placementOrder(name, grown)[0]?.tag === newcomer)
    ).toBe(true);
  });

  it("lets a runner make a name only where it ranks first or second", () => {
    const tags = fleet.map((runner) => runner.tag);
    for (const name of names.slice(0, 50)) {
      const order = placementOrder(name, fleet).map((runner) => runner.tag);
      expect(placedOn(name, order[0] ?? "", tags)).toBe(true);
      expect(placedOn(name, order[1] ?? "", tags)).toBe(true);
      expect(placedOn(name, order[2] ?? "", tags)).toBe(false);
    }
    // With no fleet named, a runner is the whole fleet.
    expect(placedOn(names[0] ?? "", "anything", [])).toBe(true);
  });
});
