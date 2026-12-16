/**
 * The prompt registry's view for one model call, from the call's own control: its market, and the
 * turn and population its trace carries, so a call on a turn reads that turn's pinned view and work
 * with no turn reads the current one (registry batch 2, PRG43).
 *
 * Where the registry cannot be read (a process that has not read it yet, or rows that will not
 * read), the call gets the deployed seeds (PRG47). Every kill the registry knows sends an artifact
 * back to its seed, so the seed is what any kill would serve, never words less reviewed, and it is
 * byte for byte the literal each of these calls carried before batch 2 moved it: the call goes on
 * as it did. The failure is logged; nothing a row says is served until the registry reads again.
 */
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { Ctl } from "@core/ports/common";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "./turn";

/** The view for work on a turn, a task's worker, or with neither, in a market. */
export async function promptsFor(where: {
  readonly market: string;
  readonly turnKey?: string | undefined;
  /** A task's worker, whose calls pin one view by the task (PRG87). */
  readonly taskId?: string | undefined;
  readonly population?: string | undefined;
}): Promise<RegistryView> {
  try {
    return await turnPrompts(where);
  } catch (cause) {
    logFailure("prompt registry", cause);
    return deployedPromptsView();
  }
}

/**
 * The deployed seeds, as the registry's own cached source makes them (PRG90), imported only here:
 * the composition root's module graph is the whole stack's, which no call that reads the registry
 * should load for a fallback it may never need.
 */
export async function deployedPromptsView(): Promise<RegistryView> {
  const { deployedPrompts } = await import("@compose/stack");
  return deployedPrompts;
}

/** The view for one call, by its control. */
export function callPrompts(ctl: Pick<Ctl, "market" | "trace">) {
  return promptsFor({
    market: ctl.market,
    turnKey: ctl.trace?.turnKey,
    population: ctl.trace?.population,
  });
}
