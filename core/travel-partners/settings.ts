/**
 * The travel desk's switches, read from `config/settings.ts` (travel). Off unless every switch on the
 * way says on, and live only where the partner's own `live` switch says so (decision TV2-2). Pure.
 */
import { z } from "zod";
import type { PartnerId, PartnerMode } from "../ports/travel-partner";

const partnerSwitch = z.strictObject({
  enabled: z.boolean(),
  live: z.boolean(),
});

export const travelPartnersSchema = z.strictObject({
  enabled: z.boolean(),
  partners: z.strictObject({
    "duffel-orders": partnerSwitch,
    amadeus: partnerSwitch,
    "expedia-rapid": partnerSwitch,
    "booking-demand": partnerSwitch,
  }),
  payFromBalance: z.boolean(),
  yesMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  holdMarginMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60),
});

export type TravelPartnerSettings = z.infer<typeof travelPartnersSchema>;

/**
 * Whether a partner may serve at all, and in which mode. A partner whose adapter runs live while
 * its `live` switch is off is refused, whatever its key.
 */
export function partnerAllowed(
  settings: TravelPartnerSettings,
  partner: PartnerId,
  mode: PartnerMode
):
  | { readonly allowed: true }
  | { readonly allowed: false; readonly why: string } {
  if (!settings.enabled) return { allowed: false, why: "desk_off" };
  const own = settings.partners[partner];
  if (!own.enabled) return { allowed: false, why: "partner_off" };
  if (mode === "live" && !own.live) return { allowed: false, why: "live_off" };
  return { allowed: true };
}
