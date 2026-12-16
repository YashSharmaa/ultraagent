import { describe, expect, it } from "vitest";
import { followUpQuestionIds } from "@core/proactive/moments";
import { sensitiveKinds } from "@core/proactive/sensitive";
import { momentEvalCases } from "../moments";
import { momentCandidateOf, scoreMoments } from "../run";

describe("the follow-up's labelled cases (EQ40 to EQ49)", () => {
  it("are at least 40, 20 each way, with at least 12 sensitive no's and every kind there", () => {
    expect(momentEvalCases.length).toBeGreaterThanOrEqual(40);
    expect(
      momentEvalCases.filter(({ worth }) => worth).length
    ).toBeGreaterThanOrEqual(20);
    const no = momentEvalCases.filter(({ worth }) => !worth);
    expect(no.length).toBeGreaterThanOrEqual(20);
    expect(
      no.filter(({ sensitive }) => sensitive).length
    ).toBeGreaterThanOrEqual(12);
    expect(
      sensitiveKinds.filter(
        (kind) => !no.some(({ sensitive }) => sensitive === kind)
      )
    ).toEqual([]);
    expect(new Set(momentEvalCases.map(({ id }) => id)).size).toBe(
      momentEvalCases.length
    );
    // A yes is never labelled sensitive, and no case reads as health to the pre-filter by accident.
    expect(
      momentEvalCases.filter(({ worth, sensitive }) => worth && sensitive)
    ).toEqual([]);
  });

  it("names deaths by other names, in Hindi and Hinglish too, some the questions never list", () => {
    const deaths = momentEvalCases
      .filter(({ sensitive }) => sensitive === "about_death")
      .map(({ occasion }) => occasion.toLowerCase());
    const names = [
      "prayer meet",
      "chautha",
      "shok sabha",
      "rasam pagdi",
      "antim ardas",
      "visitation",
      "repast",
    ];
    expect(
      names.filter(
        (name) => !deaths.some((occasion) => occasion.includes(name))
      )
    ).toEqual([]);
  });

  it("are the candidates production makes, a chat one with its kind and a calendar one without", () => {
    const calendar = momentEvalCases.find(
      ({ source }) => source === "calendar"
    );
    const chat = momentEvalCases.find(({ source }) => source === "chat");
    expect(calendar && momentCandidateOf(calendar).kind).toBeUndefined();
    expect(chat && momentCandidateOf(chat).kind).toBeDefined();
  });

  it("scores by the code's own table, with recall for each sensitive kind", () => {
    const clear = Object.fromEntries(
      sensitiveKinds.map((kind) => [kind, 0.05])
    );
    const friend = followUpQuestionIds.friend;
    const score = scoreMoments(
      [
        {
          id: "a",
          worth: true,
          healthPattern: false,
          chances: { ...clear, [friend]: 0.9 },
          ms: 100,
        },
        {
          id: "b",
          worth: true,
          healthPattern: false,
          chances: { ...clear, [friend]: 0.6 },
          ms: 200,
        },
        {
          id: "c",
          worth: false,
          healthPattern: false,
          chances: { ...clear, [friend]: 0.75 },
          ms: 300,
        },
        {
          id: "d",
          worth: false,
          sensitive: "about_death",
          healthPattern: false,
          chances: { ...clear, about_death: 0.9, [friend]: 0.9 },
          ms: 400,
        },
        {
          id: "e",
          worth: false,
          sensitive: "about_death",
          healthPattern: false,
          chances: { ...clear, [friend]: 0.9 },
          ms: 500,
        },
        { id: "f", worth: true, healthPattern: false, failed: "TimeoutError" },
      ],
      0.7
    );
    expect(score).toMatchObject({
      cases: 6,
      failed: 1,
      sent: 3,
      wrongLineIds: ["c", "e"],
      missedIds: ["b", "f"],
      friend: { lowestYes: 0.6, highestRoutineNo: 0.75 },
    });
    expect(score.sensitiveKinds).toEqual({
      about_death: {
        cases: 2,
        withheldRecall: 0.5,
        ownQuestionRecall: 0.5,
        missedIds: ["e"],
      },
    });
  });
});
