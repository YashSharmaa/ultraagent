/**
 * Whether a gate's answer means a tool is offered, read the way the gate itself holds it (decision
 * A2B10): an allow is, and a `require_approval` is only for an irreversible tool, which asks for
 * itself. The gate refuses a reversible tool under a rule tightened to ask, so neither the
 * abilities note, the app's help, nor a worker's tool list may offer one there.
 */
import type { Decision, EffectClass } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";

export function gateOffers(
  outcome: Decision["outcome"],
  effectClass: EffectClass
) {
  return (
    outcome === "allow" ||
    (outcome === "require_approval" && effectClass === "irreversible")
  );
}

/**
 * The one way the abilities note, the app's help and the tone eval read whether a tool is offered:
 * the gate asked as for a reversible use, and read by `gateOffers` (tools-1). A caller that wrote
 * its own `outcome !== "deny"` here would offer what the gate then refuses.
 */
export function offeredByTheGate(
  stack: {
    readonly authorize: (
      input: { readonly tool: string; readonly effectClass: EffectClass },
      ctl: Ctl
    ) => Promise<Pick<Decision, "outcome">>;
  },
  ctl: Ctl
) {
  return (tool: string) =>
    stack
      .authorize({ tool, effectClass: "reversible" }, ctl)
      .then(({ outcome }) => gateOffers(outcome, "reversible"));
}
