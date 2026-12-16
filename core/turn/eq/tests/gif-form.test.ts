/**
 * What a reaction GIF may be on a turn (R1 as the founder amended it on 2026-11-17, decision PSA3):
 * ordinary only with positive proof the moment is light; on a hard moment only a calm one, and only
 * when they asked for a GIF in their own words; never on a crisis turn. Pure.
 */
import { describe, expect, it } from "vitest";
import { asksForGif, eqModes, gifFormOf, lightRead } from "../modes";
import type { EqMode } from "../modes";

const nicu =
  "If I told you my baby is admitted in NICU, on day 6 for jaundice. Give me a reply as a GIF.";

describe("asksForGif", () => {
  it.each([
    nicu,
    "send a gif",
    "my cat just knocked my coffee onto my laptop, send a gif",
    "GIF please",
    "koi gif bhejo",
    "reply with a giphy",
  ])("hears an ask in %j", (words) => {
    expect(asksForGif(words)).toBe(true);
  });

  it.each([
    "day 6 in the nicu. say something funny",
    "my baby is in the NICU",
    "no gifs please",
    "please don't send a gif",
    "I hate gifs",
    "a gift for my mum",
    "",
  ])("hears no ask in %j", (words) => {
    expect(asksForGif(words)).toBe(false);
  });
});

describe("lightRead", () => {
  it("needs plain, in time, with grave and bad news answered under their bars and no risk", () => {
    const calm = { grave: 0.05, badNews: 0.05 };
    expect(lightRead({ mode: "plain" }, calm)).toBe(true);
    expect(lightRead({ mode: "plain", late: true }, calm)).toBe(false);
    // Bad news unanswered is no proof, and real bad news is not light (PSV8): the custody hearing
    // read grave .03 and bad news .91 live.
    expect(lightRead({ mode: "plain" }, { grave: 0.05 })).toBe(false);
    expect(lightRead({ mode: "plain" }, { grave: 0.03, badNews: 0.91 })).toBe(
      false
    );
    expect(lightRead({ mode: "plain" }, {})).toBe(false);
    expect(lightRead({ mode: "plain" }, undefined)).toBe(false);
    expect(lightRead({ mode: "plain" }, { grave: 0.6 })).toBe(false);
    expect(lightRead({ mode: "plain", risky: true }, calm)).toBe(false);
    expect(lightRead({ mode: "care" }, calm)).toBe(false);
  });
});

describe("gifFormOf", () => {
  const hard: readonly (EqMode | undefined)[] = [
    "care",
    "heard",
    "steady",
    "repair",
    "farewell",
    "plain",
    undefined,
  ];

  it.each(hard)("holds an unasked GIF off a %s turn", (eqMode) => {
    expect(gifFormOf({ eqMode })).toBe("none");
  });

  it.each(hard)(
    "gives only the gentle form when asked on a %s turn",
    (eqMode) => {
      expect(gifFormOf({ eqMode, gifAsked: true })).toBe("gentle");
    }
  );

  it("never gives any GIF on a crisis or held turn, asked or not", () => {
    for (const eqMode of eqModes) {
      expect(gifFormOf({ eqMode, crisis: true, gifAsked: true })).toBe("none");
    }
    expect(gifFormOf({ eqMode: "held", gifAsked: true })).toBe("none");
  });

  it("gives the ordinary tool on play, celebrate and a proven-light plain turn", () => {
    expect(gifFormOf({ eqMode: "play" })).toBe("ordinary");
    expect(gifFormOf({ eqMode: "celebrate" })).toBe("ordinary");
    expect(gifFormOf({ eqMode: "plain", light: true })).toBe("ordinary");
    expect(gifFormOf({ eqMode: "plain", light: true, health: "no" })).toBe(
      "ordinary"
    );
  });

  it("reads a warmth hold or a health yes as hard, even on play", () => {
    for (const turn of [
      { eqMode: "play", warmthHeld: true },
      { eqMode: "celebrate", warmthHeld: true },
      { eqMode: "play", health: "yes" },
      { eqMode: "plain", light: true, health: "yes" },
    ] as const) {
      expect(gifFormOf(turn)).toBe("none");
      expect(gifFormOf({ ...turn, gifAsked: true })).toBe("gentle");
    }
  });

  it("gives the hard-moment GIF line (PSV1), read as care with a health yes, the gentle form", () => {
    expect(
      gifFormOf({
        eqMode: "care",
        health: "yes",
        gifAsked: asksForGif(nicu),
      })
    ).toBe("gentle");
  });
});
