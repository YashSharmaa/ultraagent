/**
 * A composer's one offer of the next step, out of its words so its hand-back says it last (SXS2-4,
 * SXS3-3): only the last sentence of the last line, and only where it asks. Made-up businesses.
 */
import { describe, expect, it } from "vitest";
import { offerAtEnd } from "../fan-in";

describe("the offer a composer's words end on (SXS3-3)", () => {
  it("takes out the question they end on, on its own line or after a sentence", () => {
    expect(
      offerAtEnd(
        "Exit costs ₹54,000 in the first year.\nWant me to draft the email to Northwind?"
      )
    ).toEqual({
      said: "Exit costs ₹54,000 in the first year.",
      offer: "Want me to draft the email to Northwind?",
    });
    expect(
      offerAtEnd(
        "It renews unless you give 60 days' notice. Shall I set a reminder for the notice date?"
      )
    ).toEqual({
      said: "It renews unless you give 60 days' notice.",
      offer: "Shall I set a reminder for the notice date?",
    });
    expect(offerAtEnd("到期自动续约。要我帮你起草邮件吗？")).toEqual({
      said: "到期自动续约。",
      offer: "要我帮你起草邮件吗？",
    });
  });

  it("leaves words alone that end on no question, ask only in the middle, or are only the question", () => {
    for (const words of [
      "Exit costs ₹54,000 in the first year.",
      "Does it renew? Yes, for 12 months, unless you give 60 days' notice.",
      "Want me to draft the email to Northwind?",
      "",
    ]) {
      expect(offerAtEnd(words)).toEqual({ said: words });
    }
  });
});
