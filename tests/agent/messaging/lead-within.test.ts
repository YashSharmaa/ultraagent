/**
 * A caption cut to fit (CBK8) never cuts what ends it (CBK16, CBK18): the AI notice folded onto the
 * words, which the send records as given, and a page's link kept as the last line. The cold check
 * of 2026-11-24 found a 1,500-character card answer sent with its lead alone, the notice cut away
 * and still recorded. Made-up words only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@db", () => ({ db: {} }));

const { askedByButtons, leadWithin } =
  await import("@agent/lib/messaging/one-reply");

const notice = "(I'm UltraAgent, your AI agent.)";
const page =
  "https://ultra.example/files/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const sentence = (name: string) =>
  `${name} sells a day pass for ₹650, opens at eight, has fast internet, a quiet room for calls and a terrace over the river.`;
const paragraphs = [
  "Blue Commons",
  "Kiln House",
  "Harbour Loft",
  "Palm Row",
  "Tide Desks",
  "Laterite Works",
  "Copper Hall",
  "River Room",
  "Salt Works",
].map(sentence);

describe("a caption cut to fit keeps what ends it whole (CBK16)", () => {
  it("the notice folded onto long words is kept, last, within the caption", () => {
    const words = `${paragraphs.join("\n\n")} ${notice}`;
    expect(words.length).toBeGreaterThan(1000);
    const { lead, closing } = leadWithin([words], 1000, { notice });
    const caption = `${lead}${closing}`;
    expect(caption.length).toBeLessThanOrEqual(1000);
    expect(caption.endsWith(notice)).toBe(true);
    expect(closing.trim()).toBe(notice);
    expect(lead).toMatch(/river\.$/u);
  });

  it("a notice the words do not end with is added, never lost", () => {
    const { lead, closing } = leadWithin([paragraphs.join("\n\n")], 1000, {
      notice,
    });
    expect(`${lead}${closing}`.endsWith(notice)).toBe(true);
    const short = leadWithin(["Done."], 1000, { notice });
    expect(`${short.lead}${short.closing}`).toBe(`Done. ${notice}`);
  });

  it("the rest line only where it is given, then the notice, then the kept link", () => {
    const words = `${paragraphs.join("\n\n")} ${notice}\n${page}`;
    const withButton = leadWithin([words], 1000, {
      rest: "There's more on the page below.",
      notice,
      keptLast: page,
    });
    const caption = `${withButton.lead}${withButton.closing}`;
    expect(caption.length).toBeLessThanOrEqual(1000);
    const lines = caption.split("\n");
    expect(lines.at(-1)).toBe(page);
    expect(lines.at(-2)).toBe(`There's more on the page below. ${notice}`);
    const noButton = leadWithin([words], 1000, { notice, keptLast: page });
    expect(noButton.lead).not.toContain("page below");
    expect(noButton.lead).toMatch(/river\.$/u);
    expect(noButton.closing).toBe(` ${notice}\n${page}`);
  });

  it("a notice that went as its own paragraph stays one", () => {
    const words = `${paragraphs.join("\n\n")}\n\n${notice}`;
    const { closing } = leadWithin([words], 1000, { notice });
    expect(closing).toBe(`\n\n${notice}`);
  });

  it("a last paragraph that opens a list whose points were cut is dropped", () => {
    const words = [
      paragraphs[0],
      "Here are the other eight, cheapest first:",
      paragraphs.slice(1).join(" "),
    ].join("\n\n");
    const { lead } = leadWithin([words], 600, {});
    expect(lead).toBe(paragraphs[0]);
  });

  it("words that fit go whole, with nothing added", () => {
    const words = `${paragraphs[0] ?? ""} ${notice}`;
    const { lead, closing } = leadWithin([words], 1000, { notice });
    expect(`${lead}${closing}`).toBe(words);
  });
});

describe("a cut lands only at a sentence's end, whatever the bubbles were (CBK22)", () => {
  // A long answer split into bubbles mid-sentence: the second goes on in lower case.
  const first =
    "Blue Commons sells a day pass for ₹650 and opens at eight. Its terrace looks over the river, and the quiet room for calls";
  const second = `can be booked by the hour. ${paragraphs.slice(1, 7).join(" ")}`;

  it("bubbles broken mid-sentence read as one sentence, and the cut keeps whole sentences", () => {
    const { lead } = leadWithin([first, second], 400, {});
    expect(lead).not.toContain("\n\n");
    expect(lead).toMatch(/[.!?]$/u);
    expect(lead).toContain(
      "the quiet room for calls can be booked by the hour."
    );
  });

  it("bubbles that end at a sentence keep their paragraph break", () => {
    const { lead } = leadWithin(
      [paragraphs[0] ?? "", paragraphs[1] ?? ""],
      1000,
      {}
    );
    expect(lead).toBe(`${paragraphs[0] ?? ""}\n\n${paragraphs[1] ?? ""}`);
  });

  it("a notice apart with the page's link under it: both ride, the link last", () => {
    const { lead, closing } = leadWithin(
      [paragraphs.join("\n\n"), `${notice}\n${page}`],
      1000,
      { notice, keptLast: page }
    );
    expect(lead).toMatch(/[.!?]$/u);
    expect(closing).toBe(`\n\n${notice}\n${page}`);
  });
});

describe("the question an offer's buttons answer ends the caption, never cut (JN3)", () => {
  const ask = "Want me to keep going?";
  const yesNo = [
    [
      { kind: "callback", label: "Yes" },
      { kind: "callback", label: "No" },
    ],
  ];

  it("is the last line of a cut caption, after the rest line, the notice and the page's link", () => {
    const words = `${paragraphs.join("\n\n")} ${ask}`;
    const asks = askedByButtons([words], yesNo);
    expect(asks).toBe(ask);
    const { lead, closing } = leadWithin([`${words}\n${page}`], 1000, {
      rest: "The rest is on the page.",
      notice,
      keptLast: page,
      asks: askedByButtons([`${words}\n${page}`], yesNo),
    });
    const caption = `${lead}${closing}`;
    expect(caption.length).toBeLessThanOrEqual(1000);
    expect(lead.endsWith("The rest is on the page.")).toBe(true);
    // Here the link is the last line, so it is what the buttons ride under, never cut either.
    expect(caption.endsWith(page)).toBe(true);
    const cut = leadWithin([words], 1000, { notice, asks });
    expect(`${cut.lead}${cut.closing}`.split("\n").at(-1)).toBe(ask);
    expect(`${cut.lead}${cut.closing}`.length).toBeLessThanOrEqual(1000);
  });

  it("goes as the words had it where nothing is cut", () => {
    const words = `Two of three read. ${ask}`;
    const { lead, closing } = leadWithin([words], 1000, {
      asks: askedByButtons([words], yesNo),
    });
    expect(`${lead}${closing}`).toBe(words);
  });

  it("is nothing without a tap to answer: no buttons, or a link's alone", () => {
    expect(askedByButtons([`Done. ${ask}`], undefined)).toBeUndefined();
    expect(
      askedByButtons([`Done. ${ask}`], [[{ kind: "url" }]])
    ).toBeUndefined();
  });
});
