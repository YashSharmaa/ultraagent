/**
 * The live-key prefix check (agent protocols, P6; decisions AGP9, BK13, AGB-p6-p7-1). Money stays
 * in test mode until the founders turn a processor's live switch on in `config/settings.ts`, so a
 * key that would move real money is refused before any adapter is built with it: the composition
 * reads it as unset, the adapter is unavailable, and `pnpm ctl doctor` names the variable. Each
 * adapter's own check stays beneath this one (Stripe's `stripeKeyUsable`, Razorpay's
 * `razorpayKeyUsable`), so a key is refused twice and never reaches a vendor.
 *
 * The prefixes are the processors' own public conventions for a live key: Stripe's secret,
 * restricted and publishable keys (`sk_live_`, `rk_live_`, `pk_live_`) and Razorpay's key id
 * (`rzp_live_`). Pure: no key is ever printed, logged or kept here.
 */

/** What a processor puts at the front of a key that moves real money. */
export const liveKeyPrefixes = [
  "sk_live_",
  "rk_live_",
  "pk_live_",
  "rzp_live_",
] as const;

/** Whether this value is shaped as a live key. Only its prefix is read. */
export function isLiveKey(value: string) {
  const trimmed = value.trim();
  return liveKeyPrefixes.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * The environment as a payment adapter in test mode sees it: a variable one of the payment
 * providers declares reads as unset when its value is a live key and not every provider that
 * declares it has its live switch on. Every other variable reads as it is.
 *
 * `owners` maps a variable's name to the provider ids that declare it; `liveOn` is the settings
 * file's switch for one provider. `refused`, when given, hears each name refused, never its value.
 */
export function testModeReader(input: {
  readonly read: (name: string) => string | undefined;
  readonly owners: ReadonlyMap<string, readonly string[]>;
  readonly liveOn: (provider: string) => boolean;
  readonly refused?: ((name: string) => void) | undefined;
}): (name: string) => string | undefined {
  return (name) => {
    const value = input.read(name);
    const owners = input.owners.get(name);
    if (value === undefined || owners === undefined || !isLiveKey(value)) {
      return value;
    }
    if (owners.length > 0 && owners.every((id) => input.liveOn(id))) {
      return value;
    }
    input.refused?.(name);
    return undefined;
  };
}
