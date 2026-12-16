/**
 * A deck as it was asked for (the acceptance run of 2026-11-26, scenario 08; decisions SXSY1-1 to
 * SXSY1-5), drawn by the real renderer and read back by the parser that had no part in writing it.
 *
 * The run's own deck: asked for "a clean 5-slide deck I can open and edit", the model wrote five
 * slides, its first a title slide of its own ("Hero Labs: revenue has tripled since seed"). The
 * renderer added a title slide of ours ahead of it, so six went and a second deck followed; it
 * stamped "Made by UltraAgent, an AI agent" on every slide of an investor deck; the speaker notes
 * held the slide number alone; and the title slide was dated "2026-11-26". The slides below are
 * the run's, word for word, read out of the file it sent (`runs/08-make-a-deck/extras`).
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { documentSpecSchema } from "@core/ports/document";
import type {
  DocumentSpecInput,
  RenderRequest,
  slideSchema,
} from "@core/ports/document";
import type { LaidBox } from "@core/ports/design-layout";
import { createLocalDocumentsPort } from "../port";

type SlideInput = z.input<typeof slideSchema>;

// Each case draws real decks and reads them back, under half a second alone; beside other rounds'
// checks on this machine one such file ran 30 times slower, past the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };
/** When the run's first deck was written (its file's own `dcterms:created`). */
const runMadeAt = Date.parse("2026-11-26T07:59:32Z");
const label = "Made by Zephyr & Co, an AI agent";

// The five slides the model wrote for the run's ask, in its order and words.
const runTitle = {
  title: "Hero Labs: revenue has tripled since seed",
  layout: "title",
} satisfies SlideInput;
const runProduct = {
  title: "Appointment reminders help clinics reduce no-shows",
  columns: [
    {
      heading: "The product",
      bullets: [
        "AI assistant for small clinics",
        "Handles appointment reminders",
      ],
    },
    {
      heading: "Customer outcome",
      bullets: ["Customers see no-shows down 32%"],
    },
  ],
} satisfies SlideInput;
const runChart = {
  title: "Monthly recurring revenue grew 3× in 9 months",
  chart: {
    kind: "bar",
    title: "Monthly recurring revenue ($k)",
    categories: ["Seed round", "Now"],
    series: [{ name: "MRR", values: [18, 54] }],
  },
} satisfies SlideInput;
const runClinics = {
  title: "140 clinics pay for Hero Labs today",
  stat: {
    value: "140",
    label: "paying clinics",
    note: "1.8% monthly churn · team of 9",
  },
} satisfies SlideInput;
const runAsk = {
  title: "Raising $3M to expand into dental chains",
  layout: "closing",
  bullets: ["Seed extension", "Next market: dental chains"],
} satisfies SlideInput;

const theRunsSlides: SlideInput[] = [
  runTitle,
  runProduct,
  runChart,
  runClinics,
  runAsk,
];

const theRunsDeck = {
  format: "pptx",
  title: "Hero Labs investor deck",
  slides: theRunsSlides,
} satisfies DocumentSpecInput;

/**
 * A deck drawn as `make_document` draws one where the market's law asks for no label of its own:
 * the label kept off the slides (`labelOnSlides: false`), unless a case says otherwise.
 */
async function drawn(
  input: DocumentSpecInput,
  options: {
    readonly labelOnSlides?: boolean | "left out";
    readonly dates?: { readonly locale: string; readonly timeZone?: string };
    readonly createdAt?: number;
  } = {}
) {
  const spec = documentSpecSchema.parse(input);
  const onSlides = options.labelOnSlides ?? false;
  const request: RenderRequest = {
    spec,
    author: "Zephyr",
    createdAt: options.createdAt ?? runMadeAt,
    label,
    dates: options.dates,
  };
  const file = await port.render(
    onSlides === "left out" ? request : { ...request, labelOnSlides: onSlides },
    ctl
  );
  const back = await port.readBack({ format: "pptx", bytes: file.bytes }, ctl);
  const parts = unzipSync(file.bytes);
  const xml = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
  const named = (pattern: RegExp) =>
    Object.keys(parts)
      .filter((name) => pattern.test(name))
      .toSorted(
        (a, b) =>
          Number(/(\d+)\.xml$/u.exec(a)?.[1]) -
          Number(/(\d+)\.xml$/u.exec(b)?.[1])
      );
  /** Each slide's words, in slide order. */
  const slideWords = named(/^ppt\/slides\/slide\d+\.xml$/u).map((name) =>
    [...xml(name).matchAll(/<a:t>([^<]*)<\/a:t>/gu)].map((match) => match[1])
  );
  /** Each slide's speaker notes' words, in slide order. */
  const notesWords = named(/^ppt\/notesSlides\/notesSlide\d+\.xml$/u).map(
    (name) =>
      [...xml(name).matchAll(/<a:t>([^<]*)<\/a:t>/gu)]
        .map((match) => match[1] ?? "")
        .join("\n")
  );
  return { spec, back, parts, xml, named, slideWords, notesWords };
}

describe("the slides they asked for (SXSY1-1)", () => {
  it("makes the run's five slides five, its own title slide first and none of ours", async () => {
    // With the number asked, and without it: their title slide is enough to leave ours out.
    const decks = await Promise.all([
      drawn({ ...theRunsDeck, slidesAsked: 5 }),
      drawn(theRunsDeck),
    ]);
    for (const { back, slideWords } of decks) {
      expect(back.slides).toBe(5);
      expect(slideWords[0]?.[0]).toBe(
        "Hero Labs: revenue has tripled since seed"
      );
      expect(back.text).not.toContain("Hero Labs investor deck");
    }
  });

  it("counts ours toward the number asked: room for it, ours first; none, theirs alone", async () => {
    const content = theRunsSlides.slice(1);
    const four = await drawn({
      ...theRunsDeck,
      slides: content,
      slidesAsked: 5,
    });
    expect(four.back.slides).toBe(5);
    expect(four.slideWords[0]?.[0]).toBe("Hero Labs investor deck");

    const five = await drawn({
      ...theRunsDeck,
      slides: [
        ...content,
        {
          title: "Customers see no-shows down 32%",
          bullets: ["Across 140 clinics"],
        },
      ],
      slidesAsked: 5,
    });
    expect(five.back.slides).toBe(5);
    expect(five.back.text).not.toContain("Hero Labs investor deck");

    // No number asked and no title slide of theirs: ours goes first, as before.
    const unasked = await drawn({ ...theRunsDeck, slides: content });
    expect(unasked.back.slides).toBe(5);
    expect(unasked.slideWords[0]?.[0]).toBe("Hero Labs investor deck");
  });
});

/** Every part a slide draws from: the slides, their layouts and their masters. */
const drawnFrom = (parts: Record<string, Uint8Array>) =>
  Object.keys(parts).filter((name) =>
    /^ppt\/(?:slides|slideLayouts|slideMasters)\/[^/]+\.xml$/u.test(name)
  );

describe("our label on a deck (SXSY1-3)", () => {
  it("is in the file's properties and on no slide, layout or master, where no law asks for one", async () => {
    const { parts, xml } = await drawn(theRunsDeck);
    expect(drawnFrom(parts).length).toBeGreaterThan(5);
    expect(
      drawnFrom(parts).filter((name) => xml(name).includes("Made by Zephyr"))
    ).toEqual([]);
    const core = xml("docProps/core.xml");
    expect(core).toContain(
      "<dc:subject>Made by Zephyr &amp; Co, an AI agent</dc:subject>"
    );
    expect(core).toContain("<dc:creator>Zephyr</dc:creator>");
    // The writer's own default named it; nothing in the file's properties names a vendor.
    expect(
      Object.keys(parts)
        .filter((name) => name.startsWith("docProps/"))
        .filter((name) => /pptxgenjs/iu.test(xml(name)))
    ).toEqual([]);
  });

  it("is on every slide's layout where a market's law asks for a label, and wherever a caller says nothing", async () => {
    const decks = await Promise.all(
      ([true, "left out"] as const).map((labelOnSlides) =>
        drawn(theRunsDeck, { labelOnSlides })
      )
    );
    for (const { xml, named } of decks) {
      const used = new Set(
        named(/^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/u).map(
          (rels) =>
            /Target="\.\.\/slideLayouts\/(slideLayout\d+\.xml)"/u.exec(
              xml(rels)
            )?.[1]
        )
      );
      expect(used.size).toBeGreaterThan(1);
      for (const layout of used) {
        expect(xml(`ppt/slideLayouts/${layout ?? ""}`)).toContain(
          "Made by Zephyr &amp; Co, an AI agent"
        );
      }
      // And in the file's properties all the same.
      expect(xml("docProps/core.xml")).toContain(
        "<dc:subject>Made by Zephyr &amp; Co, an AI agent</dc:subject>"
      );
    }
  });
});

describe("speaker notes on every slide (SXSY1-2)", () => {
  it("drafts each slide's notes from its own words where none were written, never its number alone", async () => {
    const { notesWords, back } = await drawn(theRunsDeck);
    expect(notesWords).toHaveLength(back.slides ?? 0);
    theRunsSlides.forEach((slide, at) => {
      const notes = notesWords[at] ?? "";
      expect(notes).toContain(slide.title);
      // More than the slide's number: its own words.
      expect(notes.replaceAll(/\d+/gu, "").trim()).not.toBe("");
    });
    expect(notesWords[3]).toContain("140: paying clinics");
    expect(notesWords[4]).toContain("Next market: dental chains");
  });

  it("keeps notes written for a slide as they were written", async () => {
    const { notesWords } = await drawn({
      ...theRunsDeck,
      slides: [
        {
          ...runTitle,
          notes: "Lead with growth.",
        },
        ...theRunsSlides.slice(1),
      ],
    });
    expect(notesWords[0]).toContain("Lead with growth.");
    expect(notesWords[0]).not.toContain(runTitle.title);
  });
});

describe("the date on our title slide (SXSY1-5)", () => {
  const content = { ...theRunsDeck, slides: theRunsSlides.slice(1) };

  it("is written as the market writes a date, on their clock", async () => {
    const india = await drawn(content, {
      dates: { locale: "en-IN", timeZone: "Asia/Kolkata" },
    });
    expect(india.slideWords[0]).toContain("26 November 2026");
    expect(india.back.text).not.toContain("2026-11-26");
    // Past their midnight, it is their tomorrow.
    const late = await drawn(content, {
      dates: { locale: "en-IN", timeZone: "Asia/Kolkata" },
      createdAt: Date.parse("2026-11-26T19:00:00Z"),
    });
    expect(late.slideWords[0]).toContain("27 November 2026");
    const us = await drawn(content, {
      dates: { locale: "en-US", timeZone: "America/New_York" },
      createdAt: Date.parse("2026-11-27T02:00:00Z"),
    });
    expect(us.slideWords[0]).toContain("November 26, 2026");
  });

  it("stays the plain day where no locale was given, and where the zone is not one", async () => {
    const plain = await drawn(content);
    expect(plain.slideWords[0]).toContain("2026-11-26");
    const unknown = await drawn(content, {
      dates: { locale: "en-IN", timeZone: "Not/AZone" },
    });
    expect(unknown.slideWords[0]).toContain("2026-11-26");
  });
});

describe("figures as cards (SXSY1-4)", () => {
  const traction = {
    title: "Revenue has tripled since our seed round",
    stats: [
      { value: "3x", label: "revenue since seed" },
      { value: "$54k", label: "MRR", note: "from $18k nine months ago" },
      { value: "140", label: "paying clinics" },
      { value: "1.8%", label: "monthly churn" },
    ],
    bullets: ["Customers see no-shows down 32%"],
  } satisfies SlideInput;

  it("draws two to four figures side by side, each a box of its own with its label", async () => {
    const { back, slideWords } = await drawn({
      ...theRunsDeck,
      slides: [runTitle, traction],
    });
    expect(back.slides).toBe(2);
    const words = slideWords[1] ?? [];
    for (const card of traction.stats) {
      expect(words).toContain(card.value);
      expect(words).toContain(card.label);
    }
    expect(words).toContain("Customers see no-shows down 32%");
    const layout = back.layout?.format === "pptx" ? back.layout : undefined;
    const cards = (layout?.slides[1]?.boxes ?? []).filter(
      (box: LaidBox) =>
        box.fill !== undefined &&
        traction.stats.some((card) =>
          box.paragraphs.some((paragraph) => paragraph.text === card.value)
        )
    );
    expect(cards).toHaveLength(4);
    // Side by side: one row, left to right, none over another.
    const lefts = cards.map((box) => box.x);
    expect(lefts).toEqual(lefts.toSorted((a, b) => a - b));
    expect(new Set(cards.map((box) => Math.round(box.y))).size).toBe(1);
  });

  it("takes two to four, and no more", () => {
    const parse = (count: number) =>
      documentSpecSchema.safeParse({
        ...theRunsDeck,
        slides: [
          {
            title: "Cards",
            stats: traction.stats.concat(traction.stats).slice(0, count),
          },
        ],
      }).success;
    expect([1, 2, 4, 5].map(parse)).toEqual([false, true, true, false]);
  });
});
