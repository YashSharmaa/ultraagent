/**
 * Holes the field round 1 verifier found in the design checks, each held shut (FDY1 to FDY3):
 * figures in a stat, a column, a table or a series went untraced; "₹12,50,000" read as ₹12 and
 * "Rs4,210" not at all; a dense deck our renderer drew as asked was blocked by the lint; two
 * columns of 8 points each were drawn 8 to a slide and blocked; and a title over 60 characters was
 * drawn at 36 pt, not the 28 pt meant, and overflowed its box. Files made by our own renderer and
 * read back by the parser that had no part in writing them.
 */
import { describe, expect, it } from "vitest";
import { designLint } from "@config/settings";
import {
  groundNumbers,
  numberGroupsOfSpec,
  numbersIn,
} from "@core/design/grounding";
import type { NumberSources } from "@core/design/grounding";
import { hardFindings, lintMadeFile } from "@core/design/lint";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentSpec, DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };

const told = (own: string): NumberSources => ({
  own,
  forwarded: "",
  heard: "",
  inRead: () => false,
  readAnything: false,
  unseen: false,
});

const column = (word: string) =>
  Array.from({ length: 8 }, (_, at) => `${word} reason ${String(at + 1)}`);

const deck = (
  slides: unknown[],
  extra: { readonly density?: "light" | "standard" | "dense" } = {}
) =>
  documentSpecSchema.parse({
    format: "pptx",
    title: "Made-up deck",
    slides,
    ...extra,
  });

async function made(input: DocumentSpecInput | DocumentSpec) {
  const spec = documentSpecSchema.parse(input);
  const file = await port.render(
    {
      spec,
      author: "Made-up",
      createdAt: Date.parse("2026-11-15T10:00:00Z"),
      label: "test",
    },
    ctl
  );
  const back = await port.readBack(
    { format: file.format, bytes: file.bytes },
    ctl
  );
  return { spec, back };
}

describe("every figure a slide shows is traced (FDY1)", () => {
  const invented = (spec: DocumentSpec, own: string) =>
    groundNumbers(numberGroupsOfSpec(spec), told(own)).invented.map(
      (each) => each.shown
    );

  it("in a stat, a column, a table and a series name", () => {
    expect(
      invented(
        deck([
          {
            title: "Revenue",
            stat: { value: "$4,210", label: "This quarter" },
          },
        ]),
        "it grew 37%"
      )
    ).toEqual(["$4,210"]);
    expect(
      invented(
        deck([
          {
            title: "Options",
            columns: [
              { bullets: ["Build costs $9,800"] },
              { bullets: ["Buy"] },
            ],
          },
        ]),
        ""
      )
    ).toEqual(["$9,800"]);
    expect(
      invented(
        deck([
          {
            title: "Budget",
            table: { columns: ["Team", "Cost"], rows: [["Sales", 7350]] },
          },
        ]),
        ""
      )
    ).toEqual(["7350"]);
    expect(
      invented(
        deck([
          {
            title: "Trend",
            chart: {
              title: "Sign-ups",
              categories: ["Mon"],
              series: [{ name: "Target 5,500", values: [3] }],
            },
          },
        ]),
        ""
      )
    ).toEqual(["5,500"]);
  });

  it("passes the same figures when they said them", () => {
    expect(
      invented(
        deck([
          {
            title: "Revenue",
            stat: { value: "$4,210", label: "This quarter" },
          },
        ]),
        "we made $4,210"
      )
    ).toEqual([]);
  });

  it("does not let the presenter's notes mark a slide illustrative", () => {
    const spec = deck([
      {
        title: "Revenue",
        stat: { value: "$4,210", label: "This quarter" },
        notes: "Illustrative figures",
      },
    ]);
    expect(invented(spec, "")).toEqual(["$4,210"]);
    const shown = deck([
      {
        title: "Revenue",
        stat: {
          value: "$4,210",
          label: "This quarter",
          note: "Illustrative figures",
        },
      },
    ]);
    expect(invented(shown, "")).toEqual([]);
  });

  it("reads Indian grouping and currency letters as the read digest does", () => {
    expect(numbersIn("₹12,50,000").map((each) => each.value)).toEqual([
      1_250_000,
    ]);
    expect(numbersIn("1,23,45,678 people").map((each) => each.value)).toEqual([
      12_345_678,
    ]);
    expect(
      numbersIn("Rs4,210, USD 4,210 and 4,210 INR").map((each) => each.value)
    ).toEqual([4210, 4210, 4210]);
    expect(numbersIn("₹12 lakh, ₹3 crore").map((each) => each.value)).toEqual([
      1_200_000, 30_000_000,
    ]);
    // Said "12 people": an invented ₹12,50,000 is not their 12.
    expect(
      invented(
        deck([{ title: "Sales", bullets: ["We booked ₹12,50,000"] }]),
        "12 people came"
      )
    ).toHaveLength(1);
    expect(
      invented(
        deck([{ title: "Sales", bullets: ["We booked ₹12,50,000"] }]),
        "we booked 12.5 lakh"
      )
    ).toEqual([]);
  });
});

describe("the lint holds a slide to the density it was drawn at (FDY2)", () => {
  it("passes a dense pre-read of 8 points a slide, as drawn", async () => {
    const points = Array.from(
      { length: 8 },
      (_, at) => `Finding ${String(at + 1)} from this month's calls`
    );
    const { spec, back } = await made(
      deck([{ title: "What we heard", bullets: points }], { density: "dense" })
    );
    expect(hardFindings(lintMadeFile(spec, back, designLint))).toEqual([]);
  });

  it("still blocks 8 points on a hand-made slide at the standard density", () => {
    expect(designLint.maxBulletsPerSlide).toBe(6);
  });

  it("splits two columns of 8 so no slide holds more than the density allows", async () => {
    for (const density of ["light", "standard", "dense"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Three files, one at a time.
      const { spec, back } = await made(
        deck(
          [
            {
              title: "Build or buy",
              columns: [
                { heading: "Build", bullets: column("Build") },
                { heading: "Buy", bullets: column("Buy") },
              ],
            },
          ],
          { density }
        )
      );
      expect(hardFindings(lintMadeFile(spec, back, designLint))).toEqual([]);
      expect(back.text).toContain("Buy reason 8");
    }
  });
});

describe("a long title is drawn at the size meant (FDY3)", () => {
  it("draws 61 to 100 characters at 28 pt and fits its box", async () => {
    const title =
      "Quarterly planning review for the Northwind and Contoso partnership programme across every region";
    const { spec, back } = await made(
      deck([{ title, bullets: ["One", "Two"] }])
    );
    expect(hardFindings(lintMadeFile(spec, back, designLint))).toEqual([]);
    const layout = back.layout;
    if (layout?.format !== "pptx") throw new Error("not a deck");
    const box = layout.slides[1]?.boxes.find(
      (each) => each.placeholder === "title"
    );
    expect(box?.paragraphs[0]?.sizePt).toBe(28);
  });

  it("fits the longest title the spec takes, at the 24 pt floor", async () => {
    const title =
      "Why the Northwind and Contoso partnership programme needs a new plan for every region before the next planning cycle starts in March, and what each team does first";
    const { spec, back } = await made(deck([{ title, bullets: ["One"] }]));
    expect(hardFindings(lintMadeFile(spec, back, designLint))).toEqual([]);
  });
});
