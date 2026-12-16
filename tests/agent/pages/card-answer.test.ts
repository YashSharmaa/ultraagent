/**
 * A page's card, where it is the message itself, says what the page answers in words (decision
 * SXS2-P3-2): its pick, its headline figures and its callouts, warnings first, under its summary.
 * The acceptance run's 47 sent a plan page whose card said only its summary, "Cutting kayaking brings
 * the quoted plan to ₹1,58,860", while the ₹6,060 the plan ran over the cap, which they asked for
 * ("If it's over, tell me by how much"), was only in a picture and on the page. And where the page
 * holds a figure its card did not say, which no text in the chat says either, the model is still
 * asked to list each figure they asked for that the card did not say (decision SXS2-P3-8): step P3
 * told it the card said "its pick, its headline figures and its notes" and to add nothing, though
 * a comparison's prices were only in its pictures. Made-up pages.
 */
import { describe, expect, it, vi } from "vitest";
import plane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { assemblePage } from "@core/pages/assemble";
import { pageAnswerLines } from "@core/pages/card";
import { pageInputSchema } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import { pageCaptionMost } from "@core/pages/render";

const out = vi.hoisted(() => {
  const captions: string[] = [];
  const albums: (string | undefined)[] = [];
  return { captions, albums };
});

vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    readonly file?: { readonly caption?: string };
  }) => {
    if (input.file?.caption !== undefined)
      out.captions.push(input.file.caption);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({ logFailure: () => undefined }));
vi.mock("@agent/lib/pages/zone", () => ({ pageZoneOf: async () => undefined }));

const { cardNoteOf, sendPage, pageSentNote } =
  await import("@agent/lib/pages/send");

/** A registry note's words as the deployed seed has them. */
const seeded = (id: string | undefined) => {
  const seed = promptSeeds.find((one) => one.id === id);
  if (seed === undefined) throw new Error(`no seed ${String(id)}`);
  return seed.body;
};

const overage =
  "Original plan exceeds the ₹1,60,000 cap by ₹6,060. Without kayaking only ₹1,140 remains; confirm taxes, baggage and local travel before committing.";

const offsite = assemblePage(
  pageInputSchema.parse({
    kind: "plan",
    title: "North Goa team offsite",
    summary:
      "Six people, 11–14 December 2026. Cutting kayaking brings the quoted plan to ₹1,58,860, subject to unquoted costs.",
    sections: [
      {
        heading: "Budget",
        blocks: [
          {
            type: "table",
            columns: ["Item", "Calculation", "Cost"],
            rows: [
              ["Villa, with 12% tax", "₹16,000 × 3 + ₹5,760", "₹53,760"],
              ["Return flights", "₹7,400 × 6", "₹44,400"],
              ["Kayaking", "₹1,200 × 6", "₹7,200"],
              ["Original total", "", "₹1,66,060"],
              ["Remove kayaking", "", "−₹7,200"],
              ["Revised total", "", "₹1,58,860"],
            ],
          },
          { type: "callout", tone: "warning", text: overage },
        ],
      },
      {
        heading: "Day-by-day",
        blocks: [
          {
            type: "steps",
            items: [
              { when: "Fri 11 Dec", title: "Fly to Mopa, arrive 11:40" },
              { when: "Sat 12 Dec", title: "Workshop, 9 am to 1 pm" },
            ],
          },
          {
            type: "callout",
            tone: "note",
            text: "Quotes are unverified and nothing is booked.",
          },
          {
            type: "callout",
            tone: "tip",
            text: "The terms are at https://example.com/quotes before you pay.",
          },
        ],
      },
    ],
  }),
  {
    checkedAt: Date.parse("2026-11-26T18:00:00Z"),
    until: Date.parse("2026-12-03T18:00:00Z"),
    madeBy: "made by Testbot, an AI agent",
    seen: new Map(),
    leftOff: { email: "[email left off]", number: "[number left off]" },
  }
);

/** A renderer and a channel; `pictures` "native" where the channel draws a picture itself (E8). */
function stackDrawing(pictures: "native" | "none" = "native") {
  return {
    browser: {
      renderCard: async (request: { readonly html: string }) => ({
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png" as const,
        width: 780,
        height: Math.max(1, request.html.split('class="unit').length - 1) * 500,
      }),
    },
    channel: {
      capabilities: async () => ({
        media: { image: { out: pictures, in: "native" } },
        buttons: { url: "native", app: "native" },
      }),
      sendAlbum: async () => ({ mode: "native" as const, id: "album" }),
    },
  };
}

async function send(
  cardAnswers: boolean | undefined,
  page: StoredPage = offsite,
  pictures: "native" | "none" = "native"
) {
  out.captions.length = 0;
  out.albums.length = 0;
  return sendPage({
    // SAFETY: sending a page reaches only its renderer and the channel, the two ports given here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports a page uses.
    stack: stackDrawing(pictures) as never,
    ctl: { market: "in", signal: AbortSignal.timeout(10_000) },
    plane,
    page,
    conversationId: "conversation-47",
    conversation: { channel: "telegram", conversationId: "1" },
    market: "in",
    subjectHash: "subject-47",
    key: "page-47",
    cardAnswers,
  });
}

describe("a page's card that is the message itself (SXS2-P3-2)", () => {
  it("says the overage they asked for under its summary, in words", async () => {
    const sent = await send(true);
    const [card = ""] = out.captions;
    expect(card.split("\n")[0]).toBe("North Goa team offsite");
    expect(card).toContain("Cutting kayaking brings the quoted plan");
    expect(card).toContain("exceeds the ₹1,60,000 cap by ₹6,060");
    // Whole, never cut, and never an address: a caption's links go on its buttons (CD5).
    expect(card).toContain(overage);
    expect(card).toContain("Quotes are unverified and nothing is booked.");
    // A line that names an address is left to the page, whose link opens it (CD5).
    expect(card).not.toContain("https://");
    expect(card).not.toContain("The terms are at");
    // Its kind and day stay last, and it fits a caption.
    expect(card.split("\n").at(-1)).toBe("Plan · Checked Nov 26, 2026");
    expect(card.length).toBeLessThanOrEqual(pageCaptionMost);
    expect(sent.cardAnswered).toBe(true);
    expect(sent.caption).toBe(card);
    // Its budget table's costs and its days' dates are only in its pictures (SXS2-P3-8).
    expect(sent.figuresUnsaid).toBe(true);
  });

  it("tells the model what the card said, never that none of it is in the chat, and asks for the figures it did not say", async () => {
    const sent = await send(true);
    expect(cardNoteOf(sent)).toBe("note/page.card-left");
    const note = pageSentNote(sent, seeded(cardNoteOf(sent)));
    expect(note).toContain("card_said");
    expect(note).not.toContain("none of its figures are in the chat as text");
    // QA3's whole answer is not asked again over the card that said part of it.
    expect(note).not.toContain("Your reply is their answer");
    expect(note).toContain(
      "one numbered list of each figure they asked for that card_said does not say"
    );
  });

  it("keeps its summary alone where its words went first, as a job's page follows them (W24)", async () => {
    const sent = await send(undefined);
    const [card = ""] = out.captions;
    expect(card).not.toContain("₹6,060");
    expect(sent.cardAnswered).not.toBe(true);
    expect(pageSentNote(sent, "The card's caption said its answer.")).toContain(
      "Your reply is their answer"
    );
  });
});

describe("the lines a page answers with (SXS2-P3-2)", () => {
  it("are its pick, its headline figures and its callouts, warnings first", () => {
    const page = assemblePage(
      pageInputSchema.parse({
        kind: "comparison",
        title: "Two stays",
        sections: [
          {
            heading: "Stays",
            blocks: [
              {
                type: "callout",
                tone: "tip",
                text: "Both include breakfast.",
              },
              {
                type: "stats",
                items: [
                  { label: "Cheapest", value: "₹4,300", note: "a night" },
                  { label: "Total for 3 nights", value: "₹21,100" },
                ],
              },
              {
                type: "pick",
                title: "Spark, Calangute",
                text: "Under 2 km from the beach, inside your ₹9,000 a night.",
              },
              {
                type: "callout",
                tone: "warning",
                title: "Not beachfront",
                text: "Nothing on the beach came in under ₹9,000.",
              },
            ],
          },
        ],
      }),
      {
        checkedAt: Date.parse("2026-11-26T18:00:00Z"),
        until: Date.parse("2026-12-03T18:00:00Z"),
        madeBy: "made by Testbot, an AI agent",
        seen: new Map(),
        leftOff: { email: "[email left off]", number: "[number left off]" },
      }
    );
    expect(pageAnswerLines(page, "My pick")).toEqual([
      "My pick: Spark, Calangute. Under 2 km from the beach, inside your ₹9,000 a night.",
      "Cheapest: ₹4,300 (a night); Total for 3 nights: ₹21,100.",
      "Not beachfront: Nothing on the beach came in under ₹9,000.",
      "Both include breakfast.",
    ]);
  });
});

const madeOn = {
  checkedAt: Date.parse("2026-11-26T18:00:00Z"),
  until: Date.parse("2026-12-03T18:00:00Z"),
  madeBy: "made by Testbot, an AI agent",
  seen: new Map(),
  leftOff: { email: "[email left off]", number: "[number left off]" },
};

/** The cold check's probe: three stays, their prices only in the comparison, and a pick above it. */
const stays = assemblePage(
  pageInputSchema.parse({
    kind: "comparison",
    title: "Three stays in Fort Kochi",
    summary:
      "Three heritage stays within a walk of the ferry, for two nights in December.",
    sections: [
      {
        heading: "The stays",
        blocks: [
          {
            type: "pick",
            title: "Spice Court",
            text: "Close enough to walk to the ferry, with breakfast in a quiet courtyard.",
          },
          {
            type: "comparison",
            options: [
              { name: "Spice Court" },
              { name: "Harbour House" },
              { name: "Tamarind Villa" },
            ],
            rows: [
              {
                label: "A night",
                values: ["₹6,200", "₹7,900", "₹5,400"],
                better: "lower",
              },
              { label: "To the ferry", values: ["400 m", "1.2 km", "2 km"] },
            ],
            pick: 0,
          },
        ],
      },
    ],
  }),
  madeOn
);

describe("a card that says part of its page keeps the ask for the rest (SXS2-P3-8)", () => {
  it("three stays with a pick: the prices only in its comparison are still asked for, in one numbered list", async () => {
    const sent = await send(true, stays);
    const [card = ""] = out.captions;
    expect(card).toContain("My pick: Spice Court. Close enough to walk");
    // Not one of its prices is in the card's words: they are in its comparison, in a picture.
    expect(card).not.toContain("₹");
    expect(sent.cardAnswered).toBe(true);
    expect(sent.figuresUnsaid).toBe(true);
    const note = pageSentNote(sent, seeded(cardNoteOf(sent)));
    expect(note).toContain(
      "then one numbered list of each figure they asked for that card_said does not say, ranked where it compares options"
    );
    // Never that the card said its figures and to add nothing, which is not what went.
    expect(note).not.toContain("its pick, its headline figures and its notes");
    expect(note).not.toContain("no figure on the page is left out");
  });

  it("a page whose every figure its card says is told the card was the message", async () => {
    const said = assemblePage(
      pageInputSchema.parse({
        kind: "plan",
        title: "Saturday in Panjim",
        sections: [
          {
            heading: "The day",
            blocks: [
              {
                type: "text",
                text: "An easy day on foot, with the river close by.",
              },
              {
                type: "stats",
                items: [
                  { label: "Walking", value: "6 km" },
                  { label: "Spend", value: "₹2,400", note: "for two" },
                ],
              },
              {
                type: "callout",
                tone: "note",
                text: "The museum shuts at 5 pm on Saturdays.",
              },
            ],
          },
        ],
      }),
      madeOn
    );
    const sent = await send(true, said);
    const [card = ""] = out.captions;
    expect(card).toContain("Walking: 6 km; Spend: ₹2,400 (for two).");
    expect(card).toContain("The museum shuts at 5 pm on Saturdays.");
    expect(sent.figuresUnsaid).toBe(false);
    expect(cardNoteOf(sent)).toBe("note/page.card-answered");
    expect(pageSentNote(sent, seeded(cardNoteOf(sent)))).toContain(
      "no figure on the page is left out of what went as text"
    );
  });

  it("where the channel does not draw pictures, their captions carry their words, so nothing is left unsaid", async () => {
    const sent = await send(true, stays, "none");
    expect(sent.cardAnswered).toBe(true);
    expect(sent.pictures).toBeGreaterThan(0);
    expect(sent.figuresUnsaid).toBe(false);
  });
});
