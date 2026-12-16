/**
 * The shape of the payments-under-a-mandate settings. The values live in `config/settings.ts` (payments),
 * and every switch there ships off (decision PM10): the desk itself, and each provider's live mode.
 * A provider whose live switch is off takes only its documented test-mode keys and hosts.
 */
import { z } from "zod";

const countrySchema = z.string().regex(/^[A-Z]{2}$/u);

export const payMandatesConfigSchema = z.strictObject({
  /** The whole desk. Off: no mandate is set, nothing is paid, and the agent says so. */
  enabled: z.boolean(),
  /** Per provider adapter id. Off means test mode only; on needs the founders and a reviewed deploy. */
  live: z.record(z.string(), z.boolean()),
  /** Which providers to offer for saving a method, by country, first choice first. */
  providersByCountry: z.record(countrySchema, z.array(z.string()).min(1)),
  /** Where a country has no line of its own. */
  fallbackProviders: z.array(z.string()).min(1),
  /**
   * India: RBI's limit for a recurring e-mandate debit without the payer's own authentication
   * (AFA), in paise. A debit above it needs them every time, so the agent asks.
   */
  indiaAfaFreeLimitMinor: z.number().int().positive(),
  /** How long a "yes" to a payment outside every mandate stays good for. */
  yesValidMinutes: z.number().int().positive().max(60),
});
export type PayMandatesConfig = z.infer<typeof payMandatesConfigSchema>;
