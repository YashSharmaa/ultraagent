/**
 * The draft's first check, on drafts a person's complaint really produces (FBK4): every detail that
 * points at someone is put back as its kind, what describes the product stays word for word, and a
 * scrubbed draft scrubs to itself, so what is shown is what is stored.
 */
import { describe, expect, it } from "vitest";
import {
  feedbackHoldsDetail,
  feedbackWordsSchema,
  scrubFeedback,
} from "../scrub";

const samples: readonly (readonly [string, string, string])[] = [
  [
    "a meeting named after who it was with",
    "The calendar never shows my meetings, like the one with my boss Tom Reilly on 12/03/2026.",
    "The calendar never shows my meetings, like the one with my boss [a name] on [a date].",
  ],
  [
    "an email address",
    "It sent the reminder to sarah.k@gmail.com instead of me.",
    "It sent the reminder to [an email] instead of me.",
  ],
  [
    "a link with an id in it",
    "Booking failed at https://www.airbnb.com/rooms/1234567 twice.",
    "Booking failed at [a link] twice.",
  ],
  [
    "a bare host and path",
    "It opened booking.com/hotel/au/the-langham instead of the hotel page.",
    "It opened [a link] instead of the hotel page.",
  ],
  [
    "a phone number",
    "Calling +61 412 345 678 from the chat did nothing.",
    "Calling [a phone number] from the chat did nothing.",
  ],
  [
    "a card number",
    "It repeated my card 4111 1111 1111 1111 back in the reply.",
    "It repeated my card [a card number] back in the reply.",
  ],
  [
    "a street address",
    "It got my address wrong: 42 Wallaby Way, Sydney.",
    "It got my address wrong: [an address], Sydney.",
  ],
  [
    "a date of birth in words",
    "My date of birth, 14 March 1988, was saved wrong.",
    "My date of birth, [a date], was saved wrong.",
  ],
  [
    "a date of birth, month first",
    "It thinks I was born on March 14, 1988 and won't change it.",
    "It thinks I was born on [a date] and won't change it.",
  ],
  [
    "their own email, quoted",
    'It read my email out: "Hi Priya, the invoice for the Kumar project is attached" and then stopped.',
    "It read my email out: [their words] and then stopped.",
  ],
  [
    "an order number",
    "Order 4829137 never showed up in the order list.",
    "Order [a number] never showed up in the order list.",
  ],
  [
    "a name after a title",
    "Dr. Mehta's appointment vanished from my calendar.",
    "[a name]'s appointment vanished from my calendar.",
  ],
  [
    "a handle",
    "It tagged @rahul_dev in the wrong group.",
    "It tagged [a handle] in the wrong group.",
  ],
  [
    "an IBAN",
    "It said GB82 WEST 1234 5698 7654 32 was not a valid account.",
    "It said [an account number] was not a valid account.",
  ],
  [
    "a relation and a name",
    "I asked it to remind me to call my mum Anita and it never did.",
    "I asked it to remind me to call my mum [a name] and it never did.",
  ],
  [
    "named someone",
    "It mixed up a friend named Jo Bloggs with me.",
    "It mixed up a friend named [a name] with me.",
  ],
];

const clean: readonly string[] = [
  "The calendar never shows my meetings when I ask what's on today.",
  "It took 3 tries and 20 seconds to answer at 9:30.",
  "Email search said nothing matched, but the email is in my inbox.",
  "The booking stopped at the payment page and said it couldn't go on.",
  "It forgot that I'd asked for replies in Hindi.",
  "It said it saved the reminder for Tuesday at 10.30, then nothing came.",
  "The assistant keeps saying [a name] wasn't found in my contacts.",
];

describe("scrubbing a feedback draft (FBK4)", () => {
  it.each(samples)("puts back %s as its kind", (_label, draft, scrubbed) => {
    const scrub = scrubFeedback(draft);
    expect(scrub.text).toBe(scrubbed);
    expect(scrub.found.length).toBeGreaterThan(0);
    expect(feedbackHoldsDetail(draft)).toBe(true);
  });

  it.each(samples)("scrubs %s to itself once scrubbed", (_label, draft) => {
    const once = scrubFeedback(draft).text;
    expect(scrubFeedback(once)).toEqual({ text: once, found: [] });
    expect(feedbackHoldsDetail(once)).toBe(false);
  });

  it.each(clean)("leaves a draft about the product alone: %s", (draft) => {
    expect(scrubFeedback(draft)).toEqual({ text: draft, found: [] });
  });

  it("says what kinds it found, never the details", () => {
    const scrub = scrubFeedback(
      "It emailed sarah.k@gmail.com and called +61 412 345 678."
    );
    expect(scrub.found).toEqual(["email", "phone"]);
    expect(JSON.stringify(scrub.found)).not.toContain("sarah");
  });

  it("holds a note to one to three short sentences of plain words", () => {
    expect(feedbackWordsSchema.safeParse(clean[0]).success).toBe(true);
    expect(feedbackWordsSchema.safeParse("Broken.").success).toBe(false);
    expect(
      feedbackWordsSchema.safeParse("One. Two is here. Three is here. Four.")
        .success
    ).toBe(false);
    expect(feedbackWordsSchema.safeParse(` ${String(clean[0])}`).success).toBe(
      false
    );
    expect(
      feedbackWordsSchema.safeParse(`${"word ".repeat(100)}end.`).success
    ).toBe(false);
  });
});
