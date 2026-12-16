/**
 * The quarter's LP note (8G; GAP-90, W-36), as a Word file marked as a draft: highlights from the
 * updates sheet, the follow-ons and write-downs they name, and the quarter's news they pick, every
 * number with a footnote that says which update mail it came from and every news line with its
 * link. Nothing comes from a deck, and nothing from anywhere that is not in the sheet or what they
 * said. It is a file for them to edit: nothing is sent, and "send it to the LPs" is its own
 * question with the list and the words. Pure.
 */
import type { DocumentBlock, DocumentSpec } from "../ports/document";
import { moneyShort } from "./thesis";
import type { UpdateNumbers } from "./portfolio";

export interface NoteCompany {
  readonly company: string;
  readonly numbers: UpdateNumbers | undefined;
  /** The update it came from, as a footnote says it: "Acme's October update, 2 Nov 2026". */
  readonly source: string | undefined;
}

export interface NoteNews {
  readonly line: string;
  readonly url: string;
}

export interface NoteMove {
  readonly company: string;
  readonly kind: "follow-on" | "write-down";
  /** In their words: "$250k in the bridge", "marked down 50%". */
  readonly said: string;
}

/**
 * A number as the note writes it, in the update's own currency where it showed one, and with no
 * sign where it showed none, never one assumed (A2B12).
 */
function amount(value: number, currency: string | undefined) {
  return moneyShort(value, currency);
}

/** One highlight line per company that sent numbers, each number with its footnote. */
function highlight(company: NoteCompany, footnote: number) {
  const numbers = company.numbers;
  if (!numbers) return undefined;
  const parts = [
    numbers.revenue === undefined
      ? undefined
      : `revenue of ${amount(numbers.revenue, numbers.currency)}`,
    numbers.burn === undefined
      ? undefined
      : `burn of ${amount(numbers.burn, numbers.currency)}`,
    numbers.runwayMonths === undefined
      ? undefined
      : `${String(numbers.runwayMonths)} months of runway`,
    numbers.headcount === undefined
      ? undefined
      : `a team of ${String(numbers.headcount)}`,
  ].filter((part): part is string => part !== undefined);
  if (parts.length === 0) return undefined;
  return `${company.company}: ${parts.join(", ")} [${String(footnote)}]`;
}

export function lpNoteSpec(input: {
  readonly quarter: string;
  readonly fund: string | undefined;
  readonly companies: readonly NoteCompany[];
  readonly moves: readonly NoteMove[];
  readonly news: readonly NoteNews[];
  readonly madeFor: string | undefined;
}): Extract<DocumentSpec, { readonly format: "docx" }> {
  const sources: string[] = [];
  const highlights: string[] = [];
  for (const company of input.companies) {
    if (!company.source) continue;
    const line = highlight(company, sources.length + 1);
    if (line === undefined) continue;
    sources.push(company.source);
    highlights.push(line);
  }
  const quiet = input.companies
    .filter((company) => company.numbers === undefined)
    .map((company) => company.company);
  const newsLines = input.news.map((item) => {
    sources.push(item.url);
    return `${item.line} [${String(sources.length)}]`;
  });
  const blocks: DocumentBlock[] = [
    {
      type: "paragraph",
      text: "DRAFT, not sent. Every number below is a founder's own figure from their update, with its source in the notes at the end.",
    },
    { type: "heading", level: 2, text: "Highlights" },
    highlights.length > 0
      ? { type: "bullets", items: highlights }
      : {
          type: "paragraph",
          text: "No company in the sheet gave numbers this quarter.",
        },
    ...(quiet.length > 0
      ? [
          {
            type: "paragraph" as const,
            text: `No update with numbers from ${quiet.join(", ")}.`,
          },
        ]
      : []),
    { type: "heading", level: 2, text: "Follow-ons and write-downs" },
    input.moves.length > 0
      ? {
          type: "bullets",
          items: input.moves.map(
            (move) =>
              `${move.company}: ${move.kind === "follow-on" ? "follow-on" : "write-down"}, ${move.said}`
          ),
        }
      : { type: "paragraph", text: "None recorded for this quarter." },
    ...(newsLines.length > 0
      ? [
          { type: "heading" as const, level: 2 as const, text: "News" },
          { type: "bullets" as const, items: newsLines },
        ]
      : []),
    { type: "heading", level: 3, text: "Sources" },
    ...sources.map((source, index): DocumentBlock => ({
      type: "note",
      text: `[${String(index + 1)}] ${source}`,
    })),
  ];
  return {
    format: "docx",
    title:
      `${input.quarter} LP note${input.fund ? `, ${input.fund}` : ""} (draft)`.slice(
        0,
        200
      ),
    madeFor: input.madeFor,
    blocks,
  };
}
