/**
 * The phone network, one provider at a time (decision VOX6): Twilio first, then Plivo and Exotel
 * for India, Telnyx, and any SIP trunk. A provider carries a call; it never decides what is said.
 * The voice on the call is the call agent's (`core/ports/call-agent.ts`), which reaches the
 * network either through its own integration with the provider (`native`) or over the provider's
 * SIP trunk (`sip_trunk`).
 *
 * Every adapter is off until its keys and a phone number exist, and buying a number is the
 * founders'. Nothing here can place a call by itself: `core/calls/desk.ts` does, after the rules
 * in `core/calls/rules.ts` and `core/calls/markets.ts` and the person's yes.
 *
 * A definition is an ordinary `defineAdapter` declaration on the `telephony` port (R2X, VO-2),
 * with the provider's name beside it for the call desk.
 */
import type { DataHandlingInput } from "../control-plane/types";
import type { AdapterDefinition, AdapterDeps, Ctl } from "./common";
import { defineAdapter } from "./common";

export const telephonyProviders = [
  "twilio",
  "plivo",
  "exotel",
  "telnyx",
  "sip-trunk",
  // Round 2b (TL-1, decision TLV1): the US's Vonage, Sinch and Bandwidth, India's Ozonetel and
  // Knowlarity, and Australia's Enfonica. Each is off until its keys and a number exist.
  "vonage",
  "sinch",
  "bandwidth",
  "ozonetel",
  "knowlarity",
  "enfonica",
] as const;
export type TelephonyProvider = (typeof telephonyProviders)[number];

export type ProviderCallStatus =
  | "queued"
  | "ringing"
  | "in_progress"
  | "completed"
  | "busy"
  | "no_answer"
  | "failed"
  | "canceled";

/** Where the other end of a dialled call goes once it is answered. */
export type ConnectTo =
  | { readonly kind: "sip"; readonly uri: string }
  | { readonly kind: "number"; readonly number: string };

/**
 * A target only some providers take (TL-1): the provider's own media stream to a WebSocket of
 * ours. A provider that takes it says so in `accepts`; VO's five never see it.
 */
export type StreamConnectTo =
  | ConnectTo
  | { readonly kind: "stream"; readonly url: string };

/** How the call agent's voice reaches a provider's network. */
export type AgentLeg = "native" | "sip_trunk" | "stream" | "number_bridge";

export interface DialRequest {
  /** E.164, already through `callRefusal`. */
  readonly to: string;
  /** A provider refuses a target outside its `accepts` (VO's five take `sip` and `number`). */
  readonly connectTo: StreamConnectTo;
  /**
   * Said by the provider to the called party before the call agent joins (`callOpening`), so the
   * first thing anyone hears is that this is an AI. It must say "AI" (TL-1, TLV3). A provider
   * that cannot speak before bridging leaves it to the call agent.
   */
  readonly disclosure?: string | undefined;
  /** Where the provider reports how the call went. Signed by the provider where it signs. */
  readonly statusUrl?: string | undefined;
  readonly ringSeconds: number;
  readonly maxSeconds: number;
}

export interface ProviderCall {
  readonly providerCallId: string;
  readonly status: ProviderCallStatus;
}

/** A webhook as it arrived, before anything reads it: the exact URL and the raw body. */
export interface SignedWebhook {
  readonly url: string;
  readonly method: string;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
}

/** What the provider is told to do with a call to our number: hand it to the call agent. */
export interface InboundAnswer {
  readonly contentType: string;
  readonly body: string;
}

export interface TelephonyPort {
  readonly provider: TelephonyProvider;
  /** How the call agent reaches this provider's network. */
  readonly agentLeg: AgentLeg;
  /** The targets `dial` takes, where a provider takes more than VO's two (TL-1). */
  readonly accepts?: readonly StreamConnectTo["kind"][] | undefined;
  /**
   * `api`, the default: `hangUp` ends the call at the provider. `agent_leg`: the provider has no
   * such call, so the desk ends the call agent's leg and the provider drops the bridge (TL-5).
   */
  readonly hangUpBy?: "api" | "agent_leg" | undefined;
  /** Our own number on this provider, E.164. */
  readonly number: string;
  dial(request: DialRequest, ctl: Ctl): Promise<ProviderCall>;
  hangUp(providerCallId: string, ctl: Ctl): Promise<void>;
  status(providerCallId: string, ctl: Ctl): Promise<ProviderCall>;
  /** Whether this webhook is the provider's own. Anything unsigned or stale is not. */
  verifyWebhook(hook: SignedWebhook, nowMs: number): boolean;
  /** A status report, read only after `verifyWebhook` said yes. */
  readStatus(hook: SignedWebhook): ProviderCall | undefined;
  /**
   * What a provider whose dial only rings needs once the call is answered, such as Telnyx's
   * transfer to the target. Called with a webhook `verifyWebhook` accepted. Absent, nothing.
   */
  continueOnAnswer?(hook: SignedWebhook, ctl: Ctl): Promise<void>;
  /** The markup that sends a call to our number on to the call agent's SIP address. */
  answerInbound(target: { readonly sipUri: string }): InboundAnswer;
  /**
   * For a provider that asks our URL what to do once the called party answers: the markup for
   * that call, from the leg signed into the URL at dial time. Read only after `verifyWebhook`.
   */
  answerOutbound?(hook: SignedWebhook): InboundAnswer | undefined;
}

export type TelephonyAdapterDefinition = AdapterDefinition<
  "telephony",
  TelephonyPort
> & {
  readonly provider: TelephonyProvider;
};

/** The declaration is validated at import, as `defineAdapter` does. */
export function defineTelephonyAdapter(options: {
  readonly provider: TelephonyProvider;
  readonly handling: Omit<DataHandlingInput, "port"> & {
    readonly port: "telephony";
  };
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly create: (deps: AdapterDeps) => TelephonyPort;
}): TelephonyAdapterDefinition {
  return {
    ...defineAdapter<"telephony", TelephonyPort>({
      handling: options.handling,
      requiredEnv: options.requiredEnv,
      optionalEnv: options.optionalEnv,
      // Each provider's folder is its name; the id says it is the telephony offering.
      family: options.provider,
      create: options.create,
    }),
    provider: options.provider,
  };
}

/** E.164, the only shape a number takes here. */
export function isE164(number: string) {
  return /^\+[1-9]\d{7,14}$/u.test(number);
}

/** Escapes text for the provider's XML (TwiML, Plivo XML, TeXML). */
export function xmlText(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
