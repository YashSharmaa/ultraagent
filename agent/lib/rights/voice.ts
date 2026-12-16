/**
 * "Don't keep my voice notes", "keep my voice notes again" and "delete my voice notes" (VO-07,
 * decision RR14), whole messages read at the door with no model. A voice note is heard, and its
 * words are the message, kept like any other; what these choose is the sound. Today the sound is
 * kept only for a code job, only where code jobs are on (decision HX14), and for its 7 days; once
 * they say not to keep it, none is, whatever a market keeps for code, and what was kept goes.
 * What a file being kept reads first is `whatTheyKeep` in `keeping.ts`.
 */
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { originalLimits } from "@core/media/originals";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { conversationsOfUser } from "@db/services/disconnect";
import { chooseVoiceAudio } from "@db/services/privacy-choices";
import { accountHeld, legalHoldCovers } from "@db/services/retention";
import { forgetKeptRecordings } from "@agent/lib/compute/snapshot";
import { keepsOriginalsHere } from "@agent/lib/media/originals";
import { logFailure } from "@agent/lib/messaging/trace";
import { cancelTasks } from "@agent/lib/orchestration/start";
import { tellPerson } from "./desk";
import type { RightsPerson } from "./desk";

const copy = () => controlPlane.copy.rights;

/**
 * Every recording kept for them, in every chat of theirs, gone from the store, and exactly the code
 * jobs the record links to one reached as a forget of the file reaches them (FGT3): how many folders
 * went, and how many could not (finding 67), so a refusal never reads as nothing kept, with the
 * jobs that stopped and whether what they made went.
 */
async function deleteKeptRecordings(person: RightsPerson) {
  const chats = await conversationsOfUser(db, person.userId);
  const held =
    (await legalHoldCovers(db, person.subject)) ||
    (await accountHeld(db, person.userId));
  const gone = await forgetKeptRecordings({
    conversationIds: chats.map(({ id }) => id),
    held,
    market: person.market,
    // A job still running with one of them stops, as work about a forgotten thing does (SF20).
    stopJobs: async (rootIds) => {
      const stopped = await cancelTasks(undefined, rootIds, "erased");
      return new Set(stopped.map(({ rootId }) => rootId)).size;
    },
  });
  return {
    deleted: gone.deleted,
    failed: gone.failed,
    stoppedJobs: gone.stoppedJobs,
    // Said only where it is so: outside a hold, and with every job's copies and words reached.
    madeWent: !held && gone.jobs > 0 && !gone.jobsIncomplete,
    jobsUnfinished: gone.jobsIncomplete,
  };
}

/** What the code work that used them came to, after the voice lines (FGT3): empty with none. */
function jobsLine(gone: {
  readonly stoppedJobs: number;
  readonly madeWent: boolean;
  readonly jobsUnfinished: boolean;
}) {
  return [
    ...(gone.stoppedJobs > 0 ? [copy().voiceJobsStopped] : []),
    ...(gone.madeWent ? [copy().voiceJobsCleared] : []),
    ...(gone.jobsUnfinished ? [copy().voiceJobsUnfinished] : []),
  ]
    .map((line) => ` ${line}`)
    .join("");
}

/** Whether their market keeps a recording at all, which only a code job is ever kept for. */
async function keptForCodeHere(person: RightsPerson) {
  const stack = productionComposition.stackFor(person.market);
  return keepsOriginalsHere(stack, {
    market: person.market,
    signal: AbortSignal.timeout(5000),
    correlationHash: person.subject,
  });
}

/** One of the three asks, answered in fixed words. */
export async function answerVoiceAsk(input: {
  readonly person: RightsPerson;
  readonly key: string;
  readonly ask: "voice_drop" | "voice_keep" | "voice_delete";
}) {
  const { person, key, ask } = input;
  let text: string;
  if (ask === "voice_keep") {
    await chooseVoiceAudio(db, { userId: person.userId, voiceAudio: "keep" });
    text = (await keptForCodeHere(person).catch(() => false))
      ? copy().voiceKeptAgain.replaceAll(
          "{{days}}",
          String(originalLimits.keepDays)
        )
      : copy().voiceNeverKeptHere;
  } else {
    if (ask === "voice_drop") {
      await chooseVoiceAudio(db, { userId: person.userId, voiceAudio: "drop" });
    }
    // A throw before anything could be listed is a failure of unknown size, never "none kept".
    const gone = await deleteKeptRecordings(person).catch((cause: unknown) => {
      logFailure("voice notes deleted", cause);
      return {
        deleted: 0,
        failed: -1,
        stoppedJobs: 0,
        madeWent: false,
        jobsUnfinished: false,
      };
    });
    const { deleted, failed } = gone;
    const counted = (template: string) =>
      template.replaceAll("{{count}}", String(deleted));
    text =
      failed !== 0
        ? copy().voiceDeleteFailed
        : ask === "voice_drop"
          ? deleted > 0
            ? counted(copy().voiceNotKeptDeleted)
            : copy().voiceNotKept
          : deleted > 0
            ? counted(copy().voiceDeleted)
            : copy().voiceNoneKept;
    // A job that used them is said only where it was (SF23), after the lines above.
    if (failed === 0) text = `${text}${jobsLine(gone)}`;
  }
  await tellPerson(person, `${key}:voice`, fillName(controlPlane, text));
}
