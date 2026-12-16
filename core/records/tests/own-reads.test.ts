import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import type { JsonObject } from "../../control-plane/types";
import type { EvidenceItem } from "../../orchestration/report";
import { ownReadLines, ownReadsIn } from "../own-reads";

const kept = (id: string, read: JsonObject): EvidenceItem => ({
  id,
  kind: "connector",
  source: "connector_read",
  text: JSON.stringify(read),
});

const event = (at: number, title: string) => ({
  id: `e${String(at)}`,
  summary: title,
  start: `2026-12-09T${String(8 + at).padStart(2, "0")}:00:00+05:30`,
  end: `2026-12-09T${String(8 + at).padStart(2, "0")}:30:00+05:30`,
});

const lines = (reads: ReturnType<typeof ownReadsIn>, request = "my day?") =>
  ownReadLines({
    prompts: seedPrompts,
    request,
    reads,
    zone: "Asia/Kolkata",
    most: 8,
  });

describe("what their own reads say, from our code alone (ORL1)", () => {
  it("says the first few, in time order, and how many more", () => {
    const events = Array.from({ length: 11 }, (_, at) =>
      event(10 - at, `Meeting ${String(10 - at)}`)
    );
    const said = lines(ownReadsIn([kept("day", { events })])) ?? "";
    expect(said.split("\n")).toEqual([
      "Here's what I read on your calendar (11):",
      "• Meeting 0, Wed 9 Dec, 8:00-8:30 am IST",
      "• Meeting 1, Wed 9 Dec, 9:00-9:30 am IST",
      "• Meeting 2, Wed 9 Dec, 10:00-10:30 am IST",
      "• Meeting 3, Wed 9 Dec, 11:00-11:30 am IST",
      "• Meeting 4, Wed 9 Dec, 12:00-12:30 pm IST",
      "• Meeting 5, Wed 9 Dec, 1:00-1:30 pm IST",
      "• Meeting 6, Wed 9 Dec, 2:00-2:30 pm IST",
      "• Meeting 7, Wed 9 Dec, 3:00-3:30 pm IST",
      "And 3 more.",
    ]);
  });

  it("counts an event the screen held back, and lists none of its words", () => {
    const said =
      lines(
        ownReadsIn([
          kept("day", {
            events: [event(1, "Standup"), { id: "held", date: "2026-12-09" }],
          }),
        ])
      ) ?? "";
    expect(said).toContain("Here's what I read on your calendar (2):");
    expect(said).toContain("And 1 more.");
  });

  it("never lists a title that carries a link, and counts it", () => {
    const said =
      lines(
        ownReadsIn([
          kept("day", {
            events: [event(1, "Join at https://evil.example/now")],
            listed_whole: ["events"],
          }),
        ])
      ) ?? "";
    expect(said).not.toContain("evil.example");
    expect(said).toContain("And 1 more.");
  });

  it("an all-day event is its own day, on no clock", () => {
    const said =
      lines(
        ownReadsIn([
          kept("day", {
            events: [
              {
                id: "h",
                summary: "Holiday",
                start: "2026-12-09",
                end: "2026-12-10",
              },
            ],
          }),
        ])
      ) ?? "";
    expect(said).toContain("• Holiday, Wed 9 Dec");
  });

  it("says a read held nothing only where its list was proved whole", () => {
    expect(
      lines(ownReadsIn([kept("day", { events: [], listed_whole: ["events"] })]))
    ).toBe(
      "I read your calendar, and nothing came up in the time I looked at."
    );
    expect(lines(ownReadsIn([kept("day", { events: [] })]))).toBeUndefined();
    expect(
      lines(
        ownReadsIn([
          kept("mail", { messages: [], listed_whole: ["messages"] }),
        ]),
        "koi mail aaya kya mere liye?"
      )
    ).toBe("Maine aapka mail search kiya, koi email nahi mila.");
  });

  it("our finder's empty search is said as found none", () => {
    expect(
      lines(
        ownReadsIn([
          kept("free", {
            found: false,
            slots: [],
            insideEveryonesHours: true,
            unseenCalendars: [],
          }),
        ])
      )
    ).toBe(
      "I looked for free times on your calendar and didn't find one that fit."
    );
  });

  it("reads no chat, no site's slots and no thread as their calendar or mail", () => {
    expect(
      ownReadsIn([
        kept("slack", {
          conversation: { id: "C1", name: "general" },
          messages: [{ id: "1", text: "hi" }],
        }),
        kept("site", { found: true, slots: [{ start: "x", end: "y" }] }),
        kept("thread", { thread: { messages: [{ id: "m", threadId: "t" }] } }),
        { id: "page", kind: "page", source: "web_fetch", text: "{}" },
      ])
    ).toEqual([]);
  });

  it("each mail once, by its sender's name or else address, subject and day", () => {
    const message = {
      id: "m1",
      threadId: "t1",
      from: '"Priya Shah" <priya@acme.example>',
      subject: "Invoice for November",
      date: "Mon, 7 Dec 2026 10:15:00 +0530",
    };
    const said =
      lines(
        ownReadsIn([
          kept("a", { messages: [message] }),
          kept("b", {
            messages: [
              message,
              {
                id: "m2",
                threadId: "t2",
                from: "ops@x.example",
                subject: "",
                receivedAt: Date.parse("2026-12-08T03:00:00Z"),
              },
            ],
          }),
        ])
      ) ?? "";
    expect(said.split("\n")).toEqual([
      "Here's what I read in your mail (2):",
      '• Priya Shah, "Invoice for November", Mon 7 Dec',
      "• ops@x.example, Tue 8 Dec",
    ]);
  });
});
