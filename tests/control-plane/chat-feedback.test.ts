/**
 * Feedback from the chat's settings and words (FBK9, FBK10, FBK15, FBK16): the areas the
 * table takes are the areas the code offers; and the Privacy policy says what is kept, for how
 * long, and that it is tied to nobody, in the same numbers the settings hold.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { chatFeedback } from "@config/settings";
import { feedbackAreas } from "@core/feedback/scrub";

describe("feedback from the chat's settings", () => {
  it("is on everywhere, with a limit and a stated time kept", () => {
    expect(chatFeedback.on).toBe(true);
    expect(chatFeedback.offIn).toEqual([]);
    expect(chatFeedback.storedPerDay).toBeGreaterThan(0);
    expect(chatFeedback.keptDays).toBe(180);
  });

  it("takes the areas the code offers, and no other, in the table's own check", () => {
    const migration = readFileSync(
      "db/migrations/0090_chat_feedback.sql",
      "utf8"
    );
    const listed = /"area" IN \(([^)]*)\)/u.exec(migration)?.[1] ?? "";
    expect(
      [...listed.matchAll(/'([a-z]+)'/gu)].map(([, area]) => area)
    ).toEqual([...feedbackAreas]);
  });

  it("is said truly in the Privacy policy, in the settings' own numbers", () => {
    const words = JSON.stringify(publicPages.policies.privacy);
    expect(words).toMatch(/feedback/iu);
    expect(words).toContain(`${String(chatFeedback.keptDays)} days`);
    expect(controlPlane.copy.feedback.offer).toMatch(
      /name, number or account/u
    );
  });
});
