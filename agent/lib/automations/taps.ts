/**
 * A tap under an automation's card, a run's next step or the weekly recap (decisions AT6, AT4 and
 * AT12), read with no model, from the person the automation is theirs: [Run now] runs it once now
 * and answers where they tapped; [Pause] and [Resume]; [Edit] asks what to change, and their next
 * message goes on to the turn with the automation in its note; [Delete] asks once, and [Yes, delete]
 * ends it. Under a run's next step, [Add it] makes exactly the event it showed. Under the recap, a
 * button undoes exactly what it names. Anything that is not one of these keys is left for the next
 * reader, and a provider's retry of the same tap does it once.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import type { ButtonRows, ChannelEvent } from "@core/ports/channel";
import {
  deleteButtons,
  readAutomationKey,
  readCommitStepKey,
} from "@core/automations/keys";
import { automationLimits } from "@core/automations/model";
import { nextRunOf } from "@core/automations/timing";
import { fill, momentShown } from "@core/automations/words";
import { readRecapUndoKey } from "@core/living/recap";
import type { OpenOffer } from "@core/turn/offer";
import { fillName } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  automationByShortId,
  claimAutomationNow,
  runByShortId,
  setAutomationStatus,
} from "@db/services/automations";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import { boardSoon, provenOwnerOf } from "../messaging/board";
import { sendOwed } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import {
  draftOfCard,
  keepOfferFor,
  keyboardOn,
  keyboardRows,
  offerButtonsOf,
} from "../errands/offers";
import { refreshAutomationCardSoon } from "./card";
import { answerRunStep } from "./commit";
import { undoFromRecap } from "./recap";
import { runClaimed } from "./run";
import { automationCopyOf, automationsOn } from "./switch";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** Whether a tap is one of ours, before anything is read. */
function isOurs(value: string) {
  return (
    readAutomationKey(value) !== undefined ||
    readCommitStepKey(value) !== undefined ||
    readRecapUndoKey(value) !== undefined
  );
}

export async function passAutomationTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  if (!isOurs(event.optionId)) return "not_ours";
  const owner = await provenOwnerOf(door, event);
  if (!owner) return "not_ours";
  const channel = event.conversation.channel;
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  let sent = 0;
  const say = async (text: string, buttons?: ButtonRows, key?: string) => {
    sent += 1;
    const body = fillName(plane, text);
    const outcome = await sendOwed({
      conversationId: owner.conversationId,
      conversation: event.conversation,
      market: owner.market,
      subjectHash: owner.subjectHash,
      key: key ?? `automation-tap:${event.eventId}:${String(sent)}`,
      body,
      bubbles: [body],
      // Its buttons only under the words they answer (LQC11).
      buttons: keyboardRows(
        buttons,
        keyboardOn({ bubbles: [body], hints: [plane.copy.overflowHint] }).rides
      ),
    });
    return outcome === "landed";
  };
  try {
    const step = readCommitStepKey(event.optionId);
    if (step) {
      // A kill reaches the next tap (AT1): a run's next step writes nothing while they are off.
      if (!automationsOn(plane, owner.market)) {
        await say(copy.gone);
        return "handled";
      }
      const run = await runByShortId(db, {
        conversationId: owner.conversationId,
        short: step.run,
      });
      await say(
        run
          ? await answerRunStep({
              run,
              yes: step.yes,
              subject: owner.subjectHash,
              channel,
            })
          : copy.gone
      );
      return "handled";
    }
    const undo = readRecapUndoKey(event.optionId);
    if (undo) {
      await say(
        await undoFromRecap({
          kind: undo.kind,
          short: undo.id,
          conversationId: owner.conversationId,
          userId: owner.userId,
          subject: owner.subjectHash,
          channel,
          copy,
        })
      );
      boardSoon(owner.conversationId);
      return "handled";
    }
    const key = readAutomationKey(event.optionId);
    if (!key) return "handled";
    const automation = await automationByShortId(db, {
      conversationId: owner.conversationId,
      short: key.automation,
    });
    if (
      !automation ||
      (automation.status !== "active" && automation.status !== "paused")
    ) {
      await say(copy.gone);
      return "handled";
    }
    const now = Date.now();
    const row = await readConversationForProactive(db, owner.conversationId);
    const zone = (row && personZone(row, now).zone) ?? "UTC";
    switch (key.tap) {
      case "run": {
        const last = automation.state.ranNowAt;
        if (last !== undefined && now - last < automationLimits.runNowGapMs) {
          await say(copy.ranNowTooSoon);
          break;
        }
        const claim = await claimAutomationNow(db, {
          id: automation.id,
          now,
          leaseMs: automationLimits.leaseMs,
          evenPaused: true,
        });
        if (!claim?.automation) {
          await say(copy.ranNowTooSoon);
          break;
        }
        await say(fill(copy.ranNow, { label: automation.label }));
        await runClaimed({
          claim: {
            automation: {
              ...claim.automation,
              state: { ...claim.automation.state, ranNowAt: now },
            },
            token: claim.token,
          },
          trigger: "manual",
          now,
          answer: async (answer) => {
            const offer = answer.offer;
            const kept =
              offer === undefined
                ? undefined
                : await keepRunOffer({
                    conversationId: owner.conversationId,
                    offer,
                    line: answer.text,
                    errandId: answer.errandId,
                    key: answer.key,
                  });
            return say(
              answer.text,
              answer.buttons ??
                (kept
                  ? offerButtonsOf(kept, {
                      buttonPick: plane.copy.tasks.buttonPick,
                      buttonYes: plane.copy.errands.buttonYes,
                      buttonNo: plane.copy.errands.buttonNo,
                    })
                  : undefined),
              answer.key
            );
          },
        });
        break;
      }
      case "pause": {
        const paused = await setAutomationStatus(db, {
          id: automation.id,
          conversationId: owner.conversationId,
          status: "paused",
          from: ["active"],
          now,
        });
        await say(
          paused ? fill(copy.paused, { label: automation.label }) : copy.gone
        );
        break;
      }
      case "resume": {
        const spec = automation.spec;
        const nextRunAt =
          spec.kind === "standing"
            ? nextRunOf({
                spec,
                state: automation.state,
                zone,
                now,
                expiresAt: automation.expiresAt.getTime(),
              })
            : automation.nextRunAt?.getTime();
        const resumed = await setAutomationStatus(db, {
          id: automation.id,
          conversationId: owner.conversationId,
          status: "active",
          from: ["paused"],
          nextRunAt,
          now,
        });
        await say(
          resumed
            ? fill(copy.resumed, {
                label: automation.label,
                when:
                  nextRunAt === undefined
                    ? "soon"
                    : momentShown(nextRunAt, zone),
              })
            : copy.gone
        );
        break;
      }
      case "edit":
        // Named, so the turn their answer starts knows which one (its #n is in the errands note).
        await say(fill(copy.editAsk, { label: automation.label }));
        break;
      case "delete":
        await say(
          fill(copy.deleteAsk, { label: automation.label }),
          deleteButtons(automation.id, copy)
        );
        break;
      case "delete_yes": {
        const deleted = await setAutomationStatus(db, {
          id: automation.id,
          conversationId: owner.conversationId,
          status: "deleted",
          now,
        });
        await say(
          deleted ? fill(copy.deleted, { label: automation.label }) : copy.gone
        );
        break;
      }
      case "delete_no":
        await say(fill(copy.kept, { label: automation.label }));
        break;
    }
    refreshAutomationCardSoon(automation.id);
    boardSoon(owner.conversationId);
  } catch (cause) {
    logFailure("automation tap", cause);
    await say(copy.gone).catch(() => false);
  }
  return "handled";
}

/** A [Run now]'s offer, kept as a row beside its answer, so its picks' taps run it in code (ER6). */
async function keepRunOffer(input: {
  readonly conversationId: string;
  readonly offer: OpenOffer;
  readonly line: string;
  readonly errandId?: string | undefined;
  readonly key: string;
}) {
  return keepOfferFor({
    conversationId: input.conversationId,
    draft: draftOfCard(input.offer, {
      source: "automation",
      line: input.line,
      errandId: input.errandId,
    }),
    messageKey: input.key,
  });
}
