/**
 * The telephony providers beyond VO's five (decision TLV1): Vonage, Sinch and Bandwidth for the
 * US, Ozonetel and Knowlarity for India, and Enfonica for Australia. VO's port in
 * `core/ports/telephony.ts` now carries their names, the stream target, the disclosure and how
 * each hangs up (TL-1, landed by the integrate stage, decision MKI4); this file keeps the stricter
 * shape these six declare, and the checks they share.
 *
 * - The provider list gains the six names above.
 * - A call can be handed to the call agent over the provider's own WebSocket media stream
 *   (`stream`) or by ringing the call agent's own number (`number_bridge`), beside VO's `native`
 *   and `sip_trunk`.
 * - A dial may carry the disclosure, which the provider speaks to the called party before the
 *   call agent says a word, so the first thing anyone hears is that this is an AI assistant
 *   calling for the person, even when the agent's leg is slow to join.
 *
 * Every adapter is off until its keys and a number exist, and nothing here places a call by
 * itself: VO's call desk does, after the rules in `core/calls/rules.ts` and the person's yes.
 */
import { z } from "zod";
import type { DataHandlingInput } from "../control-plane/types";
import { PortError, defineAdapter } from "./common";
import type { AdapterDefinition, AdapterDeps, Ctl } from "./common";
import type {
  AgentLeg,
  DialRequest,
  InboundAnswer,
  ProviderCall,
  SignedWebhook,
  StreamConnectTo,
  TelephonyPort,
  TelephonyProvider,
} from "./telephony";

export type { AgentLeg } from "./telephony";

export const marketTelephonyProviders = [
  "vonage",
  "sinch",
  "bandwidth",
  "ozonetel",
  "knowlarity",
  "enfonica",
] as const satisfies readonly TelephonyProvider[];
export type MarketTelephonyProvider = (typeof marketTelephonyProviders)[number];

/** VO's targets, and the provider's own media stream to a WebSocket of ours. */
export type MarketConnectTo = StreamConnectTo;

export interface MarketDialRequest extends Omit<DialRequest, "connectTo"> {
  readonly connectTo: MarketConnectTo;
}

/** VO's port, with what these six always say: the targets they take and how a call ends. */
export interface MarketTelephonyPort extends Omit<
  TelephonyPort,
  "provider" | "agentLeg" | "accepts" | "hangUpBy" | "dial" | "answerOutbound"
> {
  readonly provider: MarketTelephonyProvider;
  readonly agentLeg: AgentLeg;
  /** The targets `dial` takes. Anything else is refused before a request is made. */
  readonly accepts: readonly MarketConnectTo["kind"][];
  readonly hangUpBy: "api" | "agent_leg";
  dial(request: MarketDialRequest, ctl: Ctl): Promise<ProviderCall>;
  answerOutbound?(hook: SignedWebhook): InboundAnswer | undefined;
}

export type MarketTelephonyAdapterDefinition = AdapterDefinition<
  "telephony",
  MarketTelephonyPort
> & {
  readonly provider: MarketTelephonyProvider;
};

/** As `defineTelephonyAdapter`: the declaration is validated at import by `defineAdapter`. */
export function defineMarketTelephonyAdapter(options: {
  readonly provider: MarketTelephonyProvider;
  readonly handling: Omit<DataHandlingInput, "port"> & {
    readonly port: "telephony";
  };
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly create: (deps: AdapterDeps) => MarketTelephonyPort;
}): MarketTelephonyAdapterDefinition {
  return {
    ...defineAdapter<"telephony", MarketTelephonyPort>({
      handling: options.handling,
      requiredEnv: options.requiredEnv,
      optionalEnv: options.optionalEnv,
      family: options.provider,
      create: options.create,
    }),
    provider: options.provider,
  };
}

/** Refuses a disclosure that does not say this is an AI. */
export function checkDisclosure(text: string | undefined) {
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  if (!/\bAI\b/u.test(trimmed) || trimmed.length > 300) {
    throw new PortError(
      "telephony.bad_disclosure",
      "A call opens by saying it is an AI assistant, in under 300 characters."
    );
  }
  return trimmed;
}

/** Refuses a target this provider cannot reach, before anything is sent. */
export function checkTarget(
  port: Pick<MarketTelephonyPort, "accepts" | "provider">,
  target: MarketConnectTo
) {
  if (!port.accepts.includes(target.kind)) {
    throw new PortError(
      "telephony.bad_target",
      `${port.provider} cannot hand a call to a ${target.kind} target.`
    );
  }
  if (target.kind === "stream" && !target.url.startsWith("wss://")) {
    throw new PortError(
      "telephony.bad_target",
      "A media stream goes to a wss:// address."
    );
  }
}

/** One HTTP call to a provider, with its failures in the shape every adapter shares. */
export async function providerFetch(
  deps: AdapterDeps,
  ctl: Ctl,
  vendor: string,
  url: string,
  init: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string | undefined;
  }
) {
  const response = await deps.fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
  });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new PortError("telephony.key_refused", `${vendor} refused the key.`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "telephony.status",
      `${vendor} answered ${String(response.status)}.`,
      { retryable: response.status >= 500 || response.status === 429 }
    );
  }
  return response;
}

export function missingKey(names: string) {
  return new PortError("telephony.missing_key", `${names} are needed.`, {
    retryable: true,
  });
}

/**
 * What a provider's answer request needs to know about a call we dialled. The adapter signs it
 * into the URL the provider calls (`leg` and `legsig`), so no store is needed between the dial
 * and the answer. The provider speaks the disclosure, so it learns it either way; nothing else
 * of the person's is in it.
 */
export interface SignedLeg {
  readonly connectTo: MarketConnectTo;
  readonly disclosure?: string | undefined;
  readonly maxSeconds: number;
}

function toBase64Url(bytes: Uint8Array) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function fromBase64Url(text: string) {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function encodeLeg(leg: SignedLeg) {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(leg)));
}

const legSchema = z.strictObject({
  connectTo: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("sip"), uri: z.string().min(1) }),
    z.strictObject({ kind: z.literal("number"), number: z.string().min(1) }),
    z.strictObject({ kind: z.literal("stream"), url: z.string().min(1) }),
  ]),
  disclosure: z.string().optional(),
  maxSeconds: z.number().int().positive(),
});

/** The leg, once its signature has been checked by the adapter. Undefined when unreadable. */
export function decodeLeg(encoded: string): SignedLeg | undefined {
  try {
    return legSchema.safeParse(
      JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)))
    ).data;
  } catch {
    return undefined;
  }
}
