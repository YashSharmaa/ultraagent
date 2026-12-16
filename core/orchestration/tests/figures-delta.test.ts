/**
 * fd-fix: the figures verifier's mediums on 48de6080, each by its class, each with the true answer
 * kept and the wrong one held (OWN191 to OWN193). Made-up plans, references and openers.
 */
import { describe, expect, it } from "vitest";
import { tokensOf, unitsBeyond } from "../../compute/amounts";
import { openerHolds, statesByForm, statesOnlyWhatStood } from "../fan-in";

describe("what follows a figure is read to the end of its sentence, past brackets and commas (OWN191)", () => {
  it.each([
    [
      "Pro is $20/user/month (billed monthly).",
      "Pro: $20/user/month (billed annually)",
    ],
    [
      "Pro is $20 a month, billed monthly.",
      "Pro: $20 a month, billed annually.",
    ],
    [
      "Pro is $20 per user per month when billed monthly.",
      "Pro: $20 per user per month when billed annually",
    ],
    [
      "Pro is $20 per user per month if paid monthly.",
      "Pro: $20 per user per month if paid yearly",
    ],
    ["Pro is $20/mo on the monthly plan.", "Pro: $20/mo on the annual plan."],
    [
      "The rent is $2,000 monthly, excluding bills.",
      "The rent is $2,000 monthly, including bills.",
    ],
    ["9,90 €, billed monthly", "9,90 €, billed yearly"],
    ["9,90 € (monthly)", "9,90 € (yearly)"],
    [
      "Want me to sign you up for Pro at $20/user/month (billed monthly)?",
      "Pro: $20/user/month (billed annually)",
    ],
  ])("holds %s against a source's %s", (said, source) => {
    expect(statesByForm(said, [source])).toBe(false);
  });

  it("holds an unvalued figure's basis past its clause in value mode too", () => {
    expect(
      statesOnlyWhatStood("9,90 €, billed monthly", ["9,90 €, billed yearly"])
    ).toBe(false);
  });

  it.each([
    [
      "Pro is $20/user/month (billed annually).",
      "Pro: $20/user/month (billed annually)",
    ],
    ["Pro is $20 a month.", "Pro: $20 a month (billed annually)"],
    ["Pro is $20/user/month.", "Pro: $20/user/month (billed annually)"],
    ["9,90 € a month", "9,90 € a month, billed yearly"],
    [
      "Pro is $20 a month, billed annually.",
      "Pro: $20 a month (billed annually). Team is $30.",
    ],
  ])(
    "keeps %s on a source's %s: the very same basis, or none written",
    (said, source) => {
      expect(statesByForm(said, [source])).toBe(true);
    }
  );

  it("reads to the sentence's end or the next figure, never into the next sentence", () => {
    expect(unitsBeyond("/user/month (billed monthly).")).toBe("month");
    expect(unitsBeyond(" a month. Billed yearly")).toBeUndefined();
    expect(unitsBeyond(" a month, then $30 a year")).toBeUndefined();
    expect(unitsBeyond("/mo on the annual plan.")).toBe("year");
  });
});

describe("an id is compared whole, as written, never by its digits alone (OWN192)", () => {
  const ref = JSON.stringify({
    repository: "northwind/app",
    number: 42,
    ref: "northwind/app#42",
  });

  it.each([
    ["Want me to comment on northwind/web#42?", ref],
    ["Merged acme/app#42", ref],
    ["Close ENG-12", "OPS-12 is open"],
    [
      "Want me to add flight VA1234 on 3 Dec 2026 to your calendar?",
      "Flight QF12, 3 Dec 2026",
    ],
    ["Flight F12", "Flight QF12"],
    ["SKU-12B is in stock", "SKU-12A in stock"],
  ])("holds %s against %s, by form and by value", (said, source) => {
    expect(statesByForm(said, [source])).toBe(false);
    expect(statesOnlyWhatStood(said, [source])).toBe(false);
  });

  it.each([
    ["Merged northwind/app#42", ref],
    ["Merged app#42", ref],
    ["Merged #42", ref],
    ["Close eng-12", "ENG-12 is open"],
    [
      "Want me to add flight QF12 on 3 Dec 2026 to your calendar?",
      "Flight QF12, 3 Dec 2026",
    ],
    ["Invoice INV-4500 is due", "INV-4500 due"],
  ])(
    "keeps %s on %s: the same reference, or it with its owner left out",
    (said, source) => {
      expect(statesByForm(said, [source])).toBe(true);
      expect(statesOnlyWhatStood(said, [source])).toBe(true);
    }
  );

  it("writes an id as its whole joined run", () => {
    expect(
      tokensOf("northwind/app#42, ENG-12, QF12 and #48213").map((token) =>
        token.class === "not_figure" ? [token.why, token.written] : []
      )
    ).toEqual([
      ["id", "northwind/app#42"],
      ["id", "ENG-12"],
      ["id", "QF12"],
      ["id", "#48213"],
    ]);
  });
});

const opener = (
  said: string,
  request = "find me hotels in sydney near the venue"
) =>
  openerHolds({
    opener: said,
    lines: ["Harbour Inn is 2 km from the venue."],
    request,
    mostWords: 30,
    counts: {
      ranked: 3,
      listed: 0,
      skipped: 2,
      rows: 0,
      facts: 5,
      parts: 4,
      from: "what was read for them",
    },
  });

describe("the opener's count of ours stands only on positive proof of what it counts (OWN193)", () => {
  it.each([
    "Here are 3 hotels rated 4 stars.",
    "Here are 3 hotels, 2 with breakfast.",
    "I found 5 hotels with 3 pools.",
    "Here are 5 hotels.",
    "Here are 3 hotels a night.",
    "Here are 3 options per night.",
  ])("holds %s", (said) => {
    expect(opener(said)).toBe(false);
  });

  it("never takes a word their request writes beside a figure of its own as what is counted", () => {
    expect(
      opener(
        "Here are 3 hotels rated 3 stars.",
        "find me 4-star hotels in sydney near the venue"
      )
    ).toBe(false);
  });

  it("names the answer's own items only by our own word for them or a noun of their request (OWN197)", () => {
    const counts = {
      ranked: 4,
      listed: 0,
      skipped: 0,
      rows: 0,
      facts: 3,
      parts: 0,
      from: "what was read for them",
    } as const;
    const heads = (said: string) =>
      openerHolds({
        opener: said,
        lines: ["Disability support leads the list."],
        request: "Which sectors in Australia should we go after first?",
        mostWords: 30,
        counts,
      });
    expect(heads("Four sectors stand out, disability support first.")).toBe(
      true
    );
    expect(heads("Four options stand out, disability support first.")).toBe(
      true
    );
    // No other plural noun names them, wherever the count stands.
    expect(heads("Four groups stand out, disability support first.")).toBe(
      false
    );
    expect(heads("Here are 4 groups with 3 leads.")).toBe(false);
    expect(heads("Here are 3 groups.")).toBe(false);
  });

  it.each([
    "Here are 3 hotels near the venue.",
    "Here are your top 3.",
    "Here are 3 options near the venue.",
    "Here are 3 hotels and 2 to skip.",
    "Here's where I'd start, and the two I'd skip.",
    "Across 4 parts, here is what I found.",
  ])("keeps %s", (said) => {
    expect(opener(said)).toBe(true);
  });
});

/** A figure's units in its own clause, for each figure a text writes (fd-close). */
const ahead = (text: string) =>
  tokensOf(text).flatMap((token) =>
    token.class === "figure" ? [token.figure.ahead] : []
  );

/** An opener of hotels in Goa, with the counts our code told its writer (fd-close). */
const goa = (said: string, ranked: number, rows: number, skipped = 0) =>
  openerHolds({
    opener: said,
    lines: ["Sea Breeze is a 4-star hotel."],
    request: "hotels near beaches in Goa",
    mostWords: 30,
    counts: {
      ranked,
      listed: 0,
      skipped,
      rows,
      facts: 2,
      parts: 4,
      from: "what was read for them",
    },
  });

describe("fd-close: by form, the words past a figure's clause are its source's (OWN197)", () => {
  it.each([
    [
      "Pro is $20 a month and Team is $40 a month, billed monthly.",
      "Pro is $20 a month, billed annually, and Team is $40 a month, billed monthly.",
    ],
    ["$20 a month, plus GST", "$20 a month, GST included"],
    ["$20 a month, GST included", "$20 a month, plus GST"],
    ["$20 a month (GST inclusive)", "$20 a month (GST exclusive)"],
    ["$20 a month (before tax)", "$20 a month (after tax)"],
    ["$500 deposit, refundable.", "$500 deposit, non-refundable."],
    ["$500 deposit, refundable.", "$500 deposit, not refundable."],
    [
      "Pro: $20/user/month. Billed monthly.",
      "Pro: $20/user/month. Billed annually.",
    ],
  ])("holds %s against a source's %s", (said, source) => {
    expect(statesByForm(said, [source])).toBe(false);
  });

  it.each([
    ["Pro is $20/user/month.", "Pro: $20/user/month. Billed annually."],
    [
      "Pro is $20 a month and Team is $40 a month, billed monthly.",
      "Pro is $20 a month and Team is $40 a month, billed monthly.",
    ],
    ["$20 a month, plus GST", "Pro: $20 a month, plus GST"],
    ["$500 deposit, non-refundable.", "A $500 deposit, non-refundable."],
    [
      "Pro is $20 a month billed annually.",
      "Pro: $20 a month, billed annually.",
    ],
    ["They agreed to 10% off.", "We can't do 10% off."],
  ])("keeps %s on a source's %s: the same words, or none", (said, source) => {
    expect(statesByForm(said, [source])).toBe(true);
  });

  it("gives an earlier figure the basis its sentence writes once at its end, never across a sentence", () => {
    const [pro, team] = tokensOf(
      "Pro is $20 a month and Team is $40 a month, billed monthly."
    ).flatMap((token) => (token.class === "figure" ? [token.figure] : []));
    expect(pro?.beyond).toBe("month");
    expect(team?.beyond).toBe("month");
    const [alone] = tokensOf(
      "Pro is $20 a month. Team is $40, billed monthly."
    ).flatMap((token) => (token.class === "figure" ? [token.figure] : []));
    expect(alone?.beyond).toBeUndefined();
  });

  it("ends a clause at a stop after a unit word written whole, never after a short form", () => {
    expect(ahead("Pro: $20/user/month. Billed annually.")).toEqual([
      "user month",
    ]);
    expect(ahead("Pro: $20 p.a. billed monthly")).toEqual(["year month"]);
    expect(ahead("Pro: $20 incl. GST")).toEqual(["incl gst"]);
  });
});

describe("fd-close: a reference that leaves its owner out names one (OWN198)", () => {
  const both = '{"ref":"northwind/app#42"} {"ref":"northwind/web#42"}';
  it.each(["Merged #42", "Merged app#42x"])(
    "holds %s where the job read two references ending so, or none",
    (said) => {
      expect(statesByForm(said, [both])).toBe(false);
      expect(statesOnlyWhatStood(said, [both])).toBe(false);
    }
  );

  it("keeps a short reference of exactly one, and the whole one of either", () => {
    expect(statesByForm("Merged web#42", [both])).toBe(true);
    expect(statesByForm("Merged northwind/app#42", [both])).toBe(true);
    expect(statesByForm("Merged #42", ['{"ref":"northwind/app#42"}'])).toBe(
      true
    );
  });

  it("holds a reference whose own owner is another's tail", () => {
    expect(statesByForm("Issue o/repo#7", ["Issue org/o/repo#7"])).toBe(false);
    expect(statesByForm("Issue org/o/repo#7", ["Issue org/o/repo#7"])).toBe(
      true
    );
  });
});

describe("fd-close: the opener's count of ours, by its own name and the figures beside it (OWN197)", () => {
  it.each([
    ["Hotels average 4 stars across 3 options.", 3, 4],
    ["Here are 3 hotels. 2 stars minimum.", 3, 2],
    ["Here are 3 hotels. Two stars minimum.", 3, 2],
    ["4 hotels have pools; here are 3.", 3, 4],
    ["3 hotels sleep 4.", 3, 4],
    ["3 hotels for under 4.", 3, 4],
    ["3 hotels, best for 4.", 3, 4],
    ["Here are 4 parts, 3 hotels each.", 0, 3],
    ["3 hotels near the 2 beaches.", 3, 2],
  ] as const)("holds %s", (said, ranked, rows) => {
    expect(goa(said, ranked, rows)).toBe(false);
  });

  it("holds a count of skipped ones named by another of their nouns", () => {
    expect(goa("3 hotels near 2 beaches.", 3, 0, 2)).toBe(false);
  });

  it.each([
    ["Here are 3 hotels near the beach.", 3, 0],
    ["Here are your top 3.", 3, 0],
    ["Here are 3 hotels and 2 to skip.", 3, 0],
    ["3 options, plus 2 more facts.", 3, 0],
    ["A table of 12 rows.", 0, 12],
  ] as const)("keeps %s", (said, ranked, rows) => {
    expect(goa(said, ranked, rows, 2)).toBe(true);
  });
});

describe("fd-close: a number behind a mark the reader does not know keeps that mark", () => {
  it("holds one flight against another written with a space, and keeps the same one", () => {
    expect(statesByForm("Flight QF 12", ["Flight VA 12"])).toBe(false);
    expect(statesOnlyWhatStood("Flight QF 12", ["Flight VA 12"])).toBe(false);
    expect(statesByForm("Flight QF 12", ["Your flight: QF 12"])).toBe(true);
  });
});
