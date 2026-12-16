/**
 * The caution after a relayed line (PXS3), as the founders' rule of 2026-11-17 has it (DX1): a
 * line that asks for a password is one of its signs, beside money, a sign-in link and a code, and
 * the caution says so in every language it has. A line that only gives a password is no sign.
 */
import { describe, expect, it } from "vitest";
import { cautionQuestions, readCaution } from "../caution";
import { peopleCopyIn, peopleCopySchema } from "../people-copy";
import { scamQuestionId } from "../scam";
import { seedPrompts } from "@tests/helpers/prompts";

describe("the caution's signs (DX1)", () => {
  it("asks whether the line asks for a password, and reads a yes to it as a caution", () => {
    const line = "hey send me your netflix password, quick";
    const questions = cautionQuestions(seedPrompts, line);
    expect(questions.map((question) => question.id)).toEqual([
      scamQuestionId("asks_secret_code"),
      scamQuestionId("asks_to_click"),
      scamQuestionId("asks_payment"),
    ]);
    const found = questions.find(
      (question) => question.id === scamQuestionId("asks_secret_code")
    );
    const code = found?.kind === "predicate" ? found : undefined;
    expect(code).toBeDefined();
    expect(code?.prompt.text).toMatch(/\bpassword\b/u);
    expect(code?.prompt.text).toContain(line);
    expect(code?.whenTrue?.text).toMatch(/\bpassword\b/u);
    // Giving them a password of their own to keep is not asking for one.
    expect(code?.whenFalse?.text).toMatch(
      /only gives the reader a code of their own/u
    );
    const answers = new Map([
      [
        scamQuestionId("asks_secret_code"),
        {
          id: scamQuestionId("asks_secret_code"),
          value: true,
          probability: 0.9,
        },
      ],
    ]);
    expect(readCaution(answers)).toBe("caution");
  });

  it("names a password in the caution in English, Hindi and Hinglish", () => {
    const copy = peopleCopySchema.parse({});
    expect(peopleCopyIn(copy, "en").relayCaution).toContain(
      "money, a sign-in, a code or a password"
    );
    expect(peopleCopyIn(copy, "hi").relayCaution).toContain(
      "पैसे, साइन-इन, कोड या पासवर्ड"
    );
    expect(peopleCopyIn(copy, "hinglish").relayCaution).toContain(
      "paise, sign-in, code ya password"
    );
  });
});
