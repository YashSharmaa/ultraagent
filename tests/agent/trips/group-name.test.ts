/**
 * Which group "pin the trip in <name>" means (decision TR9): the group the person named, and no
 * other. A fragment that is only part of a word ("family f") names nothing, and a group found by a
 * whole word that is not its full name comes back as not exact, so the tool refuses and asks again
 * with the name, since their yes named what they typed (cold audit 251).
 */
import { describe, expect, it, vi } from "vitest";

const groups = [
  { id: "g1", title: "Family" },
  { id: "g2", title: "Family friends" },
  { id: "g3", title: "Book club" },
];

vi.mock("@db/services/groups", () => ({
  groupsOfOwner: () => Promise.resolve(groups),
}));
vi.mock("@agent/lib/groups/room", async (original) => ({
  ...(await original<object>()),
  groupWords: () => Promise.resolve({ copy: { unnamedGroup: "a group" } }),
}));
vi.mock("@compose/production", () => ({ productionComposition: {} }));

const { groupNamedBy } = await import("@agent/lib/trips/group");

describe("the group a share names", () => {
  it("is the one named in full", async () => {
    expect(await groupNamedBy("owner", "family")).toMatchObject({
      matched: true,
      exact: true,
      group: { id: "g1" },
    });
    expect(
      await groupNamedBy("owner", "the Family Friends group")
    ).toMatchObject({
      matched: true,
      exact: true,
      group: { id: "g2" },
    });
  });

  it("is nothing for part of a word", async () => {
    expect(await groupNamedBy("owner", "family f")).toMatchObject({
      matched: false,
    });
    expect(await groupNamedBy("owner", "book c")).toMatchObject({
      matched: false,
    });
  });

  it("is not exact for a whole word of a longer name", async () => {
    expect(await groupNamedBy("owner", "book")).toMatchObject({
      matched: true,
      exact: false,
      group: { id: "g3" },
    });
  });
});

describe("share_trip itself (cold audit 251)", () => {
  it("pins nothing to a group found only by part of its name", async () => {
    const { readFile } = await import("node:fs/promises");
    const tool = await readFile("agent/tools/trips.ts", "utf8");
    const guard = tool.indexOf("if (!found.exact) {");
    expect(
      guard,
      "a group found by part of its name is pinned"
    ).toBeGreaterThan(0);
    const refused = tool.slice(guard, tool.indexOf("}", guard));
    expect(refused).toContain("done: false");
    expect(refused).toContain("tripWords.groupCalled");
    expect(guard).toBeLessThan(
      tool.indexOf("await pinTripInGroup(", guard - 2000)
    );
  });
});
