/**
 * The prompt registry as a turn reads it (design 4): one view for every call on the turn, pinned by
 * its key the first time anything on it asks, so no call in a turn mixes versions, and its version
 * set labels the turn's model calls, spans and cost rows. A task's worker has no turn of its own,
 * so its calls pin one view by the task instead (decision PRG87). Work with neither reads the
 * current view. A process that has never read the registry throws here, and the caller falls back
 * as it does on any failure of its own.
 */
import { productionComposition } from "@compose/production";

export function turnPrompts(turn: {
  readonly turnKey?: string | undefined;
  /** The task a worker's call is for, where it has no turn: one view for the whole task. */
  readonly taskId?: string | undefined;
  readonly market: string;
  readonly population?: string | undefined;
}) {
  const pinnedBy =
    turn.turnKey ??
    (turn.taskId === undefined ? undefined : `task:${turn.taskId}`);
  return productionComposition.prompts.forTurn(pinnedBy, {
    market: turn.market,
    population: turn.population,
  });
}
