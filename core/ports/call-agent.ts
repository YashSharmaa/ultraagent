/**
 * The voice on a phone call (decision VOX7): a hosted conversational agent that speaks and listens
 * for the person, placed on the network through a `TelephonyPort` provider. It is told what to say
 * first, what it is for, and what it may agree to, and it can agree to nothing without asking our
 * code first through its one tool (`core/calls/envelope.ts`), so the model is never the last word.
 *
 * A definition is an ordinary `defineAdapter` declaration on the `call-agent` port (R2X, VO-2).
 */
import type { DataHandlingInput, JsonObject } from "../control-plane/types";
import type { AdapterDefinition, AdapterDeps, Ctl } from "./common";
import { defineAdapter } from "./common";
import type { RegisteredText } from "./registered-text";
import type { SignedWebhook, TelephonyProvider } from "./telephony";

export interface AgentCallRequest {
  /** E.164, already through `callRefusal` and the market's rules. */
  readonly to: string;
  readonly via: TelephonyProvider;
  /**
   * Said first, before anything else (`callBrief`): the prompt registry's words, so no words of the
   * code's own open a call (registry batch 6, decision PRG194).
   */
  readonly opening: RegisteredText;
  /** What it is for and the rules it keeps, from `callBrief`: the registry's words too. */
  readonly instructions: RegisteredText;
  /** ISO 639-1 of the call. */
  readonly language: string;
  readonly maxSeconds: number;
  /** Opaque, so the tool's webhook can find the approval; never a person's id or number. */
  readonly callRef: string;
}

export interface AgentCallHandle {
  readonly conversationId: string;
  /** The provider's own id for the call, where the agent's vendor says it. */
  readonly providerCallId?: string | undefined;
}

export type AgentCallStatus =
  | "initiated"
  | "in_progress"
  | "processing"
  | "done"
  | "failed";

export interface AgentTurn {
  readonly speaker: "agent" | "other";
  /** Untrusted: the other side spoke, and the agent may have misheard. */
  readonly text: string;
  readonly atSeconds?: number | undefined;
  readonly toolCalls?: readonly {
    readonly name: string;
    readonly params: JsonObject;
  }[];
}

export interface AgentConversation {
  readonly status: AgentCallStatus;
  readonly durationSeconds?: number | undefined;
  /** Why it ended, in the vendor's words. */
  readonly endedBecause?: string | undefined;
  readonly turns: readonly AgentTurn[];
}

export interface CallAgentPort {
  start(request: AgentCallRequest, ctl: Ctl): Promise<AgentCallHandle>;
  conversation(conversationId: string, ctl: Ctl): Promise<AgentConversation>;
  /** Deletes the conversation on the vendor's side once its report is ours. */
  forget(conversationId: string, ctl: Ctl): Promise<void>;
  /** Whether a call to our tool came from the agent we set up, with our shared secret. */
  verifyToolCall(hook: SignedWebhook): boolean;
  /** Whether a post-call report is the vendor's own, signed and recent. */
  verifyPostCall(hook: SignedWebhook, nowMs: number): boolean;
}

export type CallAgentAdapterDefinition = AdapterDefinition<
  "call-agent",
  CallAgentPort
>;

export function defineCallAgentAdapter(options: {
  readonly handling: Omit<DataHandlingInput, "port"> & {
    readonly port: "call-agent";
  };
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  /** The vendor folder, where the id names the offering. */
  readonly family?: string | undefined;
  readonly create: (deps: AdapterDeps) => CallAgentPort;
}): CallAgentAdapterDefinition {
  return defineAdapter<"call-agent", CallAgentPort>({
    handling: options.handling,
    requiredEnv: options.requiredEnv,
    optionalEnv: options.optionalEnv,
    family: options.family,
    create: options.create,
  });
}
