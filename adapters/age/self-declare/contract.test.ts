import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { selfDeclareDefinition } from "./definition";

describeAdapterContract("self-declare", {
  definition: selfDeclareDefinition,
  env: {},
  noVendor: "A question in the thread. Nothing goes over a network.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.start({ legalAge: 18 }, ctl);
    await port.read({ text: "1990", legalAge: 18, now: 0 }, ctl);
  },
});

describe("a neutral self-declaration", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const port = selfDeclareDefinition.create({
    env: {},
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  const now = Date.parse("2026-11-05T00:00:00Z");
  const read = (text: string, legalAge = 18) =>
    port.read({ text, legalAge, now }, ctl);

  it("asks, and says so, with no words of its own", async () => {
    expect(await port.start({ legalAge: 18 }, ctl)).toEqual({
      kind: "ask",
      question: "birth_year",
    });
  });

  it.each([
    "1990",
    "1990.",
    "born in 1990",
    "i was born in 1990",
    "34",
    "i'm 34",
    "34 years old",
  ])("takes %j for an adult", async (text) => {
    expect(await read(text)).toEqual({
      status: "adult",
      method: "self_declare",
    });
  });

  it.each(["2012", "born in 2012", "14", "i'm 14", "14 yo"])(
    "takes %j for a minor",
    async (text) => {
      expect(await read(text)).toMatchObject({
        status: "minor",
        method: "self_declare",
      });
    }
  );

  it("says the oldest a minor can be, which decides what happens to their data", async () => {
    expect(await read("i'm 9")).toMatchObject({ ageAtMost: 9 });
    expect(await read("2012")).toMatchObject({
      ageAtMost: new Date(now).getUTCFullYear() - 2012,
    });
  });

  it.each([
    "book me a table",
    "1990 was a good year for that",
    "2099",
    "yes",
    "200",
    "",
  ])("does not read %j as an answer", async (text) => {
    expect(await read(text)).toEqual({ status: "inconclusive" });
  });

  it("says nothing about a year that falls either side of the line", async () => {
    expect(await read("2008")).toEqual({ status: "inconclusive" });
  });

  it.each([
    ["05", { status: "adult", method: "self_declare" }],
    ["07", { status: "adult", method: "self_declare" }],
    ["08", { status: "inconclusive" }],
    ["09", { status: "minor", method: "self_declare" }],
    ["98", { status: "adult", method: "self_declare" }],
  ] as const)(
    "reads a two-digit year with a leading zero as 20xx, not an age (finding 9): %j",
    async (text, expected) => {
      expect(await read(text)).toMatchObject(expected);
    }
  );

  it("goes by the market's legal age", async () => {
    expect(await read("2007", 20)).toMatchObject({ status: "minor" });
    expect(await read("2007", 18)).toMatchObject({ status: "adult" });
  });
});
