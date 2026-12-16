import { describe, expect, it } from "vitest";
import { taskCopySchema } from "../../control-plane/types";
import { contactLine, dayOnTheirClock } from "../lines";
import { contactRowOf, mailRowOf } from "../normalize";
import { lastMailedTo } from "../roster";

const copy = taskCopySchema.parse({});
const day = (at: number) => dayOnTheirClock(at, "Asia/Kolkata", "in");
const own = "pat@ourco.example";

describe("every contact, joined to the mail they sent (OWN2, A04's shape)", () => {
  it("lists each contact and the last time they wrote to it, or how far back the read reached", () => {
    const contacts = [
      {
        name: "Ira Bose",
        emails: ["ira@meridian-bank.example"],
        organization: "Meridian Bank",
      },
      {
        name: "Raj Mehta",
        emails: ["RAJ@shield-insure.example", "raj.m@shield-insure.example"],
        organization: "Shield Insurance",
      },
      {
        name: "Uma Iyer",
        emails: ["uma@meridian-bank.example"],
        organization: "Meridian Bank",
      },
    ].map((contact, place) => contactRowOf(contact, place));
    const sent = [
      { at: Date.UTC(2026, 9, 2), to: "Ira Bose <ira@meridian-bank.example>" },
      { at: Date.UTC(2026, 6, 14), to: "raj.m@shield-insure.example" },
      { at: Date.UTC(2026, 1, 9), to: "raj@shield-insure.example" },
    ].flatMap(
      (message, place) =>
        mailRowOf(
          {
            id: `s${String(place)}`,
            threadId: `t${String(place)}`,
            from: own,
            to: message.to,
            subject: undefined,
            date: new Date(message.at).toUTCString(),
            messageId: undefined,
            snippet: "",
            labels: [],
          },
          "sent"
        ) ?? []
    );
    const last = lastMailedTo(contacts, sent);
    expect(last).toEqual([
      Date.UTC(2026, 9, 2),
      Date.UTC(2026, 6, 14),
      undefined,
    ]);
    const lines = contacts.map((contact, place) =>
      contactLine({
        contact,
        words: copy.recordsRow,
        name: contact.names[0],
        organization: contact.organization,
        lastSent: last[place],
        reachedBack: Date.UTC(2025, 10, 1),
        day,
      })
    );
    expect(lines).toEqual([
      "Ira Bose (Meridian Bank): your last mail to them is dated 2 October 2026.",
      "Raj Mehta (Shield Insurance): your last mail to them is dated 14 July 2026.",
      "Uma Iyer (Meridian Bank): not in the sent mail read, back to 1 November 2025.",
    ]);
  });
});
