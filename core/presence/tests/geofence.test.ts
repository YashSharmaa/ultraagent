/**
 * Arrive and leave on a fake clock (decisions AT9 and AT10, LC-03): a live share's newest point
 * against a place, the band at the edge that keeps a wobble from being a leaving, and the time that
 * stands in when they are not sharing. The office is a made-up point in Gurugram.
 */
import { describe, expect, it } from "vitest";
import {
  distanceMetres,
  judgePlace,
  nextPlaceLookAt,
  placeSchema,
  sideOf,
} from "../geofence";
import type { LivePoint, PlaceState } from "../geofence";

const work = placeSchema.parse({
  name: "work",
  latitude: 28.4949,
  longitude: 77.0887,
});
const zone = "Asia/Kolkata";
/** Thursday 12 November 2026, 17:00 in India. */
const five = Date.parse("2026-11-12T11:30:00Z");
const minute = 60_000;

function pointAt(metresNorth: number, at: number): LivePoint {
  return {
    latitude: work.latitude + metresNorth / 111_320,
    longitude: work.longitude,
    at,
    until: at + 60 * minute,
  };
}

describe("the place's edge", () => {
  it("measures metres, and keeps a band past the radius", () => {
    const metres = distanceMetres(work, pointAt(500, five));
    expect(metres).toBeGreaterThan(495);
    expect(metres).toBeLessThan(505);
    expect(sideOf(work, pointAt(100, five))).toBe("inside");
    expect(sideOf(work, pointAt(200, five))).toBe("edge");
    expect(sideOf(work, pointAt(400, five))).toBe("outside");
  });
});

describe("leaving work", () => {
  it("goes once they are seen in and then out, and once only that day", () => {
    let state: PlaceState = {};
    const look = (point: LivePoint | undefined, now: number) => {
      const judged = judgePlace({
        place: work,
        on: "leave",
        state,
        point,
        fallbackAt: "18:00",
        zone,
        now,
      });
      state = judged.state;
      return judged.outcome === "fire" ? judged.how : "wait";
    };
    // First seen outside: they have not left work, they were never there.
    expect(look(pointAt(800, five), five)).toBe("wait");
    expect(look(pointAt(20, five + 10 * minute), five + 10 * minute)).toBe(
      "wait"
    );
    // The wobble at the door is nothing.
    expect(look(pointAt(210, five + 20 * minute), five + 20 * minute)).toBe(
      "wait"
    );
    expect(look(pointAt(900, five + 30 * minute), five + 30 * minute)).toBe(
      "leave"
    );
    expect(look(pointAt(20, five + 40 * minute), five + 40 * minute)).toBe(
      "wait"
    );
    expect(look(pointAt(900, five + 50 * minute), five + 50 * minute)).toBe(
      "wait"
    );
  });

  it("goes at 6 pm when they aren't sharing, and says so", () => {
    const judged = judgePlace({
      place: work,
      on: "leave",
      state: {},
      point: undefined,
      fallbackAt: "18:00",
      zone,
      now: five + 61 * minute,
    });
    expect(judged).toMatchObject({ outcome: "fire", how: "fallback" });
    // Before then it waits, and it looks again at 6 pm.
    expect(
      judgePlace({
        place: work,
        on: "leave",
        state: {},
        point: undefined,
        fallbackAt: "18:00",
        zone,
        now: five,
      }).outcome
    ).toBe("wait");
    expect(
      new Date(
        nextPlaceLookAt({
          fallbackAt: "18:00",
          zone,
          now: five + 50 * minute,
          firedToday: false,
        })
      ).toISOString()
    ).toBe("2026-11-12T12:30:00.000Z");
  });

  it("waits for the real leaving while they share, even past 6 pm", () => {
    const judged = judgePlace({
      place: work,
      on: "leave",
      state: { inside: true, seenAt: five },
      point: pointAt(10, five + 65 * minute),
      fallbackAt: "18:00",
      zone,
      now: five + 65 * minute,
    });
    expect(judged.outcome).toBe("wait");
  });

  it("treats a stale point as no share at all", () => {
    const stale: LivePoint = {
      ...pointAt(10, five),
      until: five + 300 * minute,
    };
    const judged = judgePlace({
      place: work,
      on: "leave",
      state: { inside: true },
      point: stale,
      fallbackAt: "18:00",
      zone,
      now: five + 70 * minute,
    });
    expect(judged).toMatchObject({ outcome: "fire", how: "fallback" });
  });
});

describe("arriving", () => {
  it("goes on the first point inside, and not on a weekday it isn't for", () => {
    const home = placeSchema.parse({
      name: "home",
      latitude: 12.9116,
      longitude: 77.6474,
    });
    const near: LivePoint = {
      latitude: home.latitude,
      longitude: home.longitude,
      at: five,
      until: five + 30 * minute,
    };
    expect(
      judgePlace({
        place: home,
        on: "arrive",
        state: {},
        point: near,
        zone,
        now: five,
      })
    ).toMatchObject({ outcome: "fire", how: "arrive" });
    // Thursday is 4: a reminder for weekends only waits.
    expect(
      judgePlace({
        place: home,
        on: "arrive",
        state: {},
        point: near,
        days: [0, 6],
        zone,
        now: five,
      }).outcome
    ).toBe("wait");
  });
});
