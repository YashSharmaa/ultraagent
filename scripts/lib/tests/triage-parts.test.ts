/**
 * The lanes' reading of triage's parts on the Decisions wire (SXR3I-86): no two parts share a
 * question, so a request is one part by its questions alone, and one message's triage, each part
 * once, reads as one triage, while a part asked twice, a request that mixes parts or a question of
 * no part reads as more (`e2e-market`'s riddle asked a third time).
 */
import { describe, expect, it } from "vitest";
import { secondReadingId } from "@core/turn/questions";
import { oneTriageAtMost, partOfTriage, triageParts } from "../triage-parts";

const request = (names: Iterable<string>) =>
  JSON.stringify({
    model: "fake",
    input: [],
    questions: [...names].map((name) => ({ type: "predicate", name })),
  });

const parts = Object.entries(triageParts);
const oneMessage = parts.map(([, questions]) => request(questions));
const [raced] = triageParts.raced;
const [danger] = triageParts.danger;

describe("triage's parts on the Decisions wire", () => {
  it("share no question, so each request is one part by its questions alone", () => {
    const all = parts.flatMap(([, questions]) => [...questions]);
    expect(parts).toHaveLength(5);
    expect(new Set(all).size).toBe(all.length);
  });

  it("finds each part by its own questions", () => {
    for (const [name, questions] of parts) {
      expect(partOfTriage(request(questions))).toBe(name);
    }
  });

  it("finds no part in a request that mixes two, asks none, asks another question, or is no JSON", () => {
    expect(raced).toBeDefined();
    expect(danger).toBeDefined();
    expect(partOfTriage(request([raced ?? "", danger ?? ""]))).toBeUndefined();
    expect(partOfTriage(request([]))).toBeUndefined();
    expect(partOfTriage(request([secondReadingId]))).toBeUndefined();
    expect(partOfTriage("not json")).toBeUndefined();
  });

  it("reads one message's triage as one, and a part asked twice or any other decision as more", () => {
    expect(oneTriageAtMost(oneMessage)).toEqual({
      one: true,
      parts: parts.map(([name]) => name),
    });
    expect(oneTriageAtMost([]).one).toBe(true);
    expect(
      oneTriageAtMost([...oneMessage, request(triageParts.danger)]).one
    ).toBe(false);
    expect(
      oneTriageAtMost([...oneMessage, request([secondReadingId])])
    ).toEqual({ one: false, parts: [...parts.map(([name]) => name), "other"] });
  });
});
