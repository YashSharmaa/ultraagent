/**
 * Stat cards under the design lint (decision SXSY1-4): a row of two to four figures, each a card of
 * its own, drawn by the real renderer on every one of the 14 themes and read back by the parser
 * that did not write it, passes the hard lint as it is (contrast on the card's own ground, every
 * word at the body floor or above, nothing over its box or another), so a deck with cards is never
 * sent back for its cards. The figures are the run's own (scenario 08, 2026-11-26).
 */
import { describe, expect, it } from "vitest";
import { designLint } from "@config/settings";
import { hardFindings, lintMadeFile } from "@core/design/lint";
import { documentSpecSchema, themeIds } from "@core/ports/document";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };

const traction = {
  title: "Revenue has tripled since our seed round",
  stats: [
    { value: "3x", label: "revenue since seed" },
    { value: "$54k", label: "MRR", note: "from $18k nine months ago" },
    { value: "140", label: "paying clinics" },
    { value: "1.8%", label: "monthly churn" },
  ],
  bullets: ["Customers see no-shows down 32%"],
};

/** Two cards with the longest words a card takes, so the box's room is tried at its limit. */
const longest = {
  title: "What the pilot showed",
  stats: [
    {
      value: "₹12,50,000",
      label: "saved across the forty clinics in the pilot's first quarter",
      note: "from the clinics' own invoices, before and after",
    },
    {
      value: "32% fewer",
      label: "no-shows than the same months a year before the pilot",
      note: "the clinics' own booking records, both years",
    },
  ],
};

describe("stat cards (SXSY1-4)", () => {
  it("pass the design lint on every theme, at the body floor or above", async () => {
    const made = await Promise.all(
      themeIds.map(async (id) => {
        const spec = documentSpecSchema.parse({
          format: "pptx",
          title: "Hero Labs investor deck",
          theme: id,
          slides: [{ title: "Hero Labs", layout: "title" }, traction, longest],
        });
        const file = await port.render(
          {
            spec,
            author: "Zephyr",
            createdAt: Date.parse("2026-11-26T08:00:00Z"),
            labelOnSlides: false,
          },
          ctl
        );
        const back = await port.readBack(
          { format: "pptx", bytes: file.bytes },
          ctl
        );
        return {
          id,
          slides: back.slides,
          findings: hardFindings(lintMadeFile(spec, back, designLint)),
        };
      })
    );
    expect(made).toHaveLength(14);
    expect(made.filter((each) => each.slides !== 3)).toEqual([]);
    expect(made.filter((each) => each.findings.length > 0)).toEqual([]);
    // Fourteen decks drawn and read back: about a second alone, and 16 s on a machine running other
    // rounds' checks beside it, so it has room past the 5 s default.
  }, 60_000);
});
