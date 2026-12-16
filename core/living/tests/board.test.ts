import { describe, expect, it } from "vitest";
import type { ErrandView } from "../../errands/model";
import { readErrandKey } from "../../errands/model";
import { buttonIsValid } from "../../ports/channel";
import {
  boardHideKey,
  boardItemsOf,
  boardMessage,
  boardWhen,
  boardWordsIn,
  firstLineChars,
  isBoardHideKey,
  localDay,
  localHour,
} from "../board";
import { boardCopySchema } from "../copy";

const copy = boardCopySchema.parse({});
/** Tue 10 Nov 2026, 10:00 in Sydney. */
const now = Date.parse("2026-11-09T23:00:00Z");
const sydney = "Australia/Sydney";

function errand(
  handle: number,
  fields: Partial<ErrandView> & Pick<ErrandView, "kind" | "state">
): ErrandView {
  return {
    id: `errand-${String(handle)}`,
    handle,
    label: `Thing ${String(handle)}`,
    createdAt: now - 60 * 60_000,
    sourceId: `source-${String(handle)}`,
    ...fields,
  };
}

const twoJobsAWatchAndAReminder: readonly ErrandView[] = [
  errand(1, {
    kind: "job",
    state: "running",
    label: "Sony headphones",
    progress: { stage: "running", since: now - 5 * 60_000, sourcesRead: 3 },
  }),
  errand(2, {
    kind: "job",
    state: "waiting",
    label: "Goa fares",
    question: "Which day works?",
  }),
  errand(3, {
    kind: "watch",
    state: "watching",
    label: "XM5 on Amazon",
    lastValue: "₹24,990",
  }),
  errand(4, {
    kind: "reminder",
    state: "scheduled",
    label: "Call Mum",
    nextAt: now + 9 * 60 * 60_000,
  }),
  errand(5, {
    kind: "job",
    state: "done",
    label: "LLC research",
    endedAt: now - 30 * 60_000,
  }),
];

describe("the board (BD1)", () => {
  it("lists every errand with its #n, what waits on them first, and says the most urgent thing in its first line", () => {
    const items = boardItemsOf(twoJobsAWatchAndAReminder, now, sydney);
    const board = boardMessage({ items, zone: sydney }, now, copy, {
      buttons: true,
    });
    expect(board.firstLine).toBe("Now: 1 waiting on you · 1 running");
    expect(board.firstLine.length).toBeLessThan(firstLineChars);
    const lines = board.text.split("\n");
    expect(lines[0]).toBe(board.firstLine);
    expect(board.text).toContain(
      "Waiting on you\n#2 Goa fares, asking you something"
    );
    expect(board.text).toContain("Running\n#1 Sony headphones, since 9:55 am");
    expect(board.text).toContain(
      "Watching\n#3 XM5 on Amazon, last seen ₹24,990"
    );
    expect(board.text).toContain("Coming up\n#4 Call Mum, 7 pm");
    expect(board.text).toContain("Done today\n#5 LLC research, done");
    expect(board.open).toBe(4);
    // The words a worker asked in never reach the board: code's own only.
    expect(board.text).not.toContain("Which day works?");
    expect(
      board.text.indexOf("Waiting on you") < board.text.indexOf("Running")
    ).toBe(true);
  });

  it("draws 7A's own errand keys under each open errand, then a way to take it down", () => {
    const items = boardItemsOf(twoJobsAWatchAndAReminder, now, sydney);
    const board = boardMessage({ items, zone: sydney }, now, copy, {
      buttons: true,
    });
    const rows = board.buttons ?? [];
    const taps = rows.flat();
    expect(taps.every(buttonIsValid)).toBe(true);
    expect(rows.at(-1)).toEqual([
      { kind: "callback", label: "Hide board", value: boardHideKey },
    ]);
    const read = taps
      .filter(({ value }) => value !== boardHideKey)
      .map(({ label, value }) => ({ label, key: readErrandKey(value) }));
    expect(read).toEqual([
      { label: "Pause #2", key: { handle: 2, action: "pause" } },
      { label: "Stop #2", key: { handle: 2, action: "cancel" } },
      { label: "Pause #1", key: { handle: 1, action: "pause" } },
      { label: "Stop #1", key: { handle: 1, action: "cancel" } },
      { label: "Pause #3", key: { handle: 3, action: "pause" } },
      { label: "Stop #3", key: { handle: 3, action: "cancel" } },
      // A reminder is stopped, never paused.
      { label: "Stop #4", key: { handle: 4, action: "cancel" } },
    ]);
    expect(isBoardHideKey(boardHideKey)).toBe(true);
    expect(isBoardHideKey("e:2:c")).toBe(false);
  });

  it("shows a paused watch as paused, with Resume in place of Pause", () => {
    const items = boardItemsOf(
      [errand(3, { kind: "watch", state: "paused", label: "XM5" })],
      now,
      sydney
    );
    const board = boardMessage({ items, zone: sydney }, now, copy, {
      buttons: true,
    });
    expect(board.text).toContain("#3 XM5, paused");
    expect(board.buttons?.[0]?.map(({ label }) => label)).toEqual([
      "Resume #3",
      "Stop #3",
    ]);
  });

  it("leaves out what ended before today where they are, and keeps what ended today", () => {
    const items = boardItemsOf(
      [
        errand(6, {
          kind: "job",
          state: "done",
          endedAt: now - 11 * 60 * 60_000,
        }),
        errand(7, { kind: "job", state: "failed", endedAt: now - 60_000 }),
        errand(8, { kind: "watch", state: "cancelled", endedAt: now - 60_000 }),
      ],
      now,
      sydney
    );
    expect(items.map(({ handle, ended }) => [handle, ended])).toEqual([
      [7, "failed"],
      [8, "stopped"],
    ]);
  });

  it("with nothing carried says so, in a first line that still fits", () => {
    const board = boardMessage({ items: [], zone: sydney }, now, copy, {
      buttons: false,
    });
    expect(board.firstLine).toBe("Now: nothing running");
    expect(board.text).toContain("Nothing running or watched right now.");
    // With no buttons, the words say how to take it down.
    expect(board.text).toContain('Say "hide the board" to unpin it.');
    expect(board.buttons).toBeUndefined();
  });

  it("keeps its first line under 40 characters however much is going on", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      errand(index + 1, {
        kind: index % 2 === 0 ? "job" : "watch",
        state:
          index % 3 === 0
            ? "waiting"
            : index % 2 === 0
              ? "running"
              : "watching",
      })
    );
    const board = boardMessage(
      { items: boardItemsOf(many, now, sydney), zone: sydney },
      now,
      copy,
      { buttons: true }
    );
    expect(board.firstLine.length).toBeLessThan(firstLineChars);
    expect(board.firstLine.startsWith("Now: 10 waiting on you")).toBe(true);
    // A section shows five, then how many more.
    expect(board.text).toContain("and 5 more");
    // Buttons for six errands at most, and the hide row.
    expect(board.buttons?.length).toBe(7);
  });

  it("adds today's calendar and yesterday's digest on the morning's board", () => {
    const board = boardMessage(
      {
        items: [],
        zone: sydney,
        today: [
          { at: now + 60 * 60_000, title: "Standup" },
          { at: now + 3 * 60 * 60_000, title: "Lunch with Priya" },
        ],
        digest: [{ label: "#3 XM5 on Amazon", line: "dropped to ₹23,990" }],
      },
      now,
      copy,
      { buttons: true, heading: "today" }
    );
    expect(board.firstLine).toBe("Today: nothing running");
    expect(board.text).toContain(
      "On your calendar today\n11 am Standup\n1 pm Lunch with Priya"
    );
    expect(board.text).toContain(
      "Since yesterday\n#3 XM5 on Amazon: dropped to ₹23,990"
    );
    expect(board.text).not.toContain("Nothing running or watched right now.");
  });

  it("counts only what changes as news, never a time that only moves", () => {
    const items = boardItemsOf(twoJobsAWatchAndAReminder, now, sydney);
    const earlier = boardMessage({ items, zone: sydney }, now, copy, {
      buttons: true,
    });
    const later = boardMessage({ items, zone: sydney }, now + 5000, copy, {
      buttons: true,
    });
    expect(later.content).toBe(earlier.content);
  });
});

describe("a loose end on the board (OA-3, ruling E14)", () => {
  /** Nothing runs for a loose end: a drafted follow-up waits on them to send it, whoever owes it. */
  const looseEnds: readonly ErrandView[] = [
    errand(7, {
      kind: "loop",
      state: "running",
      label: "Reply to Kestrel Labs about the pilot",
      owedTo: "Ines",
    }),
    errand(8, {
      kind: "loop",
      state: "waiting",
      label: "किराए का अनुबंध वापस भेजना",
      dueSaid: "शुक्रवार तक",
    }),
    errand(9, {
      kind: "loop",
      state: "paused",
      label: "Quote for the Harlow Street fit-out",
    }),
  ];

  it("never sits under Running, and shows under Waiting on you with no Stop (was not)", () => {
    const items = boardItemsOf(
      [...twoJobsAWatchAndAReminder, ...looseEnds],
      now,
      sydney
    );
    const loops = items.filter((item) => item.handle >= 7);
    expect(loops.map(({ section }) => section)).toEqual([
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(loops.every(({ actions }) => actions.length === 0)).toBe(true);
    const board = boardMessage({ items, zone: sydney }, now, copy, {
      buttons: true,
    });
    expect(board.firstLine).toBe("Now: 4 waiting on you · 1 running");
    const running = board.text.split(copy.sectionRunning)[1] ?? "";
    expect(running).not.toContain("Kestrel");
    expect(board.text).toContain("#7 Reply to Kestrel Labs about the pilot");
    // A loose end is not a question to them: no "asking you something" on its line.
    expect(board.text).not.toContain(
      `#7 Reply to Kestrel Labs about the pilot, ${copy.asking}`
    );
    expect(board.text).not.toContain(`किराए का अनुबंध वापस भेजना, ${copy.asking}`);
    const keys = (board.buttons ?? []).flat().map(({ value }) => value);
    expect(keys.some((key) => /^e:[789]:/u.test(key))).toBe(false);
    // A job that asks them something still says so, and keeps its Stop.
    expect(board.text).toContain(`#2 Goa fares, ${copy.asking}`);
  });
});

describe("times on the board, in their own zone", () => {
  it("says a time as short as it can be and still be right", () => {
    expect(boardWhen(now + 2.5 * 60 * 60_000, now, sydney)).toBe("12:30 pm");
    expect(boardWhen(now + 23 * 60 * 60_000, now, sydney)).toBe(
      "tomorrow 9 am"
    );
    expect(boardWhen(now - 20 * 60 * 60_000, now, sydney)).toBe(
      "yesterday 2 pm"
    );
    expect(boardWhen(now + 3 * 24 * 60 * 60_000, now, sydney)).toBe(
      "Fri 10 am"
    );
    expect(boardWhen(now + 30 * 24 * 60 * 60_000, now, sydney)).toBe("10 Dec");
    expect(localDay(now, sydney)).toBe("2026-11-10");
    expect(localHour(now, sydney)).toBe(10);
    // Somewhere else it is still yesterday.
    expect(localDay(now, "America/Los_Angeles")).toBe("2026-11-09");
    // A zone nobody can read is UTC, never theirs by accident.
    expect(localHour(now, "Not/AZone")).toBe(23);
  });

  it("with no zone of theirs gives no clock at all, only how far off", () => {
    expect(boardWhen(now + 3 * 60 * 60_000, now, undefined)).toBe("in 3 h");
    expect(boardWhen(now - 5 * 60_000, now, undefined)).toBe("5 min ago");
    expect(boardWhen(now + 3 * 24 * 60 * 60_000, now, undefined)).toBe(
      "in 3 days"
    );
    const items = boardItemsOf(twoJobsAWatchAndAReminder, now, undefined);
    const board = boardMessage({ items, zone: undefined }, now, copy, {
      buttons: true,
    });
    expect(board.text).toContain("Running\n#1 Sony headphones\n");
    expect(board.text).toContain("#4 Call Mum, in 9 h");
    expect(board.content).toContain("#4 Call Mum\n");
  });
});

describe("words for the board", () => {
  it("reads asking for it and asking it gone, and nothing more", () => {
    expect(boardWordsIn("hide the board")).toBe("hide");
    expect(boardWordsIn("Hide the board please")).toBe("hide");
    expect(boardWordsIn("unpin the board!")).toBe("hide");
    expect(boardWordsIn("show the board")).toBe("show");
    expect(boardWordsIn("Board")).toBe("show");
    expect(boardWordsIn("can you show me the board")).toBe("show");
    expect(
      boardWordsIn("what's on the board at work tomorrow")
    ).toBeUndefined();
    expect(boardWordsIn("hide the board game from the kids")).toBeUndefined();
  });
});
