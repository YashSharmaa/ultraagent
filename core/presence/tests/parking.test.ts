import { describe, expect, it } from "vitest";
import {
  aboutDistance,
  currentPoint,
  isFresh,
  keepsHistoryPoint,
  pointText,
  presenceLimits,
  shareEndsAt,
  straightLineM,
  validPoint,
} from "../latest";
import { parkingWordsIn } from "../parking";

describe("the presence store's point (LOC1)", () => {
  const point = {
    latitude: 12.9716,
    longitude: 77.5946,
    at: 1000,
    until: 5000,
  };

  it("is the newest point while its share runs, and nothing after", () => {
    expect(currentPoint(point, 4999)).toEqual(point);
    expect(currentPoint(point, 5000)).toBeUndefined();
    expect(currentPoint(undefined, 0)).toBeUndefined();
  });

  it("ends a share at its period, held to a day", () => {
    expect(shareEndsAt(0, 1200)).toBe(1_200_000);
    expect(shareEndsAt(0, 0x7f_ff_ff_ff)).toBe(presenceLimits.longestShareMs);
    expect(shareEndsAt(10, -5)).toBe(10);
  });

  it("says where they are now only while the point is fresh", () => {
    expect(isFresh(point, 1000 + presenceLimits.freshForMs)).toBe(true);
    expect(isFresh(point, 1001 + presenceLimits.freshForMs)).toBe(false);
  });

  it("keeps a history point only every few minutes, and only a real place", () => {
    expect(keepsHistoryPoint(undefined, 0)).toBe(true);
    expect(keepsHistoryPoint(0, presenceLimits.historyEveryMs - 1)).toBe(false);
    expect(keepsHistoryPoint(0, presenceLimits.historyEveryMs)).toBe(true);
    expect(validPoint(91, 0)).toBe(false);
    expect(validPoint(Number.NaN, 0)).toBe(false);
    expect(validPoint(-33.86, 151.2)).toBe(true);
  });

  it("says a distance as a straight line, always about", () => {
    const parked = { latitude: 12.9716, longitude: 77.5946 };
    const near = { latitude: 12.9746, longitude: 77.5946 };
    const metres = straightLineM(parked, near);
    expect(metres).toBeGreaterThan(320);
    expect(metres).toBeLessThan(345);
    expect(aboutDistance(metres)).toBe("about 330 m");
    expect(aboutDistance(1234)).toBe("about 1.2 km");
    expect(aboutDistance(15_400)).toBe("about 15 km");
    expect(aboutDistance(2)).toBe("about 10 m");
    expect(pointText(parked)).toBe("12.97160, 77.59460");
  });
});

describe("parking words, read at the door (LC-04, LOC3)", () => {
  it("reads where they parked and the question, whole messages only", () => {
    expect(parkingWordsIn("I parked here")).toBe("parked");
    expect(parkingWordsIn("parked")).toBe("parked");
    expect(parkingWordsIn("remember where I parked")).toBe("parked");
    expect(parkingWordsIn("this is where I parked")).toBe("parked");
    expect(parkingWordsIn("where did I park?")).toBe("where");
    expect(parkingWordsIn("Where's my car")).toBe("where");
    expect(
      parkingWordsIn("I parked outside, find me a cafe nearby")
    ).toBeUndefined();
    expect(
      parkingWordsIn("where did I park last christmas in goa")
    ).toBeUndefined();
  });

  it("reads the day of history on and off, and forgetting every location", () => {
    expect(parkingWordsIn("location history on")).toBe("history_on");
    expect(parkingWordsIn("turn on location history")).toBe("history_on");
    expect(parkingWordsIn("location history off")).toBe("history_off");
    expect(parkingWordsIn("stop keeping my location")).toBe("history_off");
    expect(parkingWordsIn("forget my location")).toBe("forget");
    expect(parkingWordsIn("delete where I parked")).toBe("forget");
    expect(parkingWordsIn("delete my calendar")).toBeUndefined();
  });
});
