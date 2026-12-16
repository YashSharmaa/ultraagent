/**
 * Where a job's steering verdicts are kept (decision RSA85): on each read's own row, so the
 * decision layer is asked once per outside read of a job, whoever asks first (the judge at the
 * job's end, the exit check of a question asked mid-job, a card's heading, a code job's file).
 * Its own module, so a caller that stands in for the judge still keeps what the exit check asked.
 */
import type { EvidenceItem } from "@core/orchestration/report";
import { db } from "@db";
import { keepSteering } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";

/** A job's id as its row keeps it. A routine's run id is not one, and has no rows of reads. */
const jobId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

/**
 * The verdicts of a routine's run, which has no rows of reads (RSA93): kept for the run in this
 * process, by run id, each read's by its id and its words exactly, so a run that pauses to ask a
 * question asks each read's steering question once, and its judge at the end reads what the pause
 * asked. A run resumed in another process asks again (a saving lost, never a check). Bounded: the
 * oldest run's go first, and a run's are dropped an hour after they were kept.
 */
interface RunRead {
  readonly text: string;
  readonly chance: number;
}
const runVerdicts = new Map<
  string,
  { readonly at: number; readonly reads: Map<string, RunRead> }
>();
const runsKeptMost = 200;
const runKeptMs = 60 * 60 * 1000;

function keepForRun(
  runId: string,
  evidence: readonly EvidenceItem[],
  asked: ReadonlyMap<string, number>
) {
  const now = Date.now();
  for (const [id, kept] of runVerdicts) {
    if (now - kept.at > runKeptMs) runVerdicts.delete(id);
  }
  const reads = runVerdicts.get(runId)?.reads ?? new Map<string, RunRead>();
  for (const item of evidence) {
    const chance = asked.get(item.id);
    if (chance !== undefined && !reads.has(item.id)) {
      reads.set(item.id, { text: item.text, chance });
    }
  }
  runVerdicts.delete(runId);
  runVerdicts.set(runId, { at: now, reads });
  while (runVerdicts.size > runsKeptMost) {
    const [oldest] = runVerdicts.keys();
    if (oldest === undefined) break;
    runVerdicts.delete(oldest);
  }
}

/**
 * The steering verdicts a routine's run already holds for these reads (RSA93): each read's whose
 * words are the words it was asked of. A job's are on its rows (`steers`), so none here.
 */
export function runSteeringOf(
  runId: string,
  evidence: readonly EvidenceItem[]
): ReadonlyMap<string, number> {
  const kept = runVerdicts.get(runId);
  if (kept === undefined || Date.now() - kept.at > runKeptMs) return new Map();
  return new Map(
    evidence.flatMap((item) => {
      const read = kept.reads.get(item.id);
      return read?.text === item.text ? [[item.id, read.chance] as const] : [];
    })
  );
}

/**
 * Keeps the verdicts asked on the reads' own rows (RSA85), so a retake, a delivery or another
 * check never asks again. A routine's run is no job and has no rows: its verdicts are kept for the
 * run (`runSteeringOf`, RSA93).
 */
export async function keepAskedSteering(
  taskId: string,
  evidence: readonly EvidenceItem[],
  asked: ReadonlyMap<string, number>
) {
  if (asked.size === 0) return;
  if (!jobId.test(taskId)) {
    keepForRun(taskId, evidence, asked);
    return;
  }
  // Keeping is a saving, never a check: one that fails only means the next look asks again.
  try {
    await keepSteering(db, {
      taskId,
      reads: evidence.flatMap((item) => {
        const chance = asked.get(item.id);
        return chance === undefined
          ? []
          : [{ id: item.id, text: item.text, chance }];
      }),
    });
  } catch (cause) {
    logFailure("steering kept", cause);
  }
}
