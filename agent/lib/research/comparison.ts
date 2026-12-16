/**
 * A comparison planned as a grid (decisions SXSY2-1 to SXSY2-8), from the side of its job: each
 * option's standalone brief as it starts, and the comparison's lead once every option's worker has
 * ended. A worker covers one option and never sees the others, as a reference coding harness's parallel workers
 * each get a whole brief and the parent puts the answer together (the technique, never its words):
 * an option can no longer go missing in another's searches. The parent here is code: one table an
 * item from every option's settled rows, and the pick across options asked of the decision layer,
 * said only with the stood facts that are its reason.
 */
import { productionComposition } from "@compose/production";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type { WrittenWords } from "@core/control-plane/registry/pieces";
import { pickAcross } from "@core/judge/pick";
import { pickAsked } from "@core/orchestration/pick";
import {
  coverList,
  gridCells,
  ownOption,
  partsOfGrid,
} from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import type { SettledGridRow } from "@core/research/grid/rows";
import { gridLead } from "@core/research/grid/tables";
import type { GridPick } from "@core/research/grid/tables";
import { db } from "@db";
import { keepGridLead } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { logFailure, traceMetric } from "../messaging/trace";
import { oneOptionReading } from "../orchestration/lead-readings";
import { turnPrompts } from "../registry/turn";

/**
 * Each option's brief, standalone (SXSY2-2): our mark of its cells first, so a copy cut for length
 * keeps it; the registry's words for what an option's worker does; then its option, the items it
 * covers and the whole job as the coordinator wrote it, each marked as what it is. Every word is a
 * seed's (`message/research.part-brief` and its end) or the plan's and the job's own, by their pieces
 * (the registry release's merge, PRG297): the plan is a model's reading, so its option, its items
 * and its cells go in as a model's words, framed. The mark's own words are the seed's, and its
 * cells carry no name of ours (`gridCells`, PRG307).
 */
export function partBriefs(
  grid: ResearchGrid,
  told: WrittenWords
): readonly WrittenWords[] {
  const [first, ...rest] = told;
  // The whole job, a line after the brief's own words, the same for every option.
  const whole = { ...first, joined: "\n" as const };
  // oxlint-disable-next-line oxc/no-map-spread -- Each option's brief is a list of its own, built once.
  return partsOfGrid(grid).map((part): WrittenWords => [
    {
      seed: seedPiece("message/research.part-brief", {
        plan: framedFromModel(gridCells(part)),
        option: framedFromModel(ownOption(part) ?? ""),
        cover: framedFromModel(coverList(part)),
      }),
    },
    whole,
    ...rest,
    { seed: seedPiece("message/research.part-brief.end"), joined: "\n" },
  ]);
}

/** The longest the pick's reading may take; past it no pick is named, and the tables still go. */
const pickMs = 6000;
/** At most this much of what each option's worker found is read for the pick. */
const factsEachChars = 2500;

/** One option's own facts that stood, as the pick reads them. */
function factsOf(worker: TaskRow | undefined) {
  let room = factsEachChars;
  return (worker?.judged?.kept ?? []).flatMap(({ text }) => {
    if (room <= 0) return [];
    const fact = text.slice(0, room);
    room -= fact.length;
    return [fact];
  });
}

/**
 * The stood fact a pick turns on, by its number across every option's facts as the pick read them
 * (DDD5), whole: a fact the pick's reading cut for room is never said as a condition.
 */
function conditionOf(
  workers: readonly (TaskRow | undefined)[],
  at: number | undefined
) {
  if (at === undefined) return undefined;
  const read = workers.flatMap((worker) => {
    const whole = (worker?.judged?.kept ?? []).map(({ text }) => text);
    const cut = factsOf(worker);
    return cut.map((fact, place) => (fact === whole[place] ? fact : ""));
  });
  const fact = read[at];
  return fact === undefined || fact === "" ? undefined : fact;
}

/**
 * The pick across options (SXSY2-8), asked the judge's way (`pickAcross`): only an option with a
 * stood fact naming it can be picked, under one of its rows or among what its worker handed back
 * (`reasons`, SXSY2-14), so an option whose rows did not stand can still be picked with its reason.
 * `none` is a reading that no option fits clearly better (an unsure answer among them), or that no
 * stood fact names any option, which may be said as no pick; undefined is no reading, which says
 * nothing about the options, so no line says why there is no pick. Counted by a closed code.
 * Never throws.
 */
async function pickOfGrid(
  root: TaskRow,
  grid: ResearchGrid,
  workers: readonly (TaskRow | undefined)[],
  rows: readonly (readonly SettledGridRow[])[],
  reasons: readonly string[]
): Promise<GridPick | "none" | undefined> {
  const outcome = (kind: "picked" | "none" | "failed") => {
    traceMetric("research.pick", 1, { market: root.market, outcome: kind });
  };
  try {
    const prompts = await turnPrompts({
      taskId: root.id,
      market: root.market,
    });
    const pick = await pickAcross(
      productionComposition.stackFor(root.market).llm,
      {
        market: root.market,
        signal: AbortSignal.timeout(pickMs),
        correlationHash: root.subjectHash,
        trace: { traceId: root.traceId, artifactSet: prompts.set },
      },
      prompts,
      {
        request: root.request,
        grid,
        facts: workers.map(factsOf),
        pickable: grid.options.flatMap((_, at) =>
          (rows[at] ?? []).some((row) => row.reason !== "") ||
          (reasons[at] ?? "") !== ""
            ? [at]
            : []
        ),
      }
    );
    outcome(pick === undefined ? "none" : "picked");
    return pick ?? "none";
  } catch (cause) {
    logFailure("research pick", cause);
    outcome("failed");
    return undefined;
  }
}

/** Two shares of one plan: the same options and items, in the same order. */
function samePlan(a: ResearchGrid, b: ResearchGrid) {
  return (
    JSON.stringify([a.options, a.items]) ===
    JSON.stringify([b.options, b.items])
  );
}

/**
 * The workers of a comparison planned as a grid, with its one lead put together (SXSY2-7, SXSY2-8):
 * on the first worker with a judged result, every other's lead taken off, so the message, the page
 * and the file all lead with the same tables and pick. The plan is read off the workers' judged
 * results, where each kept its share as it ended (a task's words are cleared then); a worker that
 * ended with nothing kept leaves its option's cells not found. Any other job, or shares that are
 * not of one plan, goes as it came. Never throws.
 */
export async function withGridLead(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<readonly TaskRow[]> {
  if (root.kind !== "research" || workers.length < 2) return workers;
  // Put together once and kept on the rows (JN1): a later read takes it as it is, never asked again.
  if (workers.some((worker) => worker.judged?.gridLed === true)) return workers;
  const shares = workers.flatMap((worker) =>
    worker.judged?.grid?.part === undefined
      ? []
      : [{ worker, grid: worker.judged.grid }]
  );
  const [first] = shares;
  if (first === undefined) return workers;
  const grid: ResearchGrid = {
    options: first.grid.options,
    items: first.grid.items,
    // Its items were ours, where they named none and no scope message said so (DDD1, CNX6).
    derived: first.grid.derived,
  };
  if (
    grid.options.length !== workers.length ||
    shares.some((share) => !samePlan(share.grid, grid))
  ) {
    return workers;
  }
  const ordered = grid.options.map(
    (_, at) => shares.find((share) => share.grid.part === at)?.worker
  );
  const rows = ordered.map((worker) => worker?.judged?.gridRows ?? []);
  const reasons = ordered.map((worker) => worker?.judged?.gridReason ?? "");
  try {
    const { plane } = await productionComposition.source.effective();
    const pick = await pickOfGrid(root, grid, ordered, rows, reasons);
    // "I haven't named a pick" goes unsaid only where they asked for no one option, as the decision
    // layer read clearly and their words do not plainly gainsay, as a lead's own line is; then the
    // words after the lead name none either (decisions SXS2-P2-4, SXS2-P2-12).
    const noneAsked =
      pick === "none" &&
      !pickAsked(root.request) &&
      (await oneOptionReading(root)) === "not_asked";
    const lead = gridLead({
      grid,
      rows,
      reasons,
      words: {
        option: plane.copy.tasks.gridOption,
        notFound: plane.copy.tasks.gridNotFound,
        doubted: plane.copy.tasks.gridDoubted,
      },
      pick: pick === "none" ? undefined : pick,
      // What the pick turns on, a stood fact in its own words, where it holds only under one (DDD5).
      condition:
        pick === "none" || pick === undefined
          ? undefined
          : conditionOf(ordered, pick.condition),
      // That none is named, wherever a choice was asked, or nothing read clearly that none was, as a
      // worker's lead says it (the y2 fold-in, SXS2-P2-12; `pickAsked` reads step F's wide pattern
      // too, and only ever keeps the line).
      unsettled: pick === "none" && !noneAsked,
      held: noneAsked,
    });
    const carrier = workers.find((worker) => worker.judged !== null);
    if (carrier === undefined) return workers;
    const led: TaskRow[] = [];
    for (const worker of workers) {
      led.push(
        worker.judged === null
          ? worker
          : {
              ...worker,
              judged: {
                ...worker.judged,
                lead: worker === carrier ? lead : undefined,
                gridLed: worker === carrier ? true : undefined,
              },
            }
      );
    }
    return led;
  } catch (cause) {
    logFailure("research comparison", cause);
    return workers;
  }
}

/**
 * The comparison's one lead (`withGridLead`), kept on the job's rows before anything is said
 * (JN1): the words, the page, the file and the preview read the led workers, and the photo filter
 * (`pickTieOf`) and any later delivery read the rows, so every form follows the same pick. A
 * hotel ask sent the other hotel's photo under "My pick: Goa Tidewell" because the photo filter
 * read each option's own lead back from the database, where the pick across them was not. Where it
 * cannot be kept, the workers go as they came, so every form still reads one thing. Never throws.
 */
export async function keptGridLead(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<readonly TaskRow[]> {
  const led = await withGridLead(root, workers);
  if (led === workers) return workers;
  const carrier = led.find((worker) => worker.judged?.gridLed === true);
  if (carrier === undefined) return workers;
  try {
    await keepGridLead(db, {
      rootId: root.id,
      carrierId: carrier.id,
      otherIds: led.flatMap((worker) =>
        worker === carrier || worker.judged === null ? [] : [worker.id]
      ),
      lead: carrier.judged?.lead,
    });
    return led;
  } catch (cause) {
    logFailure("research comparison", cause);
    return workers;
  }
}
