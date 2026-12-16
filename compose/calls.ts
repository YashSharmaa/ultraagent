/**
 * The composition root for voice and calls (decisions VOX1 to VOX10): ElevenLabs' voice port, the
 * telephony providers and the call agent, built from the variables each declares and nothing
 * else, and the call desk on top of them. Every one is off until its keys exist; a desk needs a
 * call agent and one provider both available, and `callDeskFor` says which names are missing
 * rather than building half of one. The adapters are registered; their chains stay empty until a
 * number and counsel exist (R2X3, TL-2), and `callDeskFor` serves the evals and the doctor only.
 */
import { elevenlabsCallAgentDefinition } from "@adapters/call-agent/elevenlabs-agents/definition";
import { exotelTelephonyDefinition } from "@adapters/telephony/exotel/definition";
import { plivoTelephonyDefinition } from "@adapters/telephony/plivo/definition";
import { sipTrunkTelephonyDefinition } from "@adapters/telephony/sip-trunk/definition";
import { telnyxTelephonyDefinition } from "@adapters/telephony/telnyx/definition";
import { twilioTelephonyDefinition } from "@adapters/telephony/twilio/definition";
import { bandwidthTelephonyDefinition } from "@adapters/telephony/bandwidth/definition";
import { enfonicaTelephonyDefinition } from "@adapters/telephony/enfonica/definition";
import { knowlarityTelephonyDefinition } from "@adapters/telephony/knowlarity/definition";
import { ozonetelTelephonyDefinition } from "@adapters/telephony/ozonetel/definition";
import { sinchTelephonyDefinition } from "@adapters/telephony/sinch/definition";
import { vonageTelephonyDefinition } from "@adapters/telephony/vonage/definition";
import { elevenlabsVoiceDefinition } from "@adapters/voice/elevenlabs/definition";
import { createCallDesk } from "@core/calls/desk";
import { actingDeps, actingMarked } from "./acting-calls";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { TelephonyProvider } from "@core/ports/telephony";

/** In the order a founder would turn them on: Twilio first, then India's, Telnyx, any trunk. */
const telephonyDefinitions = [
  twilioTelephonyDefinition,
  plivoTelephonyDefinition,
  exotelTelephonyDefinition,
  telnyxTelephonyDefinition,
  sipTrunkTelephonyDefinition,
  // Round 2b (TL-2): the US's, India's and Australia's other providers, each off until its keys.
  vonageTelephonyDefinition(),
  bandwidthTelephonyDefinition(),
  sinchTelephonyDefinition(),
  ozonetelTelephonyDefinition(),
  knowlarityTelephonyDefinition(),
  enfonicaTelephonyDefinition(),
] as const;

const callAgentDefinitions = [elevenlabsCallAgentDefinition] as const;

/** Only the variables a definition declares, read through `readEnv`. */
function envFor(
  definition: {
    readonly requiredEnv: readonly string[];
    readonly optionalEnv: readonly string[];
  },
  readEnv: (name: string) => string | undefined
) {
  const env: Record<string, string> = {};
  for (const name of [...definition.requiredEnv, ...definition.optionalEnv]) {
    const value = readEnv(name);
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** The ElevenLabs voice port on its own declared variables, or the names it is missing. */
export function elevenlabsVoiceFor(input: {
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Where a live run records what it made, so the clearing job deletes it too (DVC1). */
  readonly vendorItems?: AdapterDeps["vendorItems"];
}) {
  const env = envFor(elevenlabsVoiceDefinition, input.readEnv);
  const availability = elevenlabsVoiceDefinition.availability(env);
  if (!availability.available) {
    return { available: false as const, missingEnv: availability.missingEnv };
  }
  return {
    available: true as const,
    port: elevenlabsVoiceDefinition.create({
      env,
      fetch: input.fetch,
      now: input.now,
      vendorItems: input.vendorItems,
      routeFor: () => ({ model: "unused" }),
    }),
  };
}

/** A call desk on one provider, or every name still missing for it. Off by default. */
export function callDeskFor(input: {
  readonly provider: TelephonyProvider;
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly newRef: () => string;
  /**
   * The prompt registry's view the desk words every call from (registry batch 6, PRG190): an eval
   * passes the deployed seeds' view, read as evals read them.
   */
  readonly prompts: (ctl: Ctl) => Promise<RegistryView>;
}) {
  const telephony = telephonyDefinitions.find(
    (one) => one.provider === input.provider
  );
  const agent = callAgentDefinitions[0];
  if (telephony === undefined) {
    return { available: false as const, missingEnv: [] };
  }
  const telephonyEnv = envFor(telephony, input.readEnv);
  const agentEnv = envFor(agent, input.readEnv);
  const missing = [
    telephony.availability(telephonyEnv),
    agent.availability(agentEnv),
  ].flatMap((one) => (one.available ? [] : one.missingEnv));
  if (missing.length > 0)
    return { available: false as const, missingEnv: missing };
  const deps = (env: AdapterDeps["env"]): AdapterDeps =>
    actingDeps({
      env,
      fetch: input.fetch,
      now: input.now,
      routeFor: () => ({ model: "unused" }),
    });
  // A call dialled or started whose answer was lost may have gone through (ONP9).
  const line = actingMarked("telephony", telephony.create(deps(telephonyEnv)));
  // The call agent joins a call through its own integration or the SIP trunk
  // (`outboundPath` in its port). A media stream or a bridged number is not wired to it, so a
  // desk there would dial a call nobody speaks on (cold audit 167).
  if (line.agentLeg === "stream" || line.agentLeg === "number_bridge") {
    return {
      available: false as const,
      missingEnv: [`agent leg ${line.agentLeg} not wired`],
    };
  }
  return {
    available: true as const,
    desk: createCallDesk({
      agent: actingMarked("call-agent", agent.create(deps(agentEnv))),
      telephony: line,
      newRef: input.newRef,
      now: input.now,
      prompts: input.prompts,
    }),
  };
}
