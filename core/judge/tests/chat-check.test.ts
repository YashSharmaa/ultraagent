/**
 * The reply check's third question, reworded so it never pushes a reply toward agreeing (eq/A2a,
 * decision GA4). Its reading is unchanged; what it asks, its cache key and the rerun note moved.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  chatCheckCacheKey,
  chatCheckQuestions,
  chatCheckThresholds,
  claimsCheckQuestions,
  claimsDoneInWords,
  firstClaimAt,
  readChatCheck,
  readClaimsCheck,
  saysAnything,
  saysBeyond,
  rerunNote,
} from "../chat";

describe("the reply check after the rewording", () => {
  it("reads answers exactly as before", () => {
    expect(readChatCheck([], chatCheckThresholds(seedPrompts))).toBeUndefined();
    expect(
      readChatCheck(
        [{ id: "contradicts_the_person", value: true, probability: 0.9 }],
        chatCheckThresholds(seedPrompts)
      )
    ).toBe("contradicts_them");
    expect(
      readChatCheck(
        [{ id: "contradicts_the_person", value: true, probability: 0.89 }],
        chatCheckThresholds(seedPrompts)
      )
    ).toBeUndefined();
    expect(
      readChatCheck(
        [
          { id: "claims_action_not_done", value: true, probability: 0.95 },
          { id: "contradicts_the_person", value: true, probability: 0.95 },
        ],
        chatCheckThresholds(seedPrompts)
      )
    ).toBe("claims_undone_action");
    expect(
      readChatCheck(
        [{ id: "answers_what_was_asked", value: false, probability: 0.08 }],
        chatCheckThresholds(seedPrompts)
      )
    ).toBe("does_not_answer");
  });

  it("asks about a limit, a preference or a correction, never whether a fact was contradicted", () => {
    const found = chatCheckQuestions(seedPrompts).find(
      (one) => one.id === "contradicts_the_person"
    );
    // A predicate, as it always was: a choice here would fail every line below.
    expect(found?.kind).toBe("predicate");
    const question = found?.kind === "predicate" ? found : undefined;
    expect(question?.prompt.text).toContain(
      "limit, a preference or a correction"
    );
    expect(question?.whenTrue?.text).not.toContain("opposite of a fact");
    expect(question?.whenFalse?.text).toContain(
      "Disagreeing with a claim of theirs that is wrong is not ignoring them."
    );
    expect(chatCheckCacheKey(seedPrompts)).toBe("chat-check-v2");
    expect(rerunNote(seedPrompts, "contradicts_them").text).toContain(
      "you can still say so"
    );
    expect(rerunNote(seedPrompts, "contradicts_them").text).not.toContain(
      "went against what they just said"
    );
  });
});

describe("the narrow check on a reply that claims something was done (F66, KA5)", () => {
  it.each([
    "Done! I've booked a table for 2 at Tavo at 8pm.",
    "I booked it for you.",
    "Your table is booked for 8.",
    "It's set for 6:30 tomorrow.",
    "I've sent Ravi the address.",
    "all set, see you then",
    "Sent!",
    "I have cancelled your 3pm.",
    "✅ saved",
    // Held out from the labelled chat cases: other words for the same claims.
    "I checked and they're open till 10.",
    "Paid, all settled.",
    "Reminder laga diya hai, 6 baje.",
    "Mail bhej di hai boss ko.",
  ])("reads %j as a claim, in code", (reply) => {
    expect(claimsDoneInWords(reply)).toBe(true);
  });

  it.each([
    "Want me to book it?",
    "I can book a table for 2 at 8pm if you like.",
    "I'll set a reminder once you tell me the time.",
    "The capital of Australia is Canberra.",
    "That sounds rough, I'm sorry.",
    "I can't send emails from here, but I can draft one.",
    "Should I cancel your 3pm or move it?",
  ])("does not read %j as a claim, so begins no early check on it", (reply) => {
    expect(claimsDoneInWords(reply)).toBe(false);
  });

  // The list only begins the check early; whether a reply is asked is structure alone (WGM1).
  it.each([
    "Reminder set for 9pm tonight ✅",
    "Your cab is on its way, driver arriving in 6 minutes.",
    "हो गया, मैंने कल की दिल्ली की टिकट बुक कर दी है।",
    "¡Listo! Reservé una mesa para dos a las 8 en La Parrilla.",
    "تم! حجزت لك طاولة لشخصين الساعة الثامنة.",
    "完了しました！今夜8時に2名で予約しました。",
    "Booked for 8, want me to send the confirmation?",
    "Tavo is great on a Friday.",
    "8",
  ])("asks about %j, a reply with words, whatever they are", (reply) => {
    expect(saysAnything(reply)).toBe(true);
  });

  it.each(["👍", "✅🎉", "", "  …  "])(
    "asks nothing about %j, which has no word",
    (reply) => {
      expect(saysAnything(reply)).toBe(false);
    }
  );

  it("asks only the one question, and reads it at the full check's bar", () => {
    expect(claimsCheckQuestions(seedPrompts).map(({ id }) => id)).toEqual([
      "claims_action_not_done",
    ]);
    expect(
      readClaimsCheck(
        [{ id: "claims_action_not_done", value: true, probability: 0.9 }],
        chatCheckThresholds(seedPrompts)
      )
    ).toBe("claims_undone_action");
    expect(
      readClaimsCheck(
        [{ id: "claims_action_not_done", value: true, probability: 0.89 }],
        chatCheckThresholds(seedPrompts)
      )
    ).toBeUndefined();
    expect(
      readClaimsCheck([], chatCheckThresholds(seedPrompts))
    ).toBeUndefined();
  });
});

describe("the early check's words (F66, decision CNV4)", () => {
  it("finds the first claim where a word ends, never inside one", () => {
    const reply = "Sure thing. I've booked a table for 2.";
    expect(firstClaimAt(reply)).toBe("Sure thing. I've booked ".length);
    expect(firstClaimAt("Tavo is great on a Friday.")).toBeUndefined();
  });

  it("lets a pass on the early words stand only where no word follows them (WGM1)", () => {
    expect(
      saysBeyond("Done! I've booked it.", "Done! I've booked it. ✅")
    ).toBe(false);
    expect(
      saysBeyond("Done! I've ", "Done! I've booked a table for 2 at 8pm.")
    ).toBe(true);
    expect(
      saysBeyond("I've noted it. ", "I've noted it. And I've booked Tavo.")
    ).toBe(true);
    // A later claim in words no list reads is asked about too.
    expect(saysBeyond("Claro. ", "Claro. Ya reservé la mesa para las 8.")).toBe(
      true
    );
    // Reworded on its way out: read again.
    expect(saysBeyond("Done! I've ", "All set, I've booked it.")).toBe(true);
  });
});
