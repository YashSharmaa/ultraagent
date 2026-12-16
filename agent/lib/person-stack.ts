/**
 * The one way protocol code builds the stack and `ctl` for a person's call where no turn of theirs
 * is running: a door of the agent protocols (the MCP sign-in, a bearer token's caller, an A2A
 * handle's owner) and an app's errand as its run goes. At `internal` and `beta` the gate opens only
 * to a call that carries the person's subject (FD2, CBT1), so every `ctl` made here carries it and
 * a call can never go as nobody (AGB-gate-5). `personsTurnStack` in `turn-stack.ts` is the same for
 * a person's own turn, and `tests/source/protocol-subject-calls.test.ts` fails on protocol code
 * that builds a stack or a `ctl` any other way.
 */
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** How long the gate's own answer to "is this person served here" may take. */
const servesMs = 3000;

/**
 * Whether the gate serves the person a stack was built for, for one feature, by its own answer as
 * them: status, toggle, rules, data policy, and their subject at `internal` and `beta`. A gate that
 * cannot answer serves nobody. Asked before a screen, since a refused screen reads as one that is
 * off and hands words on unread.
 */
export function servesWith(stack: Stack, ctl: (signal: AbortSignal) => Ctl) {
  return (feature: string) =>
    stack
      .authorize({ features: [feature] }, ctl(AbortSignal.timeout(servesMs)))
      .then(
        (decision) => decision.outcome === "allow",
        () => false
      );
}

/** Who a person-scoped call is for where no turn of theirs is running. */
interface CallPerson {
  readonly market: string;
  /** Their keyed subject hash, as the gate reads who is asking. Never a number or an id in clear. */
  readonly subject: string;
}

/** Their market's gated stack, a `ctl` that always carries their subject, and `serves`. */
export function personStack(person: CallPerson) {
  if (person.subject.trim() === "") {
    throw new Error("A person's call needs their subject.");
  }
  // Never as the deployment: the person's own standing decides each call.
  const stack = productionComposition.stackFor(person.market);
  const ctl = (signal: AbortSignal): Ctl => ({
    market: person.market,
    signal,
    correlationHash: person.subject,
  });
  return { stack, ctl, serves: servesWith(stack, ctl) };
}
