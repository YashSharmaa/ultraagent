import { withProbe } from "@core/ports/common";
import { defineCallAgentAdapter } from "@core/ports/call-agent";
import { createElevenlabsCallAgent } from "./port";

/**
 * ElevenLabs' agents speaking on a call (decision VOX7). What is said on the call goes through
 * ElevenLabs and the language model it runs the agent on, and is kept as the conversation until
 * we delete it, which we do as soon as its report is read. Zero Retention Mode, set per agent, is
 * Enterprise only and we do not have it. Read on 2026-11-14; no stronger than that.
 */
export const elevenlabsCallAgentDefinition = withProbe(
  defineCallAgentAdapter({
    family: "elevenlabs-agents",
    requiredEnv: [
      "ELEVENLABS_API_KEY",
      "ELEVENLABS_AGENT_ID",
      "ELEVENLABS_PHONE_NUMBER_ID",
      "CALL_TOOL_SECRET",
      "ELEVENLABS_WEBHOOK_SECRET",
    ],
    optionalEnv: ["ELEVENLABS_RESIDENCY"],
    create: createElevenlabsCallAgent,
    handling: {
      adapterId: "elevenlabs-call-agent",
      port: "call-agent",
      vendor: {
        kind: "third-party",
        name: "ElevenLabs",
        legalEntity: "Eleven Labs Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "Speech, the agent's language model and the call run wherever ElevenLabs and its model providers do; a residency environment keeps storage, not processing, in region.",
      },
      atRest: {
        geo: "US",
        scope: "country",
        enforcement: "none",
        note: "The conversation and its transcript are kept until deleted; we delete each once its report is read, and backups keep deleted items up to 30 days.",
      },
      metadata: { geo: "US", scope: "country", enforcement: "none" },
      tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      humanAccess: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        conditions: ["support", "content moderation"],
      },
      training: { usesContentByDefault: true, disabledBy: "account-setting" },
      requiredAttestations: [
        {
          id: "elevenlabs-data-use-opt-out",
          check:
            'ElevenLabs account, Terms and Privacy, "Data use": opted out of using inputs and outputs to research and develop models',
          expected: "Opted out",
        },
        {
          id: "elevenlabs-agent-audio-off",
          check:
            "The call agent's privacy settings: audio saving off, and conversation retention at its shortest",
          expected: "Audio off, shortest retention",
        },
      ],
      retention: {
        defaultContentDays: "until-deleted",
        zdr: {
          available: true,
          activeForUs: false,
          carveOuts: ["enterprise-only", "backups-30-days"],
        },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://elevenlabs.io/dpa",
        signed: false,
        transferMechanisms: ["SCC"],
      },
      subProcessors: {
        listUrl: "https://compliance.elevenlabs.io",
        noticeDays: null,
        lastReviewed: "2026-11-14",
      },
      namedExceptions: [],
      features: {},
      evidence: [
        {
          claim:
            "Outbound calls at POST /v1/convai/twilio/outbound-call, /v1/convai/exotel/outbound-call and /v1/convai/sip-trunk/outbound-call take agent_id, agent_phone_number_id, to_number and conversation_initiation_client_data with first_message, language and prompt overrides and dynamic variables",
          url: "https://elevenlabs.io/docs/api-reference/twilio/outbound-call",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "GET /v1/convai/conversations/{id} returns status, the transcript with roles, tool calls and times, and metadata with the call's length and why it ended",
          url: "https://elevenlabs.io/docs/api-reference/conversations/get",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Zero Retention Mode for agents is enabled per agent in its privacy settings, for select enterprise customers, and covers API traffic only",
          url: "https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Post-call webhooks are signed in ElevenLabs-Signature, the hex HMAC SHA-256 of timestamp.request_body",
          url: "https://elevenlabs.io/docs/product-guides/administration/webhooks",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "The simulate-conversation endpoint is deprecated and removed on 31 Oct 2026, replaced by agent tests",
          url: "https://elevenlabs.io/docs/eleven-agents/api-reference/agents/simulate-conversation.md",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  { kind: "same-as", adapter: "elevenlabs-sound" }
);
