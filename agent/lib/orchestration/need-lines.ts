/**
 * What of a job's hand-back tells them of a health need they let us keep (decision SXR3I-93): their
 * kept health needs, read by the tag each was saved with as the worker was handed them, and the
 * decision layer's reading of which of the answer's lines tell them of one and which needs bear on
 * what they asked and go untold (`core/judge/need-lines.ts`). The lines are a worker's and a
 * composer's words, so they go through the screen first, as a background read that notes nothing on
 * a session (SCV1). The screen's read and the question each have a deadline of their own, the lead
 * readings' (`leadScreenMs`, then `leadQuestionMs` from when the question is asked).
 *
 * Everything here fails toward saying more: a screen that held or could not read the lines, a late
 * or failed question, or a registry that could not be read keeps every line and says every need.
 * Never throws.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import {
  mostNeedLines,
  needLinesRead,
  needLinesUnread,
  numberedLines,
} from "@core/judge/need-lines";
import type { NeedLinesReading } from "@core/judge/need-lines";
import { healthNeedsOf } from "@core/memory/needs";
import { memoryEntries, memoryToday } from "@core/rights/memory";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { passedBackgroundRead } from "../messaging/screen";
import { logFailure } from "../messaging/trace";
import { pageZoneOf } from "../pages/zone";
import { turnPrompts } from "../registry/turn";
import { leadQuestionMs, leadScreenMs } from "./lead-readings";

/**
 * Their kept health needs as the hand-back reads them now, newest first (`healthNeedsOf`): none
 * where none is kept. Undefined where their memory could not be read, so the caller keeps what
 * could not be confirmed of their ask in the message, as a need's would be.
 */
export async function keptHealthNeeds(
  root: TaskRow,
  now = Date.now()
): Promise<readonly string[] | undefined> {
  try {
    const [zone, documents] = await Promise.all([
      pageZoneOf(root.conversationId),
      memoryOfWorkspace(
        db,
        accessScopeForUser(`better-auth:${root.userId}`).workspaceId
      ),
    ]);
    return healthNeedsOf(
      documents.flatMap((content) => memoryEntries(content)),
      memoryToday(now, zone)
    );
  } catch (cause) {
    logFailure("hand-back needs", cause);
    return undefined;
  }
}

/** A call's market, deadline and correlation, its deadline running from now. */
function ctlOf(root: TaskRow, ms: number, artifactSet?: string) {
  return {
    market: root.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId, artifactSet },
  };
}

/**
 * Which of `lines` tell them of one of `needs`, and which of `needs` to say in fixed words, by place.
 * Only the first `mostNeedLines` lines are asked about, in their order; the caller lists what is
 * likeliest to tell of a need first.
 */
export async function needLinesReading(
  root: TaskRow,
  request: string,
  needs: readonly string[],
  lines: readonly string[]
): Promise<NeedLinesReading> {
  const asked = lines.slice(0, mostNeedLines);
  try {
    const stack = productionComposition.stackFor(root.market);
    const screened = await passedBackgroundRead(
      stack.contentScreen,
      numberedLines(asked),
      "tool_result",
      ctlOf(root, leadScreenMs)
    );
    if (screened === undefined) {
      return needLinesUnread(asked.length, needs.length);
    }
    // Worded by the prompt registry as this job reads it now: a registry this process could not
    // read is a failure, and every line stays.
    const prompts = await turnPrompts({ market: root.market });
    // Its deadline starts here, once the read is in.
    return await needLinesRead(
      stack.llm,
      ctlOf(root, leadQuestionMs, prompts.set),
      prompts,
      {
        request,
        channel: channelIdSchema.safeParse(root.channel).data,
        needs,
        lines: screened,
        count: asked.length,
      }
    );
  } catch (cause) {
    logFailure("hand-back need lines", cause);
    return needLinesUnread(asked.length, needs.length);
  }
}
