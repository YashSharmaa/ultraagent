import { describe, expect, it } from "vitest";
import {
  CobrowseOverError,
  CobrowsePacer,
  cobrowseCommit,
  cobrowseRefusal,
} from "@agent/lib/live/cobrowse";

describe("a co-browse session", () => {
  it("never takes two page actions within 10 s, on a real clock, and ends at 30 pages", async () => {
    let now = 0;
    const gaps: number[] = [];
    const pacer = new CobrowsePacer(
      () => now,
      (ms) => {
        gaps.push(ms);
        now += ms;
        return Promise.resolve();
      }
    );
    await pacer.step("page");
    now = 4_000;
    const waited = await pacer.step("act");
    expect(waited.waitedMs).toBe(6_000);
    expect(now).toBe(10_000);
    for (let page = 2; page <= 30; page += 1) {
      now += 10_000;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
      await pacer.step("page");
    }
    expect(pacer.pages).toBe(30);
    expect(gaps).toEqual([6_000]);
    now += 10_000;
    await expect(pacer.step("page")).rejects.toBeInstanceOf(CobrowseOverError);
  });

  it("presses a send only after a yes on its exact words, and a no presses nothing", async () => {
    const pacer = new CobrowsePacer(() => 0);
    const asked: string[] = [];
    let pressed = 0;
    const no = await cobrowseCommit({
      pacer,
      words: "Thanks, Thursday works",
      ask: (words) => {
        asked.push(words);
        return Promise.resolve(false);
      },
      press: () => Promise.resolve((pressed += 1)),
    });
    expect(no).toEqual({ sent: false });
    const yes = await cobrowseCommit({
      pacer,
      words: "Thanks, Thursday works",
      ask: () => Promise.resolve(true),
      press: () => Promise.resolve((pressed += 1)),
    });
    expect(yes).toEqual({ sent: true, result: 1 });
    expect(asked).toEqual(["Thanks, Thursday works"]);
  });

  it("is off wherever a market has not turned it on, which none has (N21)", () => {
    expect(cobrowseRefusal({})).toContain("N21");
    expect(cobrowseRefusal({ linkedinCobrowse: true })).toBeUndefined();
  });
});
