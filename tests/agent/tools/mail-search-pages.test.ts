/**
 * A mail search reads on, page after page (decision SXS3-12; the acceptance run of 2026-11-26,
 * scenario 16). A search handed over 10 by default and 25 at most, and where the mailbox said more
 * matched, nothing told the model so or how to read the rest: the inbox job read one page of three
 * days' unread mail and answered from it. Now the line beside the read says more matched, and for
 * Gmail the exact query that reads the next ones, its own `before:` at the oldest mail handed over,
 * so no tool takes a new word and every turn's room stays as it was. Made-up mail.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  nextPageQuery,
  withMoreMatched,
} from "@agent/lib/google-workspace/gmail";

/** A read as the search tools hand it back, past the screen. */
const read = { messages: [] };

const at = (iso: string) => Date.parse(iso);

const page = [
  {
    date: "Wed, 26 Nov 2026 08:10:00 +0000",
    receivedAt: at("2026-11-26T08:10:02Z"),
  },
  {
    date: "Tue, 25 Nov 2026 22:00:00 +0000",
    receivedAt: at("2026-11-25T22:00:05Z"),
  },
  { date: "Tue, 25 Nov 2026 19:30:00 +0000", receivedAt: undefined },
];

describe("a mail search reads on (SXS3-12)", () => {
  it("gives Gmail's next page as the same search before the oldest mail it handed over", () => {
    expect(nextPageQuery("is:unread newer_than:3d", page)).toBe(
      `is:unread newer_than:3d before:${String(Math.floor(at("2026-11-25T19:30:00Z") / 1000))}`
    );
    // Its own `before:` is moved on, never doubled.
    expect(nextPageQuery("from:bank before:2026/11/27 is:unread", page)).toBe(
      `from:bank is:unread before:${String(Math.floor(at("2026-11-25T19:30:00Z") / 1000))}`
    );
    // Nothing with a date read: no next page to name.
    expect(
      nextPageQuery("is:unread", [{ date: "soon", receivedAt: undefined }])
    ).toBeUndefined();
  });

  it("says more matched, with the next query, where Gmail said so", () => {
    const shown = withMoreMatched(
      read,
      Object.assign([...page], { whole: false, more: true }),
      "is:unread newer_than:3d",
      "google"
    );
    const { more_matched: said } = z
      .object({ more_matched: z.string() })
      .parse(shown);
    expect(said).toBe(
      `More matched than these 3. For the next ones, search again with this query: "is:unread newer_than:3d before:${String(Math.floor(at("2026-11-25T19:30:00Z") / 1000))}"`
    );
  });

  it("says more matched for Outlook, whose search takes no next page here, and how to see more", () => {
    const shown = withMoreMatched(
      read,
      Object.assign([...page], { whole: false, more: true }),
      "invoice",
      "microsoft"
    );
    expect(shown).toEqual({
      messages: [],
      more_matched:
        "More matched than these 3: ask for up to 25 at once, or narrow the words for the rest.",
    });
  });

  it("adds nothing where the mailbox handed over all that matched, or did not say", () => {
    expect(
      withMoreMatched(
        read,
        Object.assign([...page], { whole: true, more: false }),
        "is:unread",
        "google"
      )
    ).toEqual(read);
    expect(
      withMoreMatched(
        read,
        Object.assign([...page], { whole: false, more: false }),
        "is:unread",
        "google"
      )
    ).toEqual(read);
  });
});
