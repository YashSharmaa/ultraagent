/**
 * The prompt registry's cached source (design 4): it serves nothing before its first read, keeps
 * the last good snapshot through an outage, holds the env's kill over every row, and pins one view
 * per turn so no call in a turn mixes versions.
 */
import { describe, expect, it } from "vitest";
import { artifactDigest } from "@core/control-plane/registry/digest";
import type { RegistryRows } from "@core/control-plane/registry/types";
import { promptSeeds } from "@config/prompts/seeds";
import { openRegistrySource } from "../registry-source";

const id = "question/signs-as-them";
const seed = promptSeeds.find((entry) => entry.id === id);
if (!seed) throw new Error("The seed is missing.");

const words = {
  body: "Will the person in `person_asked` sign `draft` themselves?",
  slots: seed.slots,
  promise: seed.promise,
  question: seed.question,
};
const live: RegistryRows = {
  versions: [
    {
      artifactId: id,
      version: 2,
      class: "tunable",
      proposedBy: "yash",
      reason: "clearer",
      createdAt: 1,
      seedVersion: seed.version,
      seedDigest: seed.digest,
      ...words,
      digest: artifactDigest(words),
    },
  ],
  approvals: [
    {
      artifactId: id,
      version: 2,
      approvedBy: "yash",
      solo: false,
      reason: "ok",
      at: 2,
    },
  ],
  active: [
    {
      artifactId: id,
      scope: "all",
      mode: "version",
      version: 2,
      killed: false,
      updatedBy: "yash",
      reason: "go",
      updatedAt: 3,
    },
  ],
};

function sourceWith(input: {
  rows: () => Promise<RegistryRows>;
  env?: () => string | undefined;
  clock: { at: number };
  recorded?: string[];
}) {
  return openRegistrySource({
    seeds: promptSeeds,
    readEnvOverrides: input.env ?? (() => undefined),
    readRows: input.rows,
    recordSet: (set) => {
      input.recorded?.push(set);
      return Promise.resolve();
    },
    now: () => input.clock.at,
    refreshMs: 5000,
  });
}

describe("the prompt registry's source", () => {
  it("serves nothing before it has read the rows once", async () => {
    const clock = { at: 0 };
    const source = sourceWith({
      rows: () => Promise.reject(new Error("down")),
      clock,
    });
    await expect(source.snapshot()).rejects.toThrow(
      /prompt registry is unavailable/u
    );
    await expect(source.forTurn("t1", {})).rejects.toThrow(
      /prompt registry is unavailable/u
    );
  });

  it("keeps the last good snapshot through an outage", async () => {
    const clock = { at: 0 };
    let down = false;
    const source = sourceWith({
      rows: () =>
        down ? Promise.reject(new Error("down")) : Promise.resolve(live),
      clock,
    });
    expect((await source.snapshot()).view().artifact(id).version).toBe(2);
    down = true;
    clock.at = 20_000;
    expect((await source.snapshot()).view().artifact(id).version).toBe(2);
    await source.refresh().catch(() => undefined);
    expect(source.sourceIssues.join(" ")).toContain("Could not read");
  });

  it("holds the env's kill over every row, and an unreadable env as a kill of all", async () => {
    const clock = { at: 0 };
    const killed = sourceWith({
      rows: () => Promise.resolve(live),
      env: () => JSON.stringify({ [`registry.${id}`]: "seed" }),
      clock,
    });
    expect((await killed.snapshot()).view().artifact(id).status).toBe("killed");
    const unreadable = sourceWith({
      rows: () => Promise.resolve(live),
      env: () => "{not json",
      clock,
    });
    await expect(unreadable.snapshot()).rejects.toThrow(
      /CONTROL_PLANE_OVERRIDES could not be read/u
    );
    // A running process whose env turns unreadable holds every artifact at its seed, and says why,
    // as `/ops/prompts` shows it (PRG24).
    const envs: (string | undefined)[] = [undefined];
    const running = sourceWith({
      rows: () => Promise.resolve(live),
      env: () => envs.at(-1),
      clock,
    });
    expect((await running.refresh()).view().artifact(id).version).toBe(2);
    envs.push("{not json");
    const held = await running.refresh();
    for (const each of promptSeeds) {
      expect(held.view().artifact(each.id).status).toBe("killed");
    }
    expect(running.sourceIssues.join(" ")).toContain(
      "CONTROL_PLANE_OVERRIDES is not a JSON object"
    );
  });

  it("pins one view per turn, whatever is activated during it, and labels the turn with its set", async () => {
    const clock = { at: 0 };
    let rows: RegistryRows = { versions: [], approvals: [], active: [] };
    const recorded: string[] = [];
    const source = sourceWith({
      rows: () => Promise.resolve(rows),
      clock,
      recorded,
    });
    const first = await source.forTurn("turn-a", { market: "au" });
    expect(first.artifact(id).status).toBe("seed");
    rows = live;
    clock.at = 10_000;
    await source.refresh();
    expect((await source.forTurn("turn-a", { market: "au" })).set).toBe(
      first.set
    );
    const next = await source.forTurn("turn-b", { market: "au" });
    expect(next.artifact(id).version).toBe(2);
    expect(source.pinnedSet("turn-a")).toBe(first.set);
    expect(source.pinnedSet("turn-b")).toBe(next.set);
    expect(source.pinnedSet("turn-c")).toBeUndefined();
    expect(recorded).toEqual([first.set, next.set]);
  });
});
