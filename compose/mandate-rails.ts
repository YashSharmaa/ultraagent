/**
 * The payment providers behind PY's mandate payments port that round 2b added (builder PZ,
 * decisions PY2-1 to PY2-12), in one list for the composition and the doctor. Each adapter runs on
 * test hosts with test keys unless its live switch (`PAY_MANDATES_<NAME>_LIVE=on`) is set, and every
 * switch ships unset.
 *
 * `mandateRails` reaches a turn through `compose/pay-mandates.ts`; `mandateRailPorts` is not yet
 * used.
 */
import {
  adyenDefinition,
  adyenRail,
} from "@adapters/mandate-payments/adyen/definition";
import {
  azupayPaytoDefinition,
  azupayPaytoRail,
} from "@adapters/mandate-payments/azupay-payto/definition";
import {
  cashfreeReservePayDefinition,
  cashfreeReservePayRail,
} from "@adapters/mandate-payments/cashfree-reserve-pay/definition";
import {
  paytmDefinition,
  paytmRail,
} from "@adapters/mandate-payments/paytm/definition";
import {
  phonepeDefinition,
  phonepeRail,
} from "@adapters/mandate-payments/phonepe/definition";
import {
  squareDefinition,
  squareRail,
} from "@adapters/mandate-payments/square/definition";
import { railReadiness } from "@core/ports/mandate-rails";
import { actingDeps, actingMarked } from "./acting-calls";
import type { AdapterDeps, AdapterEnv } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";

/** By market, most used first: India, then Australia, then the US and the rest. */
const providers = [
  { rail: phonepeRail, definition: phonepeDefinition },
  { rail: paytmRail, definition: paytmDefinition },
  { rail: cashfreeReservePayRail, definition: cashfreeReservePayDefinition },
  { rail: azupayPaytoRail, definition: azupayPaytoDefinition },
  { rail: squareRail, definition: squareDefinition },
  { rail: adyenRail, definition: adyenDefinition },
] as const;

export const mandateRails = providers.map((each) => each.rail);

/** Each rail's own variables, by its id, for the live-key check (AGB-p6-p7-1). */
export const mandateRailEnv = providers.map(({ rail, definition }) => ({
  id: rail.id,
  names: [...definition.requiredEnv, ...definition.optionalEnv],
}));

/** What `pnpm ctl doctor` says for each: the variables still missing, by name only. */
export function mandateRailsDoctor(env: AdapterEnv) {
  return providers.map(({ rail, definition }) => {
    const availability = definition.availability(env);
    return railReadiness(
      rail,
      env,
      availability.available ? [] : availability.missingEnv
    );
  });
}

/**
 * The ports whose variables are all present, by provider id, each on test hosts unless its live
 * switch is on. A provider with a variable missing is left out, never built half-configured.
 */
export function mandateRailPorts(
  deps: AdapterDeps
): ReadonlyMap<string, MandatePaymentsPort> {
  const ready = new Set(
    mandateRailsDoctor(deps.env)
      .filter((each) => each.ready)
      .map((each) => each.id)
  );
  const ports = new Map<string, MandatePaymentsPort>();
  for (const { rail, definition } of providers) {
    // A charge, a refund or a mandate's start whose answer was lost may have gone (ONP9).
    if (ready.has(rail.id)) {
      ports.set(
        rail.id,
        actingMarked("mandate-payments", definition.create(actingDeps(deps)))
      );
    }
  }
  return ports;
}
