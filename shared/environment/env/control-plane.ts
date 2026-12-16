import { z } from "zod";

const productionSchema = z.enum(["development", "production", "test"]);

/**
 * Reads the environment for the control plane, one variable at a time. It does
 * not load shared/environment/env.ts, because `pnpm ctl doctor` must run with no
 * application secrets set, as it does in CI.
 *
 * Unlike the rest of the app it reads on demand: compose hands an adapter only
 * the variables that adapter declared, so names are not known here.
 */
export function readEnvironmentVariable(name: string) {
  const value = process.env[name];
  return value === undefined || value.trim() === "" ? undefined : value;
}

/**
 * Fails closed: an unset or unknown NODE_ENV counts as production. A built server keeps
 * NODE_ENV dynamic, so one variable set by mistake would otherwise open the dev market.
 */
export function isProductionEnvironment() {
  const parsed = productionSchema.safeParse(process.env.NODE_ENV);
  return !parsed.success || parsed.data === "production";
}
