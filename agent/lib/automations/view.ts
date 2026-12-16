/**
 * An automation errand's view (decisions ER1 and AT7), read from its own row every time, for the one
 * read the door, the note, the tools and the board share (`errandsOf`). Pure apart from its types.
 */
import type { ErrandState, ErrandView } from "@core/errands/model";
import { moneyShown } from "@core/automations/words";
import type { Automation } from "@db/services/automations";
import type { ErrandRow } from "@db/services/errands";

function stateOf(automation: Automation): ErrandState {
  switch (automation.status) {
    case "active":
      return automation.spec.kind === "standing" &&
        automation.spec.trigger.kind === "place"
        ? "watching"
        : "scheduled";
    case "paused":
      return "paused";
    case "done":
    case "expired":
      return "done";
    case "failed":
      return "failed";
    default:
      return "cancelled";
  }
}

/** An automation errand's view, from its row; one whose row is gone has ended as its errand says. */
export function automationErrandView(input: {
  readonly base: Pick<
    ErrandView,
    "id" | "handle" | "kind" | "label" | "createdAt" | "sourceId"
  >;
  readonly errand: ErrandRow;
  readonly automation: Automation | undefined;
  readonly now: number;
}): ErrandView {
  const { automation, errand, base } = input;
  if (!automation) {
    const state: ErrandState = errand.outcome ?? "cancelled";
    return { ...base, state, endedAt: errand.endedAt?.getTime() ?? input.now };
  }
  const state = stateOf(automation);
  const ended = state === "done" || state === "failed" || state === "cancelled";
  return {
    ...base,
    state,
    nextAt: automation.nextRunAt?.getTime(),
    lastValue:
      automation.state.lastMinor === undefined ||
      automation.state.currency === undefined
        ? undefined
        : moneyShown(automation.state.lastMinor, automation.state.currency),
    endedAt: ended
      ? (errand.endedAt?.getTime() ?? automation.updatedAt.getTime())
      : undefined,
  };
}
