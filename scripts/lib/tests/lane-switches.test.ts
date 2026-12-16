/**
 * The switches a real-stack lane may turn on in its own server's plane, and the first-bubble tally
 * it prints (beta one gate stage, decision BOG4). Made-up rows only: closed codes and counts.
 */
import { describe, expect, it } from "vitest";
import { launchFeatures } from "../../../config/features.ts";
import { coverageFeatures } from "../../../config/market-coverage.ts";
import {
  firstBubbleTally,
  firstBubbleTallyLine,
  laneSwitchNames,
  laneSwitchOverlay,
  laneSwitchesFrom,
} from "../lane-switches.ts";

describe("a lane's own switches (BOG4)", () => {
  it("are off unless named, and the overlay is empty then", () => {
    expect(laneSwitchesFrom(["--port-base", "62040"])).toEqual({});
    expect(laneSwitchOverlay({})).toEqual({});
  });

  it("turns each named switch on in the lane's own markets only", () => {
    const switches = laneSwitchesFrom([
      "--switches",
      "chatFirstBubbleEarly=true,chatSentinelHandOver=true",
    ]);
    expect(switches).toEqual({
      chatFirstBubbleEarly: true,
      chatSentinelHandOver: true,
    });
    expect(laneSwitchOverlay(switches)).toEqual({
      "markets.us.features.chatFirstBubbleEarly": true,
      "markets.in.features.chatFirstBubbleEarly": true,
      "markets.au.features.chatFirstBubbleEarly": true,
      "markets.us.features.chatSentinelHandOver": true,
      "markets.in.features.chatSentinelHandOver": true,
      "markets.au.features.chatSentinelHandOver": true,
    });
  });

  it("knows only switches that exist and are off in the file", () => {
    const files = { ...launchFeatures, ...coverageFeatures };
    for (const name of laneSwitchNames) {
      expect(files[name]).toBe(false);
    }
    expect(() =>
      laneSwitchesFrom(["--switches", "replyAtTriage=true"])
    ).toThrow(/knows no switch/u);
    expect(() => laneSwitchesFrom(["--switches", "screenQueue=yes"])).toThrow(
      /true or false/u
    );
    expect(() => laneSwitchesFrom(["--switches"])).toThrow(/names no switch/u);
  });
});

describe("the first-bubble tally (BOG4)", () => {
  it("reads released, held and every cut reason from the lane's own rows", () => {
    expect(firstBubbleTally).toContain("first_bubble_release");
    const line = firstBubbleTallyLine(
      [
        "released|none|none|3|3",
        "released|tool|none|1|1",
        "released|none|repeat|1|1",
        "held|none|none|2|2",
        "none|none|none|9|4",
      ].join("\n")
    );
    expect(line).toBe(
      "first bubble: 5 released early, 2 held, 4 more settled (not asked), cut: tool 1, repeat dropped 1, of 16 turns"
    );
    expect(firstBubbleTallyLine("")).toBe(
      "first bubble: 0 released early, 0 held, 0 more settled (not asked), cut: none, repeat dropped 0, of 0 turns"
    );
  });
});
