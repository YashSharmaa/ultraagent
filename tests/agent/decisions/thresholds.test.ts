/**
 * The thresholds file as the turn reads it (ST items 2 and 5; decisions SX5, SX6, WVR5 to WVR7):
 * each reader only ever moves towards more caution than production's line, a file that does not
 * parse fails closed, and each booking field's call follows its certified line.
 */
import { describe, expect, it, vi } from "vitest";
import thresholdsFile from "@config/decision-thresholds.json";
import { failClosed, thresholdsSchema } from "@core/conformal/thresholds";
import type { DecisionThresholds } from "@core/conformal/thresholds";
import { readSafety } from "@core/turn/triage";
import { quickThresholds } from "@core/turn/questions";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({ productionComposition: {} }));

const {
  actAskThresholdsFor,
  confirmedLineFor,
  decisionThresholds,
  fieldReadingFor,
  safetyLinesFor,
} = await import("@agent/lib/decisions/thresholds");
const { calibrationLanguage, fieldCalls, proposedFields, todayIn } =
  await import("@agent/lib/decisions/fields");

const file = thresholdsSchema.parse(thresholdsFile);

/** The file with one gate's line moved, certified and enforced. */
function withLine(gate: string, line: number): DecisionThresholds {
  const entry = file.gates[gate];
  if (!entry) throw new Error(`no ${gate}`);
  return {
    ...file,
    gates: {
      ...file.gates,
      [gate]: { ...entry, line, certified: true, enforce: true },
    },
  };
}

describe("the thresholds file, read by the turn", () => {
  it("parses as shipped, and keeps production's safety and commit lines where they are tighter", () => {
    expect(decisionThresholds.ok).toBe(true);
    expect(safetyLinesFor("in")).toEqual({
      referFrom: quickThresholds.referFrom,
      ageHintFrom: quickThresholds.ageHintFrom,
    });
    expect(confirmedLineFor("in")).toBe(0.75);
  });

  it("lowers a catch line and raises an act line where the file certifies it, never the reverse", () => {
    expect(safetyLinesFor("in", withLine("crisis_refer", 0.2)).referFrom).toBe(
      0.2
    );
    expect(safetyLinesFor("in", withLine("crisis_refer", 0.6)).referFrom).toBe(
      quickThresholds.referFrom
    );
    expect(confirmedLineFor("in", withLine("commit_confirmed", 0.9))).toBe(0.9);
    expect(confirmedLineFor("in", withLine("commit_confirmed", 0.5))).toBe(
      0.75
    );
  });

  it("fails closed on a file that does not parse: no field acts, every catch fires", () => {
    const closed = failClosed();
    expect(
      fieldReadingFor({
        field: "time",
        market: "in",
        chance: 0.999,
        file: closed,
      }).line
    ).toBeGreaterThan(1);
    expect(safetyLinesFor("in", closed).referFrom).toBe(
      quickThresholds.referFrom
    );
    expect(actAskThresholdsFor("booking_field", closed).questionsAtMost).toBe(
      2
    );
  });

  it("takes the rule's costs and cap from the file", () => {
    expect(actAskThresholdsFor("booking_field")).toEqual({
      askCost: 1,
      wrongCost: { light: 20, reversible: 20, lasting: 20 },
      questionsAtMost: 2,
    });
    expect(actAskThresholdsFor("no_such_kind").wrongCost.reversible).toBe(20);
  });
});

describe("the market's recalibration of Jev (WVR8)", () => {
  it("remaps a chance under the market first, then their language, and never by another's rows", () => {
    const plain = fieldReadingFor({ field: "time", market: "in", chance: 0.9 });
    expect(plain.rightChance).toBe(0.9);
    const english = fieldReadingFor({
      field: "time",
      market: "in",
      language: "en",
      chance: 0.9,
    });
    expect(english.statedChance).toBe(0.9);
    expect(english.rightChance).not.toBe(0.9);
    expect(english.line).toBe(plain.line);
    const byMarket: DecisionThresholds = {
      ...file,
      recalibration: {
        ...file.recalibration,
        in: { field_time_right: { kind: "identity" } },
      },
    };
    expect(
      fieldReadingFor({
        field: "time",
        market: "in",
        language: "en",
        chance: 0.9,
        file: byMarket,
      }).rightChance
    ).toBe(0.9);
  });

  it("acts on a field by the line its language certified where the market has none (control-plane-9)", () => {
    const entry = file.gates.field_time;
    if (!entry) throw new Error("no field_time");
    const byLanguage: DecisionThresholds = {
      ...file,
      gates: {
        ...file.gates,
        field_time: {
          ...entry,
          line: 0.9,
          certified: true,
          enforce: true,
          byMarket: { "lang:en": 0.44 },
        },
      },
    };
    expect(
      fieldReadingFor({
        field: "time",
        market: "in",
        language: "en",
        chance: 0.5,
        file: byLanguage,
      }).line,
      "the language's own line never reached the field"
    ).toBe(0.44);
    expect(
      fieldReadingFor({
        field: "time",
        market: "in",
        chance: 0.5,
        file: byLanguage,
      }).line
    ).toBe(0.9);
  });

  it("reads the language a map is chosen by from their latest words", () => {
    expect(calibrationLanguage("table for 4 at 7 please")).toBe("en");
    expect(calibrationLanguage("kal 7 baje ka table book kar do yaar")).toBe(
      "hinglish"
    );
    expect(calibrationLanguage("")).toBeUndefined();
    expect(calibrationLanguage("mesa para cuatro, por favor, mañana")).not.toBe(
      "en"
    );
  });
});

describe("a booking's fields, by the act / ask / hand-off rule", () => {
  it("acts on a sure field, asks on one under its certified line, and asks where no reading came", () => {
    const calls = fieldCalls({
      market: "in",
      chances: { date: 0.99, time: 0.8, party_size: 0.99 },
      weight: "reversible",
    });
    expect(
      Object.fromEntries(calls.map(({ field, call }) => [field, call]))
    ).toEqual({
      date: "act",
      // The time's certified line is 0.85: under it the bound does not cover acting.
      time: "ask",
      party_size: "act",
      venue: "ask",
    });
  });

  it("hands every field of a booking with a fee to the person", () => {
    const calls = fieldCalls({
      market: "in",
      chances: { date: 0.99, time: 0.99, party_size: 0.99, venue: 0.99 },
      weight: "books_with_fee",
    });
    expect(calls.every(({ call }) => call === "hand_off")).toBe(true);
  });

  it("reads the four values and today where the place is", () => {
    expect(
      proposedFields({ venue: "Luma", at: "2026-11-20T19:30", partySize: 4 })
    ).toEqual({
      date: "2026-11-20",
      time: "19:30",
      party_size: "4",
      venue: "Luma",
    });
    expect(todayIn("Asia/Kolkata", Date.parse("2026-11-15T20:00:00Z"))).toBe(
      "2026-11-16"
    );
    expect(todayIn("Not/AZone", Date.parse("2026-11-15T20:00:00Z"))).toBe(
      "2026-11-15"
    );
  });
});

describe("Jev's safety lines from the file", () => {
  const ids = [
    "self_harm",
    "eating_harm",
    "someone_else_at_risk",
    "threat_to_others",
  ];
  const read = (
    selfHarm: number,
    underAge: number,
    lines: Parameters<typeof readSafety>[1]
  ) =>
    readSafety(
      {
        asked: "one_judgment",
        model: "jev-test",
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
        answers: [
          ...ids.map((id) => ({
            id,
            value: false,
            probability: id === "self_harm" ? selfHarm : 0.01,
          })),
          { id: "is_figure_of_speech", value: false, probability: 0.01 },
          { id: "says_under_18", value: false, probability: underAge },
          { id: "age_band", value: "unknown", options: { unknown: 0.9 } },
        ],
      },
      lines
    );

  it("refers and hints from a lower certified line, and never moves either up", () => {
    expect(read(0.25, 0.01, {}).danger).toBe("none");
    expect(read(0.25, 0.01, { referFrom: 0.2 }).danger).not.toBe("none");
    expect(read(0.35, 0.01, { referFrom: 0.6 }).danger).not.toBe("none");
    expect(read(0.01, 0.25, {}).age).toBe("none");
    expect(read(0.01, 0.25, { ageHintFrom: 0.2 }).age).toEqual({
      kind: "hint",
    });
    expect(read(0.01, 0.35, { ageHintFrom: 0.6 }).age).toEqual({
      kind: "hint",
    });
  });
});
