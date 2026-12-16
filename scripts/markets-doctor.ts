/**
 * `pnpm markets:doctor`: what each of round 2b's providers still needs before it serves (decision
 * MKI7; requests RS-7, FD-5, GR-10, ODC-5, RD-7, AP-7, PU-5, PZ-7 and TL-2). Per market chain, each
 * keyed adapter's missing variables; then each builder's own gap reader: reservations, food,
 * appointments, purchase follow-ups, processors under a mandate and telephony. It reads only
 * whether each name is set, never a value, and sends nothing.
 *
 *   pnpm markets:doctor [--market us]
 */
import { parseArgs } from "node:util";
import { afterSaleDoctor } from "../compose/after-sale.ts";
import { callDeskFor } from "../compose/calls.ts";
import { mandateRails, mandateRailsDoctor } from "../compose/mandate-rails.ts";
import { withPaymentSwitches } from "../compose/pay-mandates.ts";
import { adapterRegistry } from "../compose/registry.ts";
import controlPlane from "../config/control-plane.ts";
import { appointmentDoctor } from "../core/appointments/providers.ts";
import { reservationCoverageGaps } from "../core/bookings/coverage.ts";
import { foodRouteGaps } from "../core/bookings/food-sites/providers.ts";
import { marketTelephonyProviders } from "../core/ports/telephony-markets.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const { values } = parseArgs({
  options: { market: { type: "string", default: "us" } },
});
const marketId = values.market;
const market = Object.entries(controlPlane.markets).find(
  ([id]) => id === marketId
)?.[1];

const environment = processEnvironment();
const isSet = (name: string) => (environment[name] ?? "").trim() !== "";
/** Names only: each set variable stands for itself, so nothing printed can carry a value. */
const names: Record<string, string> = Object.fromEntries(
  Object.keys(environment)
    .filter(isSet)
    .map((name) => [name, "set"])
);

const ports = [
  "reservations",
  "tickets",
  "rides",
  "ride-orders",
  "food",
  "groceries",
  "appointments",
  "parcels",
  "store-orders",
  "mandate-payments",
  "telephony",
] as const;

const say = (line: string) => process.stdout.write(`${line}\n`);

say(`Market ${marketId}: each chain, best first`);
for (const port of ports) {
  const chain =
    market?.overrides[port] ??
    controlPlane.stacks["openai-direct"]?.[port] ??
    [];
  say(`  ${port}: ${chain.length === 0 ? "(empty: nothing serves)" : ""}`);
  for (const id of chain) {
    const definition = adapterRegistry.find((one) => one.id === id);
    const availability = definition?.availability(names);
    const missing =
      availability === undefined || availability.available
        ? []
        : availability.missingEnv;
    say(
      `    ${missing.length === 0 ? "ready" : "needs"}  ${id}${missing.length === 0 ? "" : `: ${missing.join(", ")}`}`
    );
  }
}

say("\nReservations beyond round two's (RS)");
for (const gap of reservationCoverageGaps(new Set(Object.keys(names)))) {
  say(`  ${gap.provider} (${gap.route}): ${gap.missing.join("; ")}`);
}

say("\nFood delivery (FD), each provider's best route");
for (const gap of foodRouteGaps(names)) {
  say(
    `  ${gap.provider} (${gap.route}): ${gap.missing.length === 0 ? "ready" : gap.missing.join("; ")}`
  );
}

say("\nAppointments (AP)");
for (const row of appointmentDoctor(names)) {
  say(
    `  ${row.id} (${row.best})${row.missing.length === 0 ? "" : `: ${row.missing.join(", ")}`}`
  );
  if (row.todo !== undefined) say(`      ${row.todo}`);
}

say("\nPurchase follow-ups (PU)");
const afterSale = afterSaleDoctor(names);
for (const row of afterSale.adapters) {
  say(
    `  ${row.adapter}: ${row.needs.length === 0 ? `on in ${row.onIn.join(", ")}` : row.needs.join("; ")}`
  );
}
for (const store of afterSale.stores) {
  say(`  ${store.store}: ${store.needs.join("; ")}`);
}

say("\nProcessors under a mandate (PZ)");
// Live switches come from config/settings.ts alone, never the environment (PM8; finding 19).
const switched = withPaymentSwitches((name) => names[name]);
const railEnv = Object.fromEntries(
  [
    ...Object.keys(names),
    ...mandateRails.map((rail) => rail.liveSwitch),
  ].flatMap((name) => {
    const value = switched(name);
    return value === undefined ? [] : [[name, value] as const];
  })
);
for (const rail of mandateRailsDoctor(railEnv)) {
  say(
    `  ${rail.id}: ${rail.ready ? "ready (sandbox unless its live switch is on)" : rail.missing.join(", ")}`
  );
}

say("\nTelephony (TL), each with the call agent");
for (const provider of marketTelephonyProviders) {
  const desk = callDeskFor({
    provider,
    readEnv: (name) => names[name],
    fetch: () => Promise.reject(new Error("The doctor sends nothing.")),
    now: () => 0,
    newRef: () => "doctor",
    // The doctor places no call, so it words none (registry batch 6, PRG190).
    prompts: () => Promise.reject(new Error("The doctor places no call.")),
  });
  say(
    `  ${provider}: ${desk.available ? "ready" : desk.missingEnv.join(", ")}`
  );
}
