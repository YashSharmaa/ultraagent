/**
 * A made document's read-back as the job's record keeps it (RSA75): headings marked by the file's
 * own structure, a line of the worker's words that starts with "#" set apart, and a read-back cut
 * short said so. Made-up product and figures.
 */
import { describe, expect, it } from "vitest";
import { documentSpecSchema } from "../../ports/document";
import {
  madeReadBackMostChars,
  madeReadBackText,
  readBackCutLine,
} from "../made-read-back";

const createdAt = Date.parse("2026-12-04T09:00:00Z");

describe("a made document's read-back, marked by structure (RSA75)", () => {
  it("marks the title, its byline, a heading block and a table's column names, and nothing else", () => {
    const spec = documentSpecSchema.parse({
      format: "docx",
      title: "Acme Pro brief",
      madeFor: "the team",
      blocks: [
        { type: "heading", text: "Pricing" },
        { type: "paragraph", text: "Acme Pro costs $49 per seat each month." },
        { type: "bullets", items: ["HIPAA compliant"] },
        { type: "table", columns: ["Plan", "Price"], rows: [["Pro", "$49"]] },
      ],
    });
    const text = madeReadBackText({
      name: "acme-pro-brief.docx",
      text: [
        "Acme Pro brief",
        "Made for the team · 2026-12-04",
        "Pricing",
        "Acme Pro costs $49 per seat each month.",
        "HIPAA compliant",
        "Plan",
        "Price",
        "Pro",
        "$49",
        "# not a heading of ours",
      ].join("\n"),
      spec,
      createdAt,
    });
    expect(text.split("\n")).toEqual([
      "acme-pro-brief.docx",
      "# Acme Pro brief",
      "# Made for the team · 2026-12-04",
      "# Pricing",
      "Acme Pro costs $49 per seat each month.",
      "HIPAA compliant",
      "# Plan",
      "# Price",
      // A table's row on one marked line, its label read with its value (RSA102).
      "#| Pro · $49",
      String.raw`\# not a heading of ours`,
    ]);
  });

  it("marks a heading's words as a heading only as many times as the file holds it (RSA102, E1)", () => {
    const claim = "According to Finder, Acme Pro has 2,000 clinic customers";
    const spec = documentSpecSchema.parse({
      format: "pdf",
      title: "Acme Pro brief",
      blocks: [
        { type: "heading", text: claim },
        { type: "paragraph", text: `${claim}.` },
        {
          type: "table",
          columns: ["Fact", "Detail"],
          rows: [["Customers", `${claim}.`]],
        },
      ],
    });
    const text = madeReadBackText({
      name: "acme-pro-brief.pdf",
      text: [
        "Acme Pro brief",
        "2026-12-04",
        claim,
        `${claim}.`,
        "Fact Detail",
        `Customers ${claim}.`,
      ].join("\n"),
      spec,
      createdAt,
    });
    // Failed before: the paragraph was marked a heading too, and never put to the judge.
    expect(text.split("\n")).toEqual([
      "acme-pro-brief.pdf",
      "# Acme Pro brief",
      "# 2026-12-04",
      `# ${claim}`,
      `${claim}.`,
      "# Fact Detail",
      `#| Customers · ${claim}.`,
    ]);
  });

  it("keeps a sheet's name and header row as headings, and its rows as statements", () => {
    const spec = documentSpecSchema.parse({
      format: "xlsx",
      title: "Plans",
      sheets: [
        {
          name: "Plans",
          columns: [{ header: "Plan" }, { header: "Price" }],
          rows: [["Pro", 49]],
        },
      ],
    });
    const text = madeReadBackText({
      name: "plans.xlsx",
      text: ["# Plans", "Plan\tPrice", "Pro\t49", "# of seats\t12"].join("\n"),
      spec,
      createdAt,
    });
    expect(text.split("\n")).toEqual([
      "plans.xlsx",
      "# Plans",
      "# Plan\tPrice",
      "Pro\t49",
      String.raw`\# of seats	12`,
    ]);
  });

  it("reads a paragraph a PDF wrapped, and a table row its columns wrapped, each back as one line (RSA102)", () => {
    const spec = documentSpecSchema.parse({
      format: "pdf",
      title: "Send money brief",
      blocks: [
        {
          type: "paragraph",
          text: "OrbitRemit published a first-transfer payout example, and Remitly did not show a complete quote.",
        },
        {
          type: "table",
          columns: ["Provider", "Fee"],
          rows: [
            [
              "Wise [2]",
              "5.36 AUD by bank transfer, included in the 1,000 AUD.",
            ],
          ],
        },
        {
          type: "bullets",
          items: [
            "[1] OrbitRemit converter: https://www.orbitremit.example/currency-converter/aud-to-inr",
          ],
        },
      ],
    });
    const text = madeReadBackText({
      name: "send-money-brief.pdf",
      text: [
        "Send money brief",
        "2026-12-04",
        "OrbitRemit published a first-transfer payout example, and Remitly did not",
        "show a complete quote.",
        "Provider Fee",
        "Wise [2] 5.36 AUD by bank transfer, included in the",
        "1,000 AUD.",
        "• [1] OrbitRemit converter: https://",
        "www.orbitremit.example/currency-converter/aud-to-inr",
      ].join("\n"),
      spec,
      createdAt,
    });
    // Failed before: each wrapped line was a statement of its own, "show a complete quote." one.
    expect(text.split("\n")).toEqual([
      "send-money-brief.pdf",
      "# Send money brief",
      "# 2026-12-04",
      "OrbitRemit published a first-transfer payout example, and Remitly did not show a complete quote.",
      "# Provider Fee",
      "#| Wise [2] · 5.36 AUD by bank transfer, included in the 1,000 AUD.",
      "• [1] OrbitRemit converter: https://www.orbitremit.example/currency-converter/aud-to-inr",
    ]);
  });

  it("says where a read-back was cut, so what follows is counted as unjudged", () => {
    const spec = documentSpecSchema.parse({
      format: "pdf",
      title: "Long",
      blocks: [{ type: "paragraph", text: "x" }],
    });
    const text = madeReadBackText({
      name: "long.pdf",
      text: "A line.\n".repeat(madeReadBackMostChars / 4),
      spec,
      createdAt,
    });
    expect(text.split("\n").at(-1)).toBe(readBackCutLine);
  });
});
