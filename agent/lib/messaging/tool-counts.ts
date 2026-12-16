/**
 * What one person-facing turn's model calls did with tools, gathered for its row as it settles
 * (TOOL-TURN-COUNTS, decision CS5): the tools its calls let the model call, by our own names, how
 * many model calls it made and whether that went past its cap, the calls the gate refused for a
 * tool the turn does not hold, whether a reply was run again with tools on, and each result the
 * bound parked, by its size (decision BY1). A call its stream named badly is counted on the turn's
 * row as it happens (`countTurnToolFault`), not here.
 *
 * Counted in this process, as the turn's cap is (`turn-steps.ts`): a turn that moves to another
 * replica midway is counted from there on, which is a stated limit. Names never leave this module
 * except as the families the row keeps as a mask.
 */
import type { ModelObservation } from "@core/ports/llm";

/** Enough for every turn in flight on one process, and old ones fall off first. */
const remembered = 5000;

interface Gathered {
  readonly offered: Set<string>;
  modelCalls: number;
  notGranted: number;
  capHit: boolean;
  rerunWithTools: boolean;
  /** Each parked result's size, by its call, so a result cut again on a later call counts once. */
  readonly parked: Map<string, number>;
}

const turns = new Map<string, Gathered>();

function gatheredFor(turnKey: string) {
  const entry = turns.get(turnKey) ?? {
    offered: new Set<string>(),
    modelCalls: 0,
    notGranted: 0,
    capHit: false,
    rerunWithTools: false,
    parked: new Map<string, number>(),
  };
  turns.delete(turnKey);
  turns.set(turnKey, entry);
  if (turns.size > remembered) {
    const [oldest] = turns.keys();
    if (oldest !== undefined) turns.delete(oldest);
  }
  return entry;
}

/** The framework asked for a model on this turn, past its cap or not. */
export function noteTurnModelCall(turnKey: string, pastCap: boolean) {
  const entry = gatheredFor(turnKey);
  entry.modelCalls += 1;
  if (pastCap) entry.capHit = true;
}

/** What a model call said of itself that the turn's row keeps. Anything else is not read. */
export function noteTurnObservation(
  turnKey: string,
  observation: ModelObservation
) {
  switch (observation.type) {
    case "finished":
      for (const name of observation.toolsOffered ?? []) {
        gatheredFor(turnKey).offered.add(name);
      }
      return;
    case "tool_not_granted":
      gatheredFor(turnKey).notGranted += 1;
      return;
    case "rerun_with_tools":
      gatheredFor(turnKey).rerunWithTools = true;
      return;
    default:
  }
}

/**
 * The results the bound cut on one of this turn's calls, by call and size (`withToolResultsBounded`).
 * Only a size is kept, never what the result said.
 */
export function noteTurnParked(
  turnKey: string,
  results: readonly { readonly id: string; readonly chars: number }[]
) {
  if (results.length === 0) return;
  const { parked } = gatheredFor(turnKey);
  for (const { id, chars } of results) {
    parked.set(id, Math.max(chars, parked.get(id) ?? 0));
  }
}

/** What this turn gathered, once, as it settles. Nothing is kept after. */
export function takeTurnToolCounts(turnKey: string) {
  const entry = turns.get(turnKey);
  turns.delete(turnKey);
  return entry
    ? {
        offered: [...entry.offered],
        modelCalls: entry.modelCalls,
        notGranted: entry.notGranted,
        capHit: entry.capHit,
        rerunWithTools: entry.rerunWithTools,
        parkedSizes: [...entry.parked.values()],
      }
    : undefined;
}
