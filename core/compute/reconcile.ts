/**
 * The reaper's two-way reconciliation (HX64; review SR13, S-COST-5), pure: what the app says it
 * holds against what each runner says it runs, and what to do about every difference. A machine the
 * app has ended that a runner still has is destroyed; one past its deadline is destroyed whoever
 * holds it; one the app holds that no runner has any more is marked gone. A name the app has no
 * record of is left to its runner's own dead-man switch until its deadline: a destroy needs proof
 * that nobody wants the machine, and a missing record is not that proof. A claim still being made
 * gets a grace period, and a runner that did not answer is never read as having nothing.
 *
 * Only names and times reach here: never a path, a command or anything a machine holds.
 */

/** A machine the app claimed and has not seen end. */
export interface HeldMachine {
  readonly name: string;
  readonly claimedAt: number;
  readonly deadlineAt: number;
}

/** A machine as a runner lists it. */
export interface ListedMachine {
  readonly id: string;
  readonly name: string;
  readonly state: "running" | "paused" | "stopped";
  readonly createdAt: number;
  readonly deadlineAt: number;
}

export type ReapStep =
  | {
      readonly kind: "destroy";
      readonly id: string;
      readonly name: string;
      /** `orphan`: the app ended it and it is still there. `deadline`: past it and the margin. */
      readonly why: "orphan" | "deadline";
    }
  | {
      readonly kind: "ended";
      readonly name: string;
      /** `gone`: no runner has it any more. `deadline`: past it, with no runner to ask. */
      readonly why: "gone" | "deadline";
    };

/** A claimed machine's name, as the runner and the app both know it: a keyed hash. */
const namePattern = /^[0-9a-f]{32}$/u;

export function reconcileMachines(input: {
  readonly held: readonly HeldMachine[];
  /** Names the app has seen end lately, whose machines nobody wants any more. */
  readonly ended: ReadonlySet<string>;
  /** Undefined when the runner did not answer: then nothing is read as gone. */
  readonly listed: readonly ListedMachine[] | undefined;
  readonly now: number;
  /** A claim in flight may be on the runner before its row is written, or the other way round. */
  readonly graceMs: number;
  /** How far past its deadline a machine may run before the reaper ends it. */
  readonly marginMs: number;
}): readonly ReapStep[] {
  const { now, graceMs, marginMs } = input;
  const steps: ReapStep[] = [];
  const held = new Map(input.held.map((machine) => [machine.name, machine]));
  if (input.listed === undefined) {
    for (const machine of input.held) {
      if (now > machine.deadlineAt + marginMs) {
        steps.push({ kind: "ended", name: machine.name, why: "deadline" });
      }
    }
    return steps;
  }
  const listedNames = new Set<string>();
  for (const machine of input.listed) {
    // A warm machine has no claim yet, so it is the runner's own to keep or stop.
    if (!namePattern.test(machine.name)) continue;
    listedNames.add(machine.name);
    const owner = held.get(machine.name);
    const deadline = Math.min(
      machine.deadlineAt,
      owner?.deadlineAt ?? machine.deadlineAt
    );
    if (now > deadline + marginMs) {
      steps.push({
        kind: "destroy",
        id: machine.id,
        name: machine.name,
        why: "deadline",
      });
    } else if (
      !owner &&
      input.ended.has(machine.name) &&
      now - machine.createdAt > graceMs
    ) {
      steps.push({
        kind: "destroy",
        id: machine.id,
        name: machine.name,
        why: "orphan",
      });
    }
  }
  for (const machine of input.held) {
    if (listedNames.has(machine.name)) continue;
    if (now - machine.claimedAt > graceMs) {
      steps.push({ kind: "ended", name: machine.name, why: "gone" });
    }
  }
  return steps;
}
