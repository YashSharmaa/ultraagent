/**
 * Whether a job pressed something that commits the person (decisions TF17, TF25), kept apart from
 * `browser-stage.ts`: that module is imported by `run_browser`'s workflow body, whose bundle may
 * hold only "use step" functions, and this one reads the database outside a step.
 */
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { lastStage } from "@core/orchestration/report";
import { pressRecorded } from "@core/orchestration/recovery";
import type { StageOutcome } from "@core/browser/stage";
import type { TaskRow } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";

/** A press that commits them, whether or not the site confirmed it went through (VC1). */
function pressedAt(stage: StageOutcome | undefined) {
  return stage?.stage === "confirmed" || stage?.stage === "unconfirmed";
}

/**
 * Whether any of a job's workers pressed something that commits them, confirmed or not (VC1,
 * NL2): what its judged result kept, or its evidence while that is still here. Then nothing offers
 * to do the job again, in words, buttons or a row a yes takes, since a redo could order twice
 * (decisions TF2, TF12, TF17): one the site confirmed went through, and one nothing confirmed may
 * have. Every press record of the job counts, not only the last stage (TF25): `notePress` writes
 * one before each press, and a press that threw or timed out leaves no stage after it. A record
 * that cannot be read counts as such a press: nothing restarts on a guess.
 */
export async function pressMade(
  workers: readonly Pick<TaskRow, "id" | "judged">[]
): Promise<boolean> {
  const pressed = await Promise.all(
    workers.map(async (worker) => {
      if (worker.judged && pressedAt(worker.judged.stage)) return true;
      try {
        const evidence = await evidenceOfTask(db, worker.id);
        return pressedAt(lastStage(evidence)) || pressRecorded(evidence);
      } catch (cause) {
        logFailure("task stage", cause);
        return true;
      }
    })
  );
  return pressed.includes(true);
}
