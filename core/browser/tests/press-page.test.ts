/**
 * A bound press's page read by its lines (BA-LINES-FIELD, decisions BB1 and BB2): when its question
 * may be asked (`confirmationSkipOf`), how the press is judged over the whole window that question
 * reads (`pressPageOf`), and a page's own line standing alone in the page verdict.
 */
import { describe, expect, it } from "vitest";
import { pageVerdict } from "../stage";
import {
  addedText,
  confirmationReads,
  confirmationSkipOf,
  needsConfirmation,
  pressPageOf,
} from "../verify";

const menu = Array.from(
  { length: 400 },
  (_, index) => `Stays and deals ${String(index + 1)}`
).join("\n");
/** The flat text a reading keeps: every line break one space, cut at 6,000 characters. */
const flat = (lines: string) => lines.replaceAll("\n", " ").slice(0, 6000);

/** A bound press's two readings, as `browser_act` hands them to `needsConfirmation`. */
const facts = (
  one: ReturnType<typeof pressPageOf>,
  two: ReturnType<typeof pressPageOf>
) => ({
  before: one.state,
  after: two.state,
  beforeText: one.words,
  afterText: two.words,
  navigated: false,
  targetStillThere: false,
  commits: "Confirm and pay",
});

/** The same reading as the code before BA-LINES-FIELD read it: its flat text alone. */
const flatOnly = (reading: Parameters<typeof pressPageOf>[0]) =>
  pressPageOf({ ...reading, lines: undefined });

describe("when a bound press's page may be asked about", () => {
  it("only when both readings were whole, and the page and what it brought fit the question", () => {
    const { page, added } = confirmationReads;
    expect(
      confirmationSkipOf({
        page: "x".repeat(page),
        added: "y".repeat(added),
        whole: true,
      })
    ).toBeUndefined();
    expect(
      confirmationSkipOf({ page: "Booked.", added: "Booked.", whole: false })
    ).toBe("too_long");
    expect(
      confirmationSkipOf({
        page: "x".repeat(page + 1),
        added: "Booked.",
        whole: true,
      })
    ).toBe("too_long");
    expect(
      confirmationSkipOf({
        page: "Booked.",
        added: "y".repeat(added + 1),
        whole: true,
      })
    ).toBe("added_too_long");
  });
});

describe("a bound press judged over the window its question reads", () => {
  const before = {
    url: "http://book.example/review",
    fingerprint: "same",
    lines: `${menu}\nReview your stay\nTotal $312.00`,
  };
  const after = {
    url: "http://book.example/review",
    fingerprint: "same",
    lines: `${menu}\nBooking confirmed. Reference BK-5520.\nTotal $312.00`,
  };

  it("sees a change past the flat text's 6,000 characters, which the flat text never did", () => {
    const was = { ...before, text: flat(before.lines) };
    const is = { ...after, text: flat(after.lines) };
    // The flat text and its fingerprint cannot tell the two pages apart.
    expect(was.text).toBe(is.text);
    expect(needsConfirmation(facts(flatOnly(was), flatOnly(is)))).toBe(false);
    expect(needsConfirmation(facts(pressPageOf(was), pressPageOf(is)))).toBe(
      true
    );
    // What it brought, by lines, is the one new line.
    expect(addedText(before.lines, after.lines)).toBe(
      "Booking confirmed. Reference BK-5520."
    );
  });

  it("reads the words of a page run into one line, as the lists and an expectation read them", () => {
    expect(
      pressPageOf({
        url: "http://book.example/done",
        fingerprint: "f",
        text: "flat",
        lines: "Booking\nconfirmed",
      }).words
    ).toBe("Booking confirmed");
    expect(
      pressPageOf({
        url: "http://book.example/done",
        fingerprint: "f",
        text: "flat",
      })
    ).toEqual({
      state: { url: "http://book.example/done", fingerprint: "f" },
      words: "flat",
    });
  });
});

describe("the page verdict reads a page's own lines", () => {
  it("reads an error on a line of its own below a menu, which the flat text ran into one line", () => {
    const lines = `${menu}\nOops! Something went wrong.\nHelp centre`;
    const page = {
      url: "http://book.example/rooms",
      title: "Harbour Group Travel",
      text: flat(lines),
    };
    expect(pageVerdict(page).verdict).toBe("ok");
    expect(pageVerdict({ ...page, lines })).toEqual({
      verdict: "error",
      said: "Oops! Something went wrong.",
    });
  });

  it("never takes a sentence that only mentions an error for one", () => {
    const lines = `${menu}\nIf something went wrong with your stay, tell us within 30 days.`;
    expect(
      pageVerdict({
        url: "http://book.example/help",
        title: "Help",
        text: flat(lines),
        lines,
      }).verdict
    ).toBe("ok");
  });
});
