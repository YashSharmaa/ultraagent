/**
 * An automation is an errand with its own #n (decisions ER1 and AT7): "status" lists it, the board
 * shows it, and "pause #4", its board button or a model's `errand_control` pause, resume or end it
 * through its own row, as a watch's are ended through its monitor. Its state is read from the
 * automation every time; the errand row adds only the handle and how it ended.
 */
import type { ErrandView } from "@core/errands/model";
import { errandLine } from "@core/errands/words";
import type { ErrandCopy } from "@core/errands/copy";
import { nextRunOf } from "@core/automations/timing";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { setAutomationStatus } from "@db/services/automations";
import { markErrandEnded, noteErrandEvent } from "@db/services/errands";
import { refreshAutomationCardSoon } from "./card";

/** Pause, resume or end one by its #n, through its own row, in fixed words. */
export async function controlAutomationErrand(input: {
  readonly errand: ErrandView;
  readonly action: "pause" | "resume" | "cancel";
  readonly conversationId: string;
  readonly copy: ErrandCopy;
  readonly now: number;
}) {
  const { errand, copy, now } = input;
  const said = (template: string) => errandLine(template, errand, {});
  if (input.action === "pause" && errand.state === "paused") {
    return {
      done: false as const,
      line: said(copy.alreadyPaused),
      reason: "already_paused" as const,
    };
  }
  if (input.action === "resume" && errand.state !== "paused") {
    return {
      done: false as const,
      line: said(copy.notPaused),
      reason: "not_paused" as const,
    };
  }
  const changed = await setAutomationStatus(db, {
    id: errand.sourceId,
    conversationId: input.conversationId,
    status:
      input.action === "cancel"
        ? "deleted"
        : input.action === "pause"
          ? "paused"
          : "active",
    from: input.action === "resume" ? ["paused"] : undefined,
    now,
  });
  if (!changed)
    return {
      done: false as const,
      line: said(copy.ended),
      reason: "ended" as const,
    };
  if (input.action === "resume" && changed.spec.kind === "standing") {
    const row = await readConversationForProactive(db, input.conversationId);
    const zone = (row && personZone(row, now).zone) ?? "UTC";
    // Back on, it runs at its next time from now, never at one that went by while it was paused.
    await setAutomationStatus(db, {
      id: changed.id,
      conversationId: input.conversationId,
      status: "active",
      from: ["active"],
      nextRunAt: nextRunOf({
        spec: changed.spec,
        state: changed.state,
        zone,
        now,
        expiresAt: changed.expiresAt.getTime(),
      }),
      now,
    });
  }
  refreshAutomationCardSoon(changed.id);
  if (input.action === "cancel") {
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    return { done: true as const, line: said(copy.cancelled) };
  }
  await noteErrandEvent(db, {
    conversationId: input.conversationId,
    errandId: errand.id,
    code: input.action === "pause" ? "paused" : "resumed",
    now,
  });
  return {
    done: true as const,
    line: said(input.action === "pause" ? copy.paused : copy.resumed),
  };
}
