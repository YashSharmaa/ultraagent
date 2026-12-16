/**
 * fd-fix, OWN195: the two closed operations over something other than figures. A count of the
 * records a structured read lists, by our code from the read's own list, never a tally the worker
 * typed; and the days between two whole dates our reader reads. Made-up records.
 */
import { describe, expect, it } from "vitest";
import { fraction, tokensOf } from "../amounts";
import {
  countListed,
  countWaysIn,
  countWorked,
  daysBetween,
  listPassageOf,
  rederiveCount,
  wholeDateOf,
  withListedWhole,
  workOut,
} from "../work-out";

const event = JSON.stringify({
  // Our own word, beside the read, that its lists are whole (fd-close, OWN196).
  listed_whole: ["events", "events.*.attendees"],
  events: [
    {
      title: "Friday offsite",
      attendees: [
        { email: "ana@northwind.example", responseStatus: "accepted" },
        { email: "ben@northwind.example", responseStatus: "accepted" },
        { email: "cy@northwind.example", responseStatus: "declined" },
        { email: "di@northwind.example", responseStatus: "ACCEPTED" },
        { email: "ed@northwind.example", responseStatus: "needsAction" },
      ],
    },
  ],
});

const mails = JSON.stringify({
  messages: [
    { from: "Tom <tom@acme.example>", subject: "Invoice INV-101" },
    { from: "Tom <tom@acme.example>", subject: "Invoice INV-102" },
    { from: "Tom <tom@acme.example>", subject: "Invoice INV-103" },
  ],
  more: false,
  listed_whole: ["messages"],
});

const date = (written: string) => {
  const [token] = tokensOf(written);
  return token?.class === "not_figure" ? wholeDateOf(token.date) : undefined;
};

describe("count: the records a read lists, counted by our code (OWN195)", () => {
  it("counts a list whole, and its records by a field's value without regard to case", () => {
    expect(countListed(mails, { path: ["messages"] })).toMatchObject({
      worked: true,
      records: 3,
      counted: 3,
    });
    expect(
      countListed(event, {
        path: ["events", "0", "attendees"],
        where: { field: ["responseStatus"], is: "accepted" },
      })
    ).toMatchObject({
      worked: true,
      records: 5,
      counted: 3,
      values: [
        ["accepted", 3],
        ["declined", 1],
        ["needsaction", 1],
      ],
    });
  });

  it("refuses a read that is no list there, one cut short, and one that says more follows", () => {
    expect(countListed(mails, { path: ["subject"] })).toEqual({
      worked: false,
      why: "not_a_list",
    });
    expect(countListed(mails.slice(0, 80), { path: ["messages"] })).toEqual({
      worked: false,
      why: "not_a_list",
    });
    const page = JSON.stringify({
      messages: [{ id: "m1" }, { id: "m2" }],
      nextPageToken: "abc",
    });
    expect(countListed(page, { path: ["messages"] })).toEqual({
      worked: false,
      why: "list_cut",
    });
    expect(
      countListed(JSON.stringify({ items: [{ id: 1 }], has_more: true }), {
        path: ["items"],
      })
    ).toEqual({ worked: false, why: "list_cut" });
  });

  it("counts only a list our own code names whole beside the read, never one it does not (OWN196)", () => {
    // The verifier's shapes: a vendor's paging our list of keys does not know, a total beside a
    // page, or no word at all. Without our own word, each is a page, never all of it.
    for (const [path, read] of [
      ["results", { results: [{ id: 1 }], paging: { next: { after: "10" } } }],
      ["issues", { issues: [{ id: 1 }], pageInfo: { hasNextPage: true } }],
      [
        "items",
        { items: [{ id: 1 }], links: { next: "https://api.example/2" } },
      ],
      ["items", { items: [{ id: 1 }, { id: 2 }], total: 57 }],
      ["items", { meta: { nextPageToken: "x" }, items: [{ id: 1 }] }],
      ["items", { items: [{ id: 1 }] }],
    ] as const) {
      expect(countListed(JSON.stringify(read), { path: [path] })).toEqual({
        worked: false,
        why: "list_cut",
      });
      expect(countWaysIn(JSON.stringify(read))).toEqual([]);
    }
    // Named whole by our code, it is counted; another list of the same read is not.
    const named = JSON.stringify({
      items: [{ id: 1 }, { id: 2 }],
      others: [{ id: 3 }],
      listed_whole: ["items"],
    });
    expect(countListed(named, { path: ["items"] })).toMatchObject({
      worked: true,
      counted: 2,
    });
    expect(countListed(named, { path: ["others"] })).toEqual({
      worked: false,
      why: "list_cut",
    });
    // Our word, beside a vendor's own paging, is refused all the same.
    expect(
      countListed(
        JSON.stringify({
          items: [{ id: 1 }],
          nextPageToken: "x",
          listed_whole: ["items"],
        }),
        { path: ["items"] }
      )
    ).toEqual({ worked: false, why: "list_cut" });
  });

  it("writes our own word beside a read only where our code gives it, taking out any a vendor wrote (OWN196)", () => {
    expect(withListedWhole({ items: [], listed_whole: ["items"] }, [])).toEqual(
      { items: [] }
    );
    expect(withListedWhole({ items: [] }, ["items"])).toEqual({
      items: [],
      listed_whole: ["items"],
    });
    expect(withListedWhole(["a"], ["items"])).toEqual(["a"]);
  });

  it("writes the count plainly with its working, and hands the decision layer every record, marked counted or not (OWN196)", () => {
    const listed = countListed(event, {
      path: ["events", "0", "attendees"],
      where: { field: ["responseStatus"], is: "accepted" },
    });
    if (!listed.worked) throw new Error("Not counted.");
    const worked = countWorked(listed, {
      path: "events.0.attendees",
      where: { field: "responseStatus", is: "accepted" },
    });
    expect(worked.written).toBe("3");
    expect(worked.shown).toBe(
      'the records listed under events.0.attendees whose responseStatus is "accepted", counted'
    );
    const digest = listPassageOf(
      {
        path: "events.0.attendees",
        where: { field: "responseStatus", is: "accepted" },
        listed,
      },
      event,
      { screenChars: 1000 }
    );
    if (digest === undefined) throw new Error("No digest.");
    expect(digest.records).toBe("5 records");
    expect(digest.passage).toMatch(
      /^Listed under events\.0\.attendees, whole by our own code: 5 records, each below; counted: each whose responseStatus is "accepted", 3 of them\./u
    );
    // Every record, with the field counted by first, so the yes is given on what was counted.
    for (const [at, mark, email] of [
      [1, "counted", "ana"],
      [2, "counted", "ben"],
      [3, "not counted", "cy"],
      [4, "counted", "di"],
      [5, "not counted", "ed"],
    ] as const) {
      expect(digest.passage).toContain(
        ` ${String(at)}. ${mark}: responseStatus: `
      );
      expect(digest.passage).toContain(`email: ${email}@northwind.example`);
    }
    expect(digest.passage.length).toBeLessThanOrEqual(1000);
  });

  it("refuses to hand on a list too long to show every record of, or one whose counted records repeat (OWN196)", () => {
    const many = JSON.stringify({
      messages: Array.from({ length: 30 }, (_, at) => ({
        from: "Tom <tom@acme.example>",
        subject: `Invoice INV-${String(100 + at)} for the month of work`,
      })),
      listed_whole: ["messages"],
    });
    const listed = countListed(many, { path: ["messages"] });
    if (!listed.worked) throw new Error("Not counted.");
    expect(
      listPassageOf({ path: "messages", listed }, many, { screenChars: 1000 })
    ).toBeUndefined();
    const twice = JSON.stringify({
      attendees: [
        { email: "a@x.example", responseStatus: "accepted" },
        { email: "a@x.example", responseStatus: "accepted" },
        { email: "b@x.example", responseStatus: "declined" },
      ],
      listed_whole: ["attendees"],
    });
    const doubled = countListed(twice, {
      path: ["attendees"],
      where: { field: ["responseStatus"], is: "accepted" },
    });
    if (!doubled.worked) throw new Error("Not counted.");
    expect(
      listPassageOf(
        {
          path: "attendees",
          where: { field: "responseStatus", is: "accepted" },
          listed: doubled,
        },
        twice,
        { screenChars: 1000 }
      )
    ).toBeUndefined();
  });

  it("is never worked over figures, and no figure operation takes it", () => {
    expect(workOut({ operation: "count", operands: [] })).toMatchObject({
      worked: false,
      why: "operands",
    });
    expect(workOut({ operation: "days_between", operands: [] })).toMatchObject({
      worked: false,
      why: "operands",
    });
  });
});

const count = (value: bigint) => ({
  kind: "count" as const,
  value: fraction(value),
});

describe("a count the worker stated itself is re-derived from the one list that holds it (OWN195)", () => {
  it("finds the one way three accepted come out of the event, and the three invoices of the mail", () => {
    expect(
      rederiveCount({ target: count(3n), reads: [{ id: "e1", text: event }] })
    ).toEqual([
      expect.objectContaining({
        from: "e1",
        path: "events.0.attendees",
        where: { field: "responseStatus", is: "accepted" },
      }),
    ]);
    expect(
      rederiveCount({ target: count(3n), reads: [{ id: "m1", text: mails }] })
    ).toEqual([expect.objectContaining({ from: "m1", path: "messages" })]);
  });

  it("finds none for a count no list holds, one more than one way holds, or a page of more", () => {
    expect(
      rederiveCount({ target: count(4n), reads: [{ id: "e1", text: event }] })
    ).toEqual([]);
    // One declined and one awaiting: two ways to one, so nothing says which.
    expect(
      rederiveCount({ target: count(1n), reads: [{ id: "e1", text: event }] })
    ).toEqual([]);
    const page = JSON.stringify({
      messages: [{ id: "a" }, { id: "b" }],
      more: true,
      listed_whole: ["messages"],
    });
    // And a list our own code does not name whole gives none (OWN196).
    const unnamed = JSON.stringify({ messages: [{ id: "a" }, { id: "b" }] });
    expect(countWaysIn(unnamed)).toEqual([]);
    expect(
      rederiveCount({ target: count(2n), reads: [{ id: "u", text: unnamed }] })
    ).toEqual([]);
    expect(countWaysIn(page)).toEqual([]);
    expect(
      rederiveCount({ target: count(2n), reads: [{ id: "p", text: page }] })
    ).toEqual([]);
  });
});

describe("days_between: the days from one whole date to another, by the calendar (OWN195)", () => {
  it("counts the nights of a stay and the days to a due date, across a month and a leap day", () => {
    const from = date("3 Dec 2026");
    const to = date("2026-12-07");
    if (from === undefined || to === undefined) throw new Error("No date.");
    expect(
      daysBetween(from, to, { from: "3 Dec 2026", to: "2026-12-07" })
    ).toMatchObject({
      written: "4 days",
      // The working says the first day is not counted (OWN213).
      shown:
        "from 3 Dec 2026 to 2026-12-07, the first day not counted, as nights are: each day after 3 Dec 2026 up to and including 2026-12-07",
      figure: { kind: "count", value: fraction(4n) },
    });
    const feb = date("28 February 2028");
    const mar = date("1 March 2028");
    if (feb === undefined || mar === undefined) throw new Error("No date.");
    expect(daysBetween(feb, mar, { from: "a", to: "b" }).written).toBe(
      "2 days"
    );
    expect(daysBetween(mar, feb, { from: "b", to: "a" }).written).toBe(
      "-2 days"
    );
    expect(daysBetween(feb, feb, { from: "a", to: "a" }).written).toBe(
      "0 days"
    );
  });

  it("takes no date without its year, nor one written either way round", () => {
    expect(date("3 Dec")).toBeUndefined();
    expect(date("12/11/2026")).toBeUndefined();
    expect(wholeDateOf({ year: 2026, month: 2, day: 30 })).toBeUndefined();
  });
});
