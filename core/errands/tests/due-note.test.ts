/**
 * The errands note ordered by urgency (ON-DUE-OWED, the ontology review's I6, step 3): what is
 * overdue or due within two days, on their clock, comes first, so it is never one of the "more
 * open" past the first ten, and each says when it is due beside their own words for it.
 */
import { describe, expect, it } from "vitest";
import type { ErrandView } from "../model";
import { errandsNote } from "@tests/helpers/turn-notes";

/** 21:00 on Wednesday 18 November in Kolkata. */
const now = Date.UTC(2026, 10, 18, 15, 30);
const zone = "Asia/Kolkata";

function loop(handle: number, extra: Partial<ErrandView> = {}): ErrandView {
  return {
    id: `errand-${String(handle)}`,
    handle,
    kind: handle <= 4 ? "watch" : "loop",
    label: `Thing number ${String(handle)}`,
    state: handle <= 4 ? "watching" : "waiting",
    createdAt: now - (20 - handle) * 86_400_000,
    sourceId: `source-${String(handle)}`,
    ...extra,
  };
}

const openLines = (note: string | undefined) =>
  (note ?? "").split("\n").filter((line) => /^#\d+ /u.test(line));

describe("the errands note, ordered by urgency", () => {
  it("shows #13 and #14, due soon, first, where by #n alone they were past the first ten", () => {
    const errands = [
      ...Array.from({ length: 12 }, (_, index) => loop(index + 1)),
      loop(13, { dueOn: "2026-11-19", dueSaid: "kal" }),
      loop(14, { dueOn: "2026-11-17", dueSaid: "Tuesday", owedTo: "Raj" }),
    ];
    const note = errandsNote({ errands, now, zone });
    const lines = openLines(note);
    expect(lines).toHaveLength(10);
    // The overdue one first, then the one due tomorrow, then the rest by #n.
    expect(lines[0]).toMatch(
      /^#14 Thing number 14: loose end, waiting on them, owed to Raj, overdue by 1 day \("Tuesday"\)\.$/u
    );
    expect(lines[1]).toMatch(
      /^#13 Thing number 13: loose end, waiting on them, due tomorrow \("kal"\)\.$/u
    );
    expect(lines.slice(2).map((line) => line.split(" ")[0])).toEqual([
      "#1",
      "#2",
      "#3",
      "#4",
      "#5",
      "#6",
      "#7",
      "#8",
    ]);
    expect(note).toContain("And 4 more open.");
  });

  it("keeps the order by #n when nothing is due soon, and says a later day by its date", () => {
    const errands = [
      loop(5, { dueOn: "2026-11-27", dueSaid: "Friday 27th" }),
      loop(6),
      loop(7, { dueOn: "2026-11-21", dueSaid: "shanivar tak" }),
    ];
    const lines = openLines(errandsNote({ errands, now, zone }));
    expect(lines.map((line) => line.split(" ")[0])).toEqual(["#5", "#6", "#7"]);
    expect(lines[0]).toContain('due Fri 27 Nov ("Friday 27th")');
    expect(lines[2]).toContain('due Sat 21 Nov ("shanivar tak")');
  });

  it("reads due on their own day, not the server's", () => {
    // 23:30 on the 18th in Kolkata is already the 19th there at 00:30, an hour later.
    const late = Date.UTC(2026, 10, 18, 18, 0);
    const errands = [loop(5, { dueOn: "2026-11-19", dueSaid: "kal" })];
    expect(openLines(errandsNote({ errands, now: late, zone }))[0]).toContain(
      'due tomorrow ("kal")'
    );
    expect(
      openLines(errandsNote({ errands, now: late + 60 * 60_000, zone }))[0]
    ).toContain('due today ("kal")');
  });
});
