/**
 * Each travel partner's live switch, handed to its adapter from `config/settings.ts` (travel) alone
 * and never from the environment, as `withPaymentSwitches` does for the processors (PM8; cold audit
 * 91, decision A2D5). An adapter never reads the settings file (the layer law), so it declares its
 * switch as an optional variable, and the composition root answers that one name from the settings.
 * The travel desk checks the same switch again before it asks (`partnerAllowed`).
 */
import { travelPartners } from "@config/settings";
import { travelPartnersSchema } from "@core/travel-partners/settings";

/** A travel partner's live switch variable, by its adapter id: `TRAVEL_DUFFEL_ORDERS_LIVE`. */
export function travelLiveSwitch(id: string) {
  return `TRAVEL_${id.toUpperCase().replaceAll("-", "_")}_LIVE`;
}

/**
 * The environment as an adapter sees it, with each travel partner's live switch read from the
 * settings file alone: a name shaped like one is never passed through from the environment, and is
 * `on` only where that partner's `live` says so. Every other name reads as it is.
 */
export function withTravelSwitches(
  read: (name: string) => string | undefined
): (name: string) => string | undefined {
  return (name) => {
    if (!/^TRAVEL_[A-Z_]+_LIVE$/u.test(name)) return read(name);
    const { partners } = travelPartnersSchema.parse(travelPartners);
    const own = Object.entries(partners).find(
      ([id]) => travelLiveSwitch(id) === name
    );
    return own?.[1].live === true ? "on" : undefined;
  };
}
