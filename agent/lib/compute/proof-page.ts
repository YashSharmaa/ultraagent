/**
 * "How I got this" (plan 4, W5; decision HX20's page): a code job's private page, behind a button
 * on its result, that shows the person what went in, what ran, what came out, where it ran and
 * what the check said, so a figure can be traced to the file it came from. Built by our code from
 * the job's own record, which our tools wrote from what the machine returned: a model writes
 * nothing on it. It is one of our hosted pages (`core/pages/model.ts`), drawn by our renderer with
 * every word escaped, theirs alone, and gone with the job's other files.
 *
 * Nothing is made up to fill it: a part with nothing on the record is left out, and the page says
 * plainly what was not checked.
 */
import {
  figureEvidenceSource,
  proofLinesOf,
  unitShownOf,
} from "@core/compute/figures";
import type { ProofLine } from "@core/compute/figures";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { EvidenceItem } from "@core/orchestration/report";
import { storedPageMediaType } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import type { Ctl } from "@core/ports/common";
import { scanForCards } from "@core/safety/card-guard";
import type { productionComposition } from "@compose/production";
import type { TaskRow } from "@db/services/tasks";
import { fileLabel, keepMadeFile, madeFileDays } from "../documents/files";
import { logFailure } from "../messaging/trace";
import { pageZoneOf } from "../pages/zone";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const dayMs = 86_400_000;

/** Where each record goes on the page, by the tool that wrote it. */
const inputSources: ReadonlySet<string> = new Set([
  "bring_file",
  "bring_page_file",
  "bring_connector_data",
  "unlock_file",
]);
const outputSources: ReadonlySet<string> = new Set(["hand_back_file"]);

function clipped(text: string, chars: number) {
  const clean = scanForCards(text).scrubbed.trim();
  return clean.length <= chars ? clean : `${clean.slice(0, chars - 1)}…`;
}

/** How long a run took, in seconds as the record wrote it ("2.1"), or undefined. */
function secondsIn(text: string, pattern: RegExp) {
  return pattern.exec(text)?.[1];
}

/**
 * A run as plain step words, from the record our code wrote of it (ruling E3): what kind of step it
 * was, and whether it finished, stopped or is still running, and how long it took. Never the
 * command, a path, what it printed, its error output or a traceback: those stay on the job's own
 * record, for the operator's tools (`ctl provenance`). The record's own shape decides each word.
 */
function runStep(item: EvidenceItem) {
  const text = item.text;
  const python = /^Ran in the Python session\b/u.test(text);
  const command = /^Ran on the job's own machine\b/u.test(text);
  if (item.source === "unlock_file") {
    return {
      title: text.startsWith("Opened ")
        ? "Opened a locked PDF with the password they gave"
        : "Tried the password they gave on a locked PDF, and it did not open it",
    };
  }
  const title = python
    ? "Ran Python on the job's own machine"
    : command
      ? "Ran a command on the job's own machine"
      : "Ran a step on the job's own machine";
  const exit = /^Exit code (-?\d+) after ([\d.]+) s\./mu.exec(text);
  const running = secondsIn(text, /^Still running after ([\d.]+) s/mu);
  const finished = secondsIn(text, /^It finished after ([\d.]+) s\./mu);
  const outcome =
    exit !== null
      ? exit[1] === "0"
        ? `Finished in ${exit[2] ?? "?"} s.`
        : `Stopped with an error after ${exit[2] ?? "?"} s.`
      : running !== undefined
        ? `Still running after ${running} s, when this was written.`
        : finished !== undefined
          ? `Finished in ${finished} s.`
          : /^It stopped: past its time/mu.test(text)
            ? "Stopped: it ran past its time."
            : /^It stopped\b/mu.test(text)
              ? "Stopped with an error."
              : undefined;
  return { title, text: outcome };
}

/** One line under the steps when some stopped with an error: said once, never their output. */
function failedLine(steps: readonly { readonly text?: string | undefined }[]) {
  const failed = steps.filter((step) =>
    step.text?.startsWith("Stopped with an error")
  ).length;
  if (failed === 0) return undefined;
  return failed === 1
    ? "One step stopped with an error. What it printed is kept on the job's record, not shown here."
    : `${String(failed)} steps stopped with an error. What they printed is kept on the job's record, not shown here.`;
}

/**
 * One figure as the person reads it, from `proofLinesOf`: what it is, how it was worked out from
 * which table, and what our own check made of it. Never the record's raw form.
 */
function figureLine(line: ProofLine) {
  // In a unit only where it is one (SXS2-P2-9): never "6150 number".
  const unit = unitShownOf(line);
  const value = unit === undefined ? line.value : `${line.value} ${unit}`;
  const how = line.how === undefined ? "" : ` Worked out as ${line.how}.`;
  // The provenance mark and the table's checks (CH-BALANCE-ANCHORED): on the file as it was sent,
  // the reading is the file's own; on a table made from it, what matched is the arithmetic. A value
  // read back from a table the job typed itself proves nothing (CZ7), so it is never a match here.
  const verdict = line.tableHeld
    ? " Its rows do not add up to the file's own balance or total, so it was held back."
    : line.verdict === "confirmed" && line.readBack === true
      ? " It was read back from a table the job wrote itself, not worked out from your files, so nothing it said rests on it."
      : line.verdict === "confirmed"
        ? line.onOriginal === true
          ? " Worked out again by our own check on the file exactly as it was sent, and it matched."
          : line.onOriginal === false
            ? " Worked out again by our own check on a table made from the file, and it matched."
            : " Worked out again by our own check, and it matched."
        : line.verdict === "mismatch"
          ? ` Worked out again by our own check, which came to ${line.recomputed ?? "another figure"}, so it was held back.`
          : " Not worked out again.";
  return clipped(`${line.label}: ${value}.${how}${verdict}`, 1000);
}

/** What the check said, in words, from the judge's own record. */
function verdictWords(root: TaskRow) {
  const judged = root.judged;
  if (!judged) {
    return "This job's claims were not checked by the judge, so treat its figures as unchecked.";
  }
  const kept = judged.kept.length;
  const hedged = judged.hedged.length;
  const parts = [
    `${String(kept)} ${kept === 1 ? "claim was" : "claims were"} checked against the record above and kept`,
    hedged > 0
      ? `${String(hedged)} could not be confirmed and ${hedged === 1 ? "was" : "were"} said with care`
      : undefined,
    judged.couldNotCheck.length > 0
      ? `${String(judged.couldNotCheck.length)} ${judged.couldNotCheck.length === 1 ? "thing" : "things"} could not be checked`
      : undefined,
  ].filter((part) => part !== undefined);
  return `${parts.join("; ")}.`;
}

/** The page itself, from the job's record. Pure, so a test can read every line of it. */
export function proofPageOf(input: {
  readonly root: TaskRow;
  readonly evidence: readonly EvidenceItem[];
  readonly trustLine: string | undefined;
  readonly madeBy: string;
  readonly checkedAt: number;
  readonly until: number;
  /** The conversation's time zone, so the page's days read on their clock (OS-5). */
  readonly zone?: string | undefined;
}): StoredPage {
  const { root, evidence } = input;
  const inputs = evidence.filter((item) => inputSources.has(item.source));
  // A check's own record is an execution too, and its figure is shown below, never as a run.
  // A locked PDF opened is what went in, said once there in plain words (E3), and not a run.
  const runs = evidence.filter(
    (item) =>
      item.kind === "execution" &&
      item.source !== figureEvidenceSource &&
      !inputSources.has(item.source)
  );
  const figures = proofLinesOf(evidence);
  const outputs = evidence.filter((item) => outputSources.has(item.source));
  const sections: StoredPage["sections"][number][] = [];
  if (inputs.length > 0) {
    sections.push({
      heading: "What went in",
      blocks: [
        {
          type: "list",
          items: inputs
            .slice(0, 60)
            .map((item) =>
              item.source === "unlock_file"
                ? runStep(item).title
                : clipped(item.text, 1000)
            ),
        },
      ],
    });
  }
  if (runs.length > 0) {
    const steps = runs.slice(-20).map(runStep);
    const failed = failedLine(steps);
    sections.push({
      heading: "What ran",
      blocks: [
        { type: "steps", items: steps },
        ...(failed === undefined
          ? []
          : [{ type: "text" as const, text: failed }]),
        ...(runs.length > 20
          ? [
              {
                type: "text" as const,
                text: `${String(runs.length - 20)} earlier runs are on the record and not shown here.`,
              },
            ]
          : []),
      ],
    });
  }
  if (figures.length > 0) {
    sections.push({
      heading: "Figures worked out again",
      blocks: [
        {
          type: "list",
          items: figures.slice(0, 60).map(figureLine),
        },
      ],
    });
  }
  if (outputs.length > 0) {
    sections.push({
      heading: "What came out",
      blocks: [
        {
          type: "list",
          items: outputs.slice(0, 60).map((item) => clipped(item.text, 1000)),
        },
      ],
    });
  }
  sections.push({
    heading: "Where it ran, and the check",
    blocks: [
      ...(input.trustLine === undefined
        ? []
        : [
            {
              type: "callout" as const,
              tone: "note" as const,
              title: "Where it ran",
              text: input.trustLine,
            },
          ]),
      {
        type: "callout",
        tone: "note",
        title: "What the check said",
        text: verdictWords(root),
      },
      {
        type: "text",
        text: "Every line on this page was written by our own code from what the job's machine returned, never by the model. The machine had no network: whatever it read came in through the steps above.",
      },
    ],
  });
  const page: StoredPage = {
    v: 1,
    kind: "report",
    title: clipped(`How I got this: ${root.label}`, 160),
    summary: clipped(
      `${String(inputs.length)} ${inputs.length === 1 ? "thing" : "things"} went in, ${String(runs.length)} ${runs.length === 1 ? "run" : "runs"} on a machine of its own, and ${String(outputs.length)} ${outputs.length === 1 ? "file" : "files"} came out.`,
      1000
    ),
    checkedAt: input.checkedAt,
    until: input.until,
    sections,
    sources: evidence
      .filter(
        (item) => item.source === "bring_page_file" && item.url !== undefined
      )
      .slice(0, 60)
      .map((item) => ({ url: item.url ?? "" })),
    madeBy: input.madeBy,
    keepsContacts: false,
  };
  if (input.zone !== undefined) page.zone = input.zone;
  return page;
}

/**
 * Keeps the page for the job's conversation and its task, with a link that lasts as long as the
 * page, and says where it opens. It goes with the result as its card, with that link on the card's
 * buttons, as a research job's page does (`agent/lib/documents/results.ts`, PR9). Undefined when
 * it could not be kept, and then the result goes without it.
 */
export async function keepProofPage(input: {
  readonly root: TaskRow;
  readonly plane: ControlPlane;
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  readonly evidence: readonly EvidenceItem[];
  readonly trustLine: string | undefined;
  /**
   * Whether made text carries another message of theirs (SXS2-P1-6): a page that would is held
   * back, as `"held"`, and never kept.
   */
  readonly holdsOther?: ((made: string) => boolean) | undefined;
}) {
  const { root, plane } = input;
  try {
    const days = Math.min(
      ownEntry(plane.markets, root.market)?.retention.pageDays ?? madeFileDays,
      madeFileDays
    );
    const checkedAt = Date.now();
    const zone = await pageZoneOf(root.conversationId);
    const page = proofPageOf({
      zone,
      root,
      evidence: input.evidence,
      trustLine: input.trustLine,
      madeBy: fileLabel(plane, root.market),
      checkedAt,
      until: checkedAt + days * dayMs,
    });
    const json = JSON.stringify(page);
    if (input.holdsOther?.(json) === true) return "held" as const;
    return await keepMadeFile({
      stack: input.stack,
      ctl: input.ctl,
      conversationId: root.conversationId,
      userId: root.userId,
      market: root.market,
      taskId: root.id,
      kind: "page",
      file: {
        format: "page",
        name: "how-i-got-this.json",
        mediaType: storedPageMediaType,
        bytes: new TextEncoder().encode(json),
      },
      title: page.title,
      page: { checkedAt, sources: page.sources },
      linkHours: days * 24,
      keepDays: days,
    });
  } catch (cause) {
    logFailure("proof page", cause);
    return undefined;
  }
}
