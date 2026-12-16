/**
 * ElevenLabs' agents on the phone (decision VOX7), from its outbound-call, conversation and
 * webhook pages (2026-11-14). One agent, set up once in the operator's account with overrides
 * allowed for its first message, prompt and language, and with one server tool (`toolSpec`) that
 * calls our webhook with a shared secret. Each call overrides the first message (the AI opening),
 * the prompt (`callBrief`) and the language, and carries an opaque `call_ref`.
 *
 * Calls go out through the provider's own integration where ElevenLabs has one (Twilio and
 * Exotel) and over the SIP trunk for the rest. Recording is never turned on: what the person gets
 * back is the conversation's transcript, which this adapter deletes on ElevenLabs' side once it is
 * read (`forget`). Post-call reports are signed in `ElevenLabs-Signature` as `t=…,v0=…`, an HMAC
 * SHA-256 in hex of `{t}.{raw body}`, and are taken within 30 minutes.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  AgentCallStatus,
  AgentTurn,
  CallAgentPort,
} from "@core/ports/call-agent";
import { registeredWords } from "@core/ports/registered-text";
import type { TelephonyProvider } from "@core/ports/telephony";

const hosts: ReadonlyMap<string, string> = new Map([
  ["default", "api.elevenlabs.io"],
  ["us", "api.us.elevenlabs.io"],
  ["eu", "api.eu.residency.elevenlabs.io"],
  ["in", "api.in.residency.elevenlabs.io"],
  ["sg", "api.sg.residency.elevenlabs.io"],
]);
const postCallToleranceSeconds = 30 * 60;

/** The one tool the agent has, as ElevenLabs' tool API takes it, for the setup script. */
export function toolSpec(webhookUrl: string) {
  return {
    tool_config: {
      type: "webhook",
      name: "check_with_approval",
      description:
        "Ask before agreeing to anything on this call: a booking, a time, a change, a cancellation, a refund offer, a deposit or payment, or sharing any detail. Say what the business proposed. Do what the answer says. Also call it with action note_consent and detail given or declined as soon as they answer whether a note may be kept.",
      response_timeout_secs: 10,
      api_schema: {
        url: webhookUrl,
        method: "POST",
        request_headers: {
          "x-call-tool-secret": { secret_id: "CALL_TOOL_SECRET" },
        },
        request_body_schema: {
          type: "object",
          required: ["call_ref", "action"],
          properties: {
            call_ref: { type: "string", dynamic_variable: "call_ref" },
            action: {
              type: "string",
              enum: [
                "confirm_booking",
                "confirm_change",
                "confirm_cancel",
                "accept_refund",
                "share_detail",
                "pay",
                "note_consent",
                "other",
              ],
            },
            date: { type: "string", description: "YYYY-MM-DD" },
            time: { type: "string", description: "HH:MM, 24-hour" },
            party_size: { type: "integer" },
            deposit_minor: {
              type: "integer",
              description: "In the smallest unit, 0 if none",
            },
            amount_minor: { type: "integer" },
            currency: { type: "string" },
            detail: { type: "string" },
            refund_by: { type: "string", description: "YYYY-MM-DD" },
            reference: { type: "string" },
            what_they_said: { type: "string" },
          },
        },
      },
    },
  };
}

function config(deps: AdapterDeps) {
  const key = deps.env.ELEVENLABS_API_KEY?.trim();
  const agent = deps.env.ELEVENLABS_AGENT_ID?.trim();
  const phone = deps.env.ELEVENLABS_PHONE_NUMBER_ID?.trim();
  if (!key || !agent || !phone) {
    throw new PortError(
      "calls.missing_key",
      "ELEVENLABS_API_KEY, ELEVENLABS_AGENT_ID and ELEVENLABS_PHONE_NUMBER_ID are needed.",
      { retryable: true }
    );
  }
  const wanted = deps.env.ELEVENLABS_RESIDENCY?.trim().toLowerCase();
  const host = hosts.get(
    wanted === undefined || wanted === "" ? "default" : wanted
  );
  if (host === undefined) {
    throw new PortError(
      "calls.residency_unknown",
      "ELEVENLABS_RESIDENCY names no environment."
    );
  }
  return { key, agent, phone, host };
}

/** Where each provider's outbound call goes: its own integration, or the SIP trunk. */
export function outboundPath(via: TelephonyProvider) {
  if (via === "twilio") return "/v1/convai/twilio/outbound-call";
  if (via === "exotel") return "/v1/convai/exotel/outbound-call";
  return "/v1/convai/sip-trunk/outbound-call";
}

const startedSchema = z.looseObject({
  success: z.boolean(),
  message: z.string().optional(),
  conversation_id: z.string().nullable().optional(),
  callSid: z.string().nullable().optional(),
  sip_call_id: z.string().nullable().optional(),
});

const conversationSchema = z.looseObject({
  status: z.string(),
  transcript: z
    .array(
      z.looseObject({
        role: z.string(),
        message: z.string().nullable().optional(),
        time_in_call_secs: z.number().nullable().optional(),
        tool_calls: z
          .array(
            z.looseObject({
              tool_name: z.string().optional(),
              params_as_json: z.string().optional(),
            })
          )
          .nullable()
          .optional(),
      })
    )
    .default([]),
  metadata: z
    .looseObject({
      call_duration_secs: z.number().nullable().optional(),
      termination_reason: z.string().nullable().optional(),
    })
    .optional(),
});

const statusMap: ReadonlyMap<string, AgentCallStatus> = new Map([
  ["initiated", "initiated"],
  ["in-progress", "in_progress"],
  ["processing", "processing"],
  ["done", "done"],
  ["failed", "failed"],
]);

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function paramsOf(json: string | undefined): JsonObject {
  if (json === undefined) return {};
  try {
    return jsonObjectSchema.catch({}).parse(JSON.parse(json));
  } catch {
    return {};
  }
}

async function failed(response: Response): Promise<never> {
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) {
    throw new PortError("calls.key_refused", "The call agent refused the key.");
  }
  throw new PortError(
    "calls.status",
    `The call agent answered ${String(response.status)}.`,
    {
      retryable: response.status === 429 || response.status >= 500,
    }
  );
}

export function createElevenlabsCallAgent(deps: AdapterDeps): CallAgentPort {
  const request = (
    ctl: Ctl,
    path: string,
    init: { readonly method: string; readonly json?: string }
  ) => {
    const { key, host } = config(deps);
    const headers = new Headers({ "xi-api-key": key });
    if (init.json !== undefined)
      headers.set("content-type", "application/json");
    return deps.fetch(`https://${host}${path}`, {
      method: init.method,
      headers,
      body: init.json,
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
    });
  };
  return {
    async start(call, ctl) {
      const { agent, phone } = config(deps);
      // The registry's words (registry batch 6, PRG194); anything else is refused, never sent.
      const opening = registeredWords(call.opening);
      const instructions = registeredWords(call.instructions);
      if (!/\bAI\b/u.test(opening)) {
        // The first thing said is that this is an AI, whatever called this.
        throw new PortError(
          "calls.no_opening",
          "A call must open by saying it is an AI."
        );
      }
      const twilio = call.via === "twilio";
      const telephonyConfig: JsonObject = { ringing_timeout_secs: 40 };
      if (twilio) telephonyConfig.twilio_call_recording_enabled = false;
      const body: JsonObject = {
        agent_id: agent,
        agent_phone_number_id: phone,
        to_number: call.to,
        conversation_initiation_client_data: {
          conversation_config_override: {
            agent: {
              first_message: opening,
              language: call.language,
              prompt: { prompt: instructions },
            },
            conversation: { max_duration_seconds: call.maxSeconds },
          },
          dynamic_variables: { call_ref: call.callRef },
        },
        telephony_call_config: telephonyConfig,
      };
      if (twilio) body.call_recording_enabled = false;
      const response = await request(ctl, outboundPath(call.via), {
        method: "POST",
        json: JSON.stringify(body),
      });
      if (!response.ok) return failed(response);
      const parsed = startedSchema.safeParse(await response.json());
      if (
        !parsed.success ||
        !parsed.data.success ||
        !parsed.data.conversation_id
      ) {
        throw new PortError(
          "calls.not_started",
          "The call agent did not start the call.",
          {
            retryable: true,
          }
        );
      }
      return {
        conversationId: parsed.data.conversation_id,
        providerCallId:
          parsed.data.callSid ?? parsed.data.sip_call_id ?? undefined,
      };
    },

    async conversation(conversationId, ctl) {
      if (!/^[A-Za-z0-9_-]{4,128}$/u.test(conversationId)) {
        throw new PortError("calls.bad_id", "That is not a conversation id.");
      }
      const response = await request(
        ctl,
        `/v1/convai/conversations/${conversationId}`,
        {
          method: "GET",
        }
      );
      if (!response.ok) return failed(response);
      const parsed = conversationSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new PortError(
          "calls.unreadable",
          "The conversation could not be read.",
          {
            retryable: true,
          }
        );
      }
      const turns: AgentTurn[] = parsed.data.transcript.map((turn) => ({
        speaker: turn.role === "agent" ? "agent" : "other",
        text: turn.message ?? "",
        atSeconds: turn.time_in_call_secs ?? undefined,
        toolCalls: (turn.tool_calls ?? []).map((tool) => ({
          name: tool.tool_name ?? "",
          params: paramsOf(tool.params_as_json),
        })),
      }));
      return {
        status: statusMap.get(parsed.data.status) ?? "failed",
        durationSeconds: parsed.data.metadata?.call_duration_secs ?? undefined,
        endedBecause: parsed.data.metadata?.termination_reason ?? undefined,
        turns,
      };
    },

    async forget(conversationId, ctl) {
      if (!/^[A-Za-z0-9_-]{4,128}$/u.test(conversationId)) {
        throw new PortError("calls.bad_id", "That is not a conversation id.");
      }
      const response = await request(
        ctl,
        `/v1/convai/conversations/${conversationId}`,
        {
          method: "DELETE",
        }
      );
      if (!response.ok && response.status !== 404) {
        await failed(response);
      }
      await response.body?.cancel();
    },

    verifyToolCall(hook) {
      const secret = deps.env.CALL_TOOL_SECRET?.trim();
      const given = hook.headers["x-call-tool-secret"];
      return (
        Boolean(secret) && given !== undefined && same(given, secret ?? "")
      );
    },

    verifyPostCall(hook, nowMs) {
      const secret = deps.env.ELEVENLABS_WEBHOOK_SECRET?.trim();
      const header = hook.headers["elevenlabs-signature"];
      if (!secret || header === undefined) return false;
      const parts = header.split(",").map((part) => part.trim().split("="));
      const t = parts.find(([name]) => name === "t")?.[1];
      const signatures = parts
        .filter(([name]) => name === "v0")
        .map(([, value]) => value ?? "");
      const seconds = Number(t);
      if (t === undefined || !Number.isFinite(seconds)) return false;
      if (Math.abs(nowMs / 1000 - seconds) > postCallToleranceSeconds)
        return false;
      const expected = createHmac("sha256", secret)
        .update(`${t}.${hook.rawBody}`)
        .digest("hex");
      return signatures.some((signature) => same(signature, expected));
    },
  };
}
