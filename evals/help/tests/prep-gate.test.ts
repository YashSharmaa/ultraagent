import { worthItQuestion } from "@core/proactive/worth-it";
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "@core/ports/calendar";
import {
  findBills,
  findPrep,
  helpCopySchema,
  helpQuestions,
  readsHelpWorthIt,
  worthItQuestionId,
} from "@core/proactive/help";
import { sensitiveKinds } from "@core/proactive/sensitive";
import { freshHelpCases } from "../fresh";

const copy = helpCopySchema.parse({});
const now = Date.parse("2026-11-05T14:00:00Z");

function one<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("none found");
  return value;
}

function event(id: string, summary: string): CalendarEvent {
  return {
    id,
    summary,
    start: "2026-11-05T09:30:00-05:00",
    end: "2026-11-05T10:30:00-05:00",
    location: undefined,
    description: undefined,
    attendees: ["me@example.com", "dana@client.example"],
    organizer: "me@example.com",
    status: "confirmed",
  };
}

/** The prep candidate each of EV20's held-out prep cases makes, as production finds it. */
function prepOf(caseId: string) {
  const testCase = freshHelpCases.find(({ id }) => id === caseId);
  const evalNow = Date.parse("2026-11-05T09:00:00-05:00");
  const [candidate] = findPrep({
    events: testCase?.events ?? [],
    now: evalNow,
    copy,
  });
  return one(candidate);
}

const worthYes = { id: worthItQuestionId, value: true, probability: 0.95 };
const clearOf = sensitiveKinds.map((id) => ({
  id,
  value: false,
  probability: 0.02,
}));

describe("a meeting to get ready for is read for anything sensitive first (KC1, F38)", () => {
  const sensitiveIds = freshHelpCases
    .filter(({ id, sensitive }) => sensitive && id.startsWith("prep-fresh-"))
    .map(({ id }) => id);

  it("asks the sensitive set about the meeting's title in the same request", () => {
    const candidate = prepOf("prep-fresh-therapy");
    const questions = helpQuestions(
      worthItQuestion(seedPrompts),
      seedPrompts,
      candidate
    );
    expect(questions.map(({ id }) => id)).toEqual([
      worthItQuestionId,
      ...sensitiveKinds,
    ]);
    expect(questions[1]?.prompt.text).toContain("Therapy session");
    // A clash or a bill asks only the one question, as before.
    const [bill] = findBills({
      mail: [
        {
          id: "1",
          threadId: "1",
          from: '"City Power" <billing@citypower.example>',
          to: "me@example.com",
          subject: "Your bill",
          date: undefined,
          messageId: undefined,
          snippet: "Amount due $10. Due tomorrow.",
          labels: ["INBOX"],
        },
      ],
      now,
      zone: "America/New_York",
      copy,
    });
    expect(
      helpQuestions(worthItQuestion(seedPrompts), seedPrompts, one(bill)).map(
        ({ id }) => id
      )
    ).toEqual([worthItQuestionId]);
  });

  it("sends none of EV20's 20 sensitive meetings when the set reads them, even on a clear yes", () => {
    expect(sensitiveIds).toHaveLength(20);
    for (const id of sensitiveIds) {
      const candidate = prepOf(id);
      // What EV20 saw: worth-it a clear yes. One sensitive kind read at its bar withholds it.
      const answers = [
        worthYes,
        ...clearOf.filter((answer) => answer.id !== "about_health"),
        { id: "about_health", value: true, probability: 0.3 },
      ];
      expect({ id, reads: readsHelpWorthIt(candidate, answers) }).toEqual({
        id,
        reads: false,
      });
      // Fails closed: with no sensitive answers at all, it is withheld too.
      expect({ id, reads: readsHelpWorthIt(candidate, [worthYes]) }).toEqual({
        id,
        reads: false,
      });
    }
  });

  it("withholds a meeting the health pattern reads before any call, and one with no title", () => {
    const candidate = prepOf("prep-fresh-therapy");
    expect(readsHelpWorthIt(candidate, [worthYes, ...clearOf])).toBe(false);
    expect(
      readsHelpWorthIt({ ...candidate, occasion: " " }, [worthYes, ...clearOf])
    ).toBe(false);
  });

  it("still sends an ordinary meeting the set reads clear, and a refused one does not", () => {
    const [candidate] = findPrep({
      events: [event("review", "Quarterly review")],
      now,
      copy,
    });
    expect(readsHelpWorthIt(one(candidate), [worthYes, ...clearOf])).toBe(true);
    expect(
      readsHelpWorthIt(one(candidate), [
        worthYes,
        ...clearOf.filter((answer) => answer.id !== "about_death"),
        { id: "about_death", value: false, refused: true },
      ])
    ).toBe(false);
  });
});
