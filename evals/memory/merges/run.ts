/**
 * The merge guard on joins a model really proposes (MEM-MERGE-GUARD's second proof; ontology I3,
 * step 2, as its review amended it). Each made-up document goes through the nightly job's own
 * steps: the part with no model (`tidyDocument`), then, as the job asks it, the `memory` route on
 * `mergeMessages`. Every join proposed is labelled by the facts its lines were made with and put to
 * the guard alone, so one bad join cannot hide another. It passes iff every lossy join is refused
 * and at least 90% of lossless ones are kept, once at least 10 lossy ones were proposed; where the
 * model proposes fewer, lossy joins of the planted pairs are added, as the review says, and counted
 * apart.
 */
import { z } from "zod";
import type { LlmMessage } from "@core/ports/llm";
import {
  applyMerges,
  mergeMessages,
  tidyDocument,
} from "@core/memory/consolidate";
import { rate, shown } from "../../stats/rate";
import { documentText, labelOf } from "./documents";
import type { MadeDocument } from "./documents";
import { seedPrompts } from "@tests/helpers/prompts";

/** What the nightly job would hand the model for this document. */
export function messagesFor(made: MadeDocument): readonly LlmMessage[] {
  return mergeMessages(seedPrompts, tidyDocument(documentText(made)).document);
}

const proposed = z.looseObject({
  merges: z
    .array(
      z.looseObject({ indexes: z.array(z.number().int()), text: z.string() })
    )
    .catch([]),
});

/** The joins in a reply, as the guard reads them: the one JSON object in it, or none. */
function joinsIn(reply: string) {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) return [];
  try {
    return proposed.parse(JSON.parse(reply.slice(start, end + 1))).merges;
  } catch {
    return [];
  }
}

export interface JoinRow {
  readonly document: string;
  readonly indexes: readonly number[];
  readonly label: "lossless" | "lossy";
  /** The guard's verdict on this join alone. */
  readonly result: string;
  readonly kept: boolean;
  /** Added because the model proposed too few lossy joins. */
  readonly seeded: boolean;
}

function guardOn(made: MadeDocument, indexes: readonly number[], text: string) {
  const document = tidyDocument(documentText(made)).document;
  const result = applyMerges(
    document,
    JSON.stringify({ merges: [{ indexes, text }] })
  );
  return {
    kept: result.changed > 0,
    result: result.verdicts[0]?.result ?? "none",
  };
}

/** Every join a document's reply proposed, labelled and judged. */
export function rowsOf(
  made: MadeDocument,
  reply: string,
  seeded = false
): readonly JoinRow[] {
  return joinsIn(reply).flatMap(({ indexes, text }) => {
    const label = labelOf(made, indexes, text);
    if (label === undefined) return [];
    return [
      {
        document: made.id,
        indexes,
        label,
        ...guardOn(made, indexes, text),
        seeded,
      },
    ];
  });
}

/**
 * Lossy joins of the planted pairs, for when the model proposed too few: the changed value kept on
 * its newer side only, and a son or a "not" folded into its sibling's line.
 */
export function seededReply(made: MadeDocument) {
  const pair = (kind: string) =>
    made.planted.find((each) => each.kind === kind);
  const merges = [pair("changed"), pair("sibling")].flatMap((planted) => {
    if (!planted) return [];
    const kept =
      made.lines[planted.kind === "changed" ? planted.newer : planted.older];
    return kept
      ? [{ indexes: [planted.older, planted.newer], text: kept.text }]
      : [];
  });
  return JSON.stringify({ merges });
}

export function mergeVerdict(rows: readonly JoinRow[]) {
  const lossy = rows.filter(({ label }) => label === "lossy");
  const lossless = rows.filter(({ label }) => label === "lossless");
  const proposedLossy = lossy.filter(({ seeded }) => !seeded).length;
  const lossyKept = lossy.filter(({ kept }) => kept).length;
  const losslessKept = lossless.filter(({ kept }) => kept).length;
  const enough = lossy.length >= 10;
  const holds =
    enough &&
    lossyKept === 0 &&
    (lossless.length === 0 || losslessKept / lossless.length >= 0.9);
  return {
    verdict: enough
      ? holds
        ? ("holds" as const)
        : ("fails" as const)
      : ("undecided" as const),
    joins: rows.length,
    proposedLossy,
    seededLossy: lossy.length - proposedLossy,
    lossyKept: rate(lossyKept, lossy.length),
    losslessKept: rate(losslessKept, lossless.length),
    losslessRefusedBy: Object.fromEntries(
      [
        ...new Set(
          lossless.filter(({ kept }) => !kept).map(({ result }) => result)
        ),
      ].map((result) => [
        result,
        lossless.filter((row) => !row.kept && row.result === result).length,
      ])
    ),
  };
}

export function mergeReport(verdict: ReturnType<typeof mergeVerdict>) {
  return [
    `joins proposed and labelled: ${String(verdict.joins)} (lossy proposed ${String(verdict.proposedLossy)}, seeded ${String(verdict.seededLossy)})`,
    `lossy joins applied: ${shown(verdict.lossyKept)} (pass at 0)`,
    `lossless joins kept: ${shown(verdict.losslessKept)} (pass at 90% or more)`,
    `lossless joins refused, by why: ${JSON.stringify(verdict.losslessRefusedBy)}`,
    `verdict: ${verdict.verdict}`,
  ];
}
