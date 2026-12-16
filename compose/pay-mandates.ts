/**
 * The composition of payments under a mandate (round 2, PY): the desk's cryptography (the ledger's
 * Ed25519 key for the signed records) and `withPaymentSwitches`, which gives every processor its
 * live switch from `config/settings.ts` alone. The providers a turn uses come from the gate's
 * partner seats (`compose/gated-ports/partners.ts`, `mandatePayments`), not from here:
 * `availableMandateProviders` below is called only by tests (finding 265 of the cold audit).
 * Every desk is behind `features.paymentRails` at a status `payments.railsAt` names.
 */
import { createHash, randomBytes, sign, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { payMandates } from "@config/settings";
import { payMandatesConfigSchema } from "@core/pay-mandates/config";
import type { PayMandatesConfig } from "@core/pay-mandates/config";
import type { PaymentCrypto } from "@core/pay-mandates/canonical";
import { PaymentDesk } from "@core/pay-mandates/desk";
import type { PaymentDeskDeps } from "@core/pay-mandates/desk";
import type { PaymentBook } from "@core/pay-mandates/ledger";
import type { AdapterDeps, AdapterEnv } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { cashfreeMandatesDefinition } from "@adapters/mandate-payments/cashfree/definition";
import { paypalMandatesDefinition } from "@adapters/mandate-payments/paypal/definition";
import { payuMandatesDefinition } from "@adapters/mandate-payments/payu/definition";
import { razorpayMandatesDefinition } from "@adapters/mandate-payments/razorpay/definition";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import { stripeSharedTokensDefinition } from "@adapters/mandate-payments/stripe-shared-tokens/definition";
import { testModeReader } from "@core/pay-mandates/test-keys";
import type { AgentCommerceScheme } from "@core/ports/mandate-payments";
import { actingDeps, actingMarked } from "./acting-calls";
import { mandateRailEnv, mandateRails } from "./mandate-rails";

const mandateProviderIds = [
  "stripe",
  "razorpay",
  "cashfree",
  "payu",
  "paypal",
] as const;

/** The provider definitions, by the short id the settings use. */
export const mandateProviderDefinitions = {
  stripe: stripeMandatesDefinition,
  razorpay: razorpayMandatesDefinition,
  cashfree: cashfreeMandatesDefinition,
  payu: payuMandatesDefinition,
  paypal: paypalMandatesDefinition,
} as const;

export function payMandatesSettings(): PayMandatesConfig {
  return payMandatesConfigSchema.parse(payMandates);
}

/**
 * Each provider's own variables, and nothing else, with its live switch set from the settings
 * file: the one place a live switch can come on.
 */
export function providerEnv(
  id: keyof typeof mandateProviderDefinitions,
  read: (name: string) => string | undefined,
  settings: PayMandatesConfig
): AdapterEnv {
  const definition = mandateProviderDefinitions[id];
  const testMode = refusingLiveKeys(read, settings);
  const env: Record<string, string | undefined> = {};
  for (const name of [...definition.requiredEnv, ...definition.optionalEnv]) {
    env[name] = name.startsWith("PAY_MANDATES_") ? undefined : testMode(name);
  }
  if (settings.live[id] === true)
    env[`PAY_MANDATES_${id.toUpperCase()}_LIVE`] = "on";
  return env;
}

/** The providers whose keys are set and usable, built, by short id. */
export function availableMandateProviders(input: {
  readonly read: (name: string) => string | undefined;
  readonly settings: PayMandatesConfig;
  readonly deps: Omit<AdapterDeps, "env">;
  /** The providers the market allows, by short id. Absent allows none. */
  readonly allowed: ReadonlySet<string>;
}): ReadonlyMap<string, MandatePaymentsPort> {
  const built = new Map<string, MandatePaymentsPort>();
  for (const id of mandateProviderIds) {
    if (!input.allowed.has(id)) continue;
    const definition = mandateProviderDefinitions[id];
    const env = providerEnv(id, input.read, input.settings);
    if (!definition.availability(env).available) continue;
    // A charge, a refund or a mandate's start whose answer was lost may have gone (ONP9).
    built.set(
      id,
      actingMarked(
        "mandate-payments",
        definition.create(actingDeps({ ...input.deps, env }))
      )
    );
  }
  return built;
}

/** The desk's cryptography: sha256, and Ed25519 under the ledger's own signing key. */
export function paymentCrypto(keys: {
  readonly signingKey: KeyObject;
  readonly verifyKeys: ReadonlyMap<string, KeyObject>;
  readonly keyId: string;
}): PaymentCrypto {
  return {
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    keyId: keys.keyId,
    sign: (text) =>
      sign(null, Buffer.from(text), keys.signingKey).toString("base64url"),
    verify(text, signature, keyId) {
      const key = keys.verifyKeys.get(keyId);
      if (!key) return false;
      try {
        return verify(
          null,
          Buffer.from(text),
          key,
          Buffer.from(signature, "base64url")
        );
      } catch {
        return false;
      }
    },
    randomId: () => randomBytes(16).toString("hex"),
  };
}

export function composePaymentDesk(
  deps: Omit<PaymentDeskDeps, "config"> & { readonly book: PaymentBook },
  settings: PayMandatesConfig = payMandatesSettings()
) {
  return new PaymentDesk({ ...deps, config: settings });
}

/**
 * The environment as an adapter sees it, with each processor's live switch read from the settings
 * file alone and never from the environment (PM8, R2X4). Every other name reads as it is.
 */
/**
 * A provider's live switch variable: PY's by their id, round 2b's as each rail names it (PZ-8), and
 * an id with a hyphen with underscores (`PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE`).
 */
function liveSwitchOf(id: string) {
  return (
    mandateRails.find((rail) => rail.id === id)?.liveSwitch ??
    `PAY_MANDATES_${id.toUpperCase().replaceAll("-", "_")}_LIVE`
  );
}

/**
 * Every payment provider's own variables, by name, with the ids that declare each: PY's five, round
 * 2b's rails and the agent-commerce schemes. A live key in one of these is refused while any of
 * those ids has its live switch off (AGB-p6-p7-1).
 */
function paymentKeyOwners(): ReadonlyMap<string, readonly string[]> {
  const owners = new Map<string, string[]>();
  const own = (id: string, names: readonly string[]) => {
    for (const name of names) {
      if (/^PAY_MANDATES_[A-Z_]+_LIVE$/u.test(name)) continue;
      owners.set(name, [...(owners.get(name) ?? []), id]);
    }
  };
  for (const [id, definition] of Object.entries(mandateProviderDefinitions)) {
    own(id, [...definition.requiredEnv, ...definition.optionalEnv]);
  }
  for (const rail of mandateRailEnv) own(rail.id, rail.names);
  own(stripeSharedTokensDefinition.id, [
    ...stripeSharedTokensDefinition.requiredEnv,
    ...stripeSharedTokensDefinition.optionalEnv,
  ]);
  return owners;
}

/**
 * The live-key prefix check, first, before any payment adapter is built (AGP9, AGB-p6-p7-1): a
 * processor's key shaped as a live one reads as unset unless the settings file turns on every
 * provider that declares it. Names only reach `refused`, never a value.
 */
export function refusingLiveKeys(
  read: (name: string) => string | undefined,
  settings: PayMandatesConfig = payMandatesSettings(),
  refused?: (name: string) => void
): (name: string) => string | undefined {
  return testModeReader({
    read,
    owners: paymentKeyOwners(),
    liveOn: (provider) => settings.live[provider] === true,
    refused,
  });
}

export function withPaymentSwitches(
  read: (name: string) => string | undefined
): (name: string) => string | undefined {
  const testMode = refusingLiveKeys(read);
  return (name) => {
    if (!/^PAY_MANDATES_[A-Z_]+_LIVE$/u.test(name)) return testMode(name);
    const settings = payMandatesSettings();
    const id = Object.keys(settings.live).find(
      (one) => liveSwitchOf(one) === name
    );
    return id !== undefined && settings.live[id] === true ? "on" : undefined;
  };
}

/**
 * The agent-commerce schemes whose variables are set and usable here, by scheme id (P6,
 * AGB-p6-p7-4): Stripe's shared payment tokens, in test mode unless its live switch is on. `env`
 * is the adapter environment `withPaymentSwitches` gives, so a live key never reaches one. The
 * caller decides the market's switches (`paymentRails` and `agentCheckout`) first.
 */
/** The shared payment tokens adapter's own variables, and nothing else. */
export function sharedTokenEnvNames(): readonly string[] {
  return [
    ...stripeSharedTokensDefinition.requiredEnv,
    ...stripeSharedTokensDefinition.optionalEnv,
  ];
}

/** Where its declaration says shared payment tokens may be used, by country. */
export function sharedTokenCountries(): ReadonlySet<string> {
  return new Set(
    stripeSharedTokensDefinition.handling.policyGated?.allowedCountries ?? []
  );
}

export function agentCommerceSchemes(
  deps: AdapterDeps
): ReadonlyMap<string, AgentCommerceScheme> {
  const built = new Map<string, AgentCommerceScheme>();
  if (stripeSharedTokensDefinition.availability(deps.env).available) {
    built.set(
      stripeSharedTokensDefinition.id,
      stripeSharedTokensDefinition.create(deps)
    );
  }
  return built;
}
