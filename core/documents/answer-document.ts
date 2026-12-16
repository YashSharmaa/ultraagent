/**
 * The whole answer to an ask that needs detail, as a document (decision OWN49, the founders' word
 * of 2026-11-30: "a proper artifact should be getting made or a document, not just a simple
 * chat"): a strategy, a plan, several questions at once, and a deep dive or a comparison no page
 * could be made for. In order: what was asked; the recommendation first; each question under its
 * own heading, with its fuller answer; the plan's steps; a ranking and a comparison's table where
 * the job has them; what it rests on, each finding with its sources' numbers; what could not be
 * confirmed; the sources; and the day it was checked. A judgment is said as ours once, in one
 * line under the recommendation, never as a label on every line.
 *
 * Made only of what code settled: the lead as the message says it (`SettledLead`), the findings
 * the judge kept or hedged, and addresses the system itself recorded, so nothing here was invented
 * on the way. What could not be confirmed is what the caller hands it, which is only what they
 * asked for (OWN51). Pure.
 */
import {
  derivedLine,
  pickLines,
  rankingLines,
  tableLines,
} from "../orchestration/pick";
import type { LeadWords, SettledLead } from "../orchestration/pick";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
import type { DocumentBlock, DocumentSpec } from "../ports/document";
import { numberedSources, sourcesOf, unconfirmedBlocks } from "./report";
import type { UnconfirmedWords } from "./report";

/** The fixed words of the document's own headings and small print. */
const headings = {
  recommendation: "Recommendation",
  ours: "What I suggest here is my own read of what I found and what you told me.",
  oursFindings: "The findings it rests on are listed below with their sources.",
  steps: "The plan, step by step",
  ranking: "The order I'd take them in",
  compared: "Side by side",
  found: "What this rests on",
  sources: "Sources",
} as const;

/** A part as asked, as a heading: with no question mark or colon at its end (CL3). */
function headingOf(asked: string) {
  return asked.replace(/[\s?:？：]+$/u, "").slice(0, 200);
}

export function answerDocument(input: {
  readonly title: string;
  /** What was asked, as `askedForFile` gives it; empty leaves the line out. */
  readonly request: string;
  readonly lead: SettledLead | undefined;
  readonly words: LeadWords;
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  /** What of their ask could not be found: never a list of our own research gaps (OWN51). */
  readonly couldNotCheck: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  readonly checkedAt: number;
  /** The judge could not be asked, so nothing here was checked against its sources. */
  readonly unchecked: boolean;
  /** What nothing read could confirm is said in, the page's copy keys (JN5). */
  readonly unconfirmed: UnconfirmedWords;
}) {
  const { lead, words } = input;
  const sources = sourcesOf([...input.kept, ...input.hedged], input.evidence);
  const day = new Date(input.checkedAt).toISOString().slice(0, 10);
  const numbered = (claim: WorkerClaim) =>
    `${claim.text}${numberedSources(claim, input.evidence, sources)}`;
  const ranked =
    lead?.ranking === undefined ? undefined : rankingLines(lead.ranking, words);
  // The pick's lines as the message and the page say them (CNX2): with what it turns on (DDD5),
  // or that none can be called (DDD6), and the doubt under it.
  const [pick, pickDoubt] = lead === undefined ? [] : pickLines(lead, words);
  // The recommendation first: the plan's own, else the first of the ranking, else the pick.
  const recommendation =
    lead?.plan?.recommendation ??
    ranked?.lead[1]?.replace(/^1\.\s*/u, "") ??
    pick;
  const pickLeads = recommendation !== undefined && recommendation === pick;
  const judged =
    lead?.plan !== undefined ||
    lead?.written !== undefined ||
    ranked !== undefined ||
    (lead?.parts ?? []).some(({ advice }) => advice === true);
  const blocks: DocumentBlock[] =
    input.request === ""
      ? []
      : [{ type: "note", text: `What was asked: ${input.request}` }];
  // What they asked us to write comes first, each piece under the form they asked for (RSA107).
  for (const piece of lead?.written ?? []) {
    blocks.push(
      { type: "heading", text: headingOf(piece.asked), level: 2 },
      ...piece.lines.map((text) => ({ type: "paragraph" as const, text }))
    );
  }
  if (recommendation !== undefined) {
    blocks.push(
      { type: "heading", text: headings.recommendation, level: 2 },
      { type: "paragraph", text: recommendation },
      ...(pickLeads && pickDoubt !== undefined
        ? [{ type: "note" as const, text: pickDoubt }]
        : [])
    );
  }
  // Said once, and only what is so: the findings line only where findings are listed (d30-check).
  if (judged) {
    blocks.push({
      type: "note",
      text:
        input.kept.length > 0
          ? `${headings.ours} ${headings.oursFindings}`
          : headings.ours,
    });
  }
  // Each question they asked, answered under its own heading: the fuller answer where one held.
  for (const part of lead?.parts ?? []) {
    blocks.push({ type: "heading", text: headingOf(part.asked), level: 2 });
    if (part.answer === undefined) {
      blocks.push({
        type: "paragraph",
        text: words.partNotFound.replaceAll("{{part}}", headingOf(part.asked)),
      });
      continue;
    }
    blocks.push({ type: "paragraph", text: part.answer });
    if (part.detail !== undefined && part.detail !== part.answer) {
      blocks.push({ type: "paragraph", text: part.detail });
    }
    if (part.doubted === true) {
      blocks.push({
        type: "note",
        text: words.pickDoubt.replaceAll("{{doubt}}", part.answer),
      });
    }
  }
  const steps = lead?.plan?.steps ?? [];
  if (steps.length > 0) {
    blocks.push(
      { type: "heading", text: headings.steps, level: 2 },
      {
        type: "bullets",
        items: steps.map((step, at) =>
          words.planStep
            .replaceAll("{{n}}", String(at + 1))
            .replaceAll("{{step}}", step)
        ),
      }
    );
  }
  if (ranked !== undefined) {
    blocks.push(
      { type: "heading", text: headings.ranking, level: 2 },
      {
        type: "bullets",
        items: [
          ...ranked.lead.slice(1),
          ...(ranked.skip === undefined ? [] : [ranked.skip]),
          ...(ranked.caveat === undefined ? [] : [ranked.caveat]),
        ],
      }
    );
  }
  const tables = [
    ...(lead?.table === undefined ? [] : [lead.table]),
    ...(lead?.moreTables ?? []),
  ];
  // That the things compared were ours, where they named none, said once ahead of them (CNX6).
  const ours = lead === undefined ? undefined : derivedLine(lead, words);
  if (ours !== undefined) {
    blocks.push({ type: "note", text: ours });
  }
  for (const table of tables) {
    blocks.push(
      {
        type: "heading",
        text: (table.caption ?? headings.compared).slice(0, 200),
        level: 2,
      },
      table.columns.length > 0 && table.columns.length <= 12
        ? {
            type: "table",
            columns: table.columns.map((column) =>
              (column.trim() === "" ? "-" : column.trim()).slice(0, 200)
            ),
            rows: table.rows.map((row) => [...row]),
          }
        : { type: "bullets", items: tableLines(table) }
    );
  }
  if (input.kept.length > 0) {
    blocks.push(
      { type: "heading", text: headings.found, level: 2 },
      { type: "bullets", items: input.kept.map(numbered) }
    );
  }
  // Under what it rests on, never a heading of its own (DDD3).
  blocks.push(
    ...unconfirmedBlocks(
      input.hedged.map(numbered),
      input.couldNotCheck,
      input.unconfirmed
    )
  );
  if (sources.length > 0) {
    blocks.push(
      { type: "heading", text: headings.sources, level: 2 },
      {
        type: "bullets",
        items: sources.map(
          (source, index) =>
            `[${String(index + 1)}] ${source.title ? `${source.title}: ` : ""}${source.url}`
        ),
      }
    );
  }
  blocks.push({
    type: "note",
    // With no source listed, nothing was checked against one, and it says only when it was made
    // (d30-check): a plan resting on what they told us alone stands on no page.
    text:
      sources.length === 0
        ? `Made on ${day}. Nothing in it rests on a page I read.`
        : input.unchecked
          ? `Found on ${day}. This could not be checked against its sources, so treat it as unverified.`
          : `Checked on ${day} against the sources listed, as they read that day. Sources change.`,
  });
  const spec: DocumentSpec = { format: "pdf", title: input.title, blocks };
  /** The words a made copy must read back as holding, or it is not the answer (OWN50). */
  const mustHold = [
    ...(recommendation === undefined ? [] : [recommendation]),
    ...(lead?.parts ?? []).flatMap(({ answer }) =>
      answer === undefined ? [] : [answer]
    ),
    ...steps,
  ];
  return { spec, sources, mustHold };
}
