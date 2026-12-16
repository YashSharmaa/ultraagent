/**
 * A child never holds what its parent does not. A declared subagent inherits nothing from the
 * framework, and it does not check this for us, so a worker's grant is worked out here and the
 * composition root takes the rest off the wire on every call.
 */
import { finishTaskTool } from "./kinds";

export function grantTools(input: {
  /** What its kind may hold. */
  readonly wanted: readonly string[];
  /** The market and the coordinator's standing, asked per tool. */
  readonly offered: (tool: string) => boolean;
  /** The parent task's own grant, when a worker has a parent. A coordinator has none. */
  readonly parent?: readonly string[] | undefined;
}) {
  const parent = input.parent ? new Set(input.parent) : undefined;
  return input.wanted.filter(
    (tool) =>
      // Ending itself is not a power, and a worker with no way to finish would run to its limit.
      tool === finishTaskTool ||
      ((parent === undefined || parent.has(tool)) && input.offered(tool))
  );
}

/** Taint only flows towards the one who hears about it: a child's reading stays on its parent. */
export function taintAfter(input: {
  readonly parent: boolean;
  readonly children: readonly boolean[];
}) {
  return input.parent || input.children.some(Boolean);
}
