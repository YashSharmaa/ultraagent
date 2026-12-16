/**
 * The work desk's mailbox reads (wave 9, 9E, WA13): Outlook takes no date in its search, so the
 * window is held in code on what each message says it was, and a message that cannot say is left
 * out rather than guessed into it.
 */
import { describe, expect, it } from "vitest";
import type { MailMessageSummary } from "@core/ports/mail";
import { searchTerm, within } from "@agent/lib/work/mailbox";

const message = (id: string, date: string | undefined): MailMessageSummary => ({
  id,
  threadId: `t-${id}`,
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Hi",
  date,
  messageId: undefined,
  snippet: "",
  labels: [],
});

describe("the work desk's mailbox reads", () => {
  it("keeps only mail inside the window, and none that cannot say when it was", () => {
    const kept = within(
      [
        message("old", "2026-11-01T09:00:00Z"),
        message("in", "2026-11-09T09:00:00Z"),
        message("new", "2026-11-11T09:00:00Z"),
        message("none", undefined),
        message("garbled", "yesterday"),
      ],
      {
        from: Date.parse("2026-11-04T00:00:00Z"),
        until: Date.parse("2026-11-10T00:00:00Z"),
      }
    );
    expect(kept.map(({ id }) => id)).toEqual(["in"]);
  });

  it("says a name or an address as one search term, and nothing that could end it", () => {
    expect(searchTerm("ana@example.com")).toBe("ana@example.com");
    expect(searchTerm('Ana "Gomez" (CFO)')).toBe('"Ana Gomez CFO"');
  });
});
