/**
 * Calls on someone's behalf, end to end (decisions VOX7 to VOX9): checks, then the call agent on
 * the chosen provider, then every agreement through `checkProposal`, then a report in chat. One
 * desk per process, owned by the composition root, holding each call's envelope and ledger by an
 * opaque reference, so nothing about the person reaches the vendors but the words of the call.
 *
 * In order, a call is refused unless: the envelope reads; `callRefusal` passes (E.164, not an
 * emergency number, a number the person gave or saw listed, a business, an AI opening, an
 * approval); the business's country has a rule here; it is inside that market's hours there; and
 * the person's approval was for exactly this number and this envelope (`approvalSubject`).
 */
import { z } from "zod";
import { RegistryFillError } from "../control-plane/registry/fill";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { jsonValueSchema } from "../control-plane/types";
import type { CallAgentPort, AgentConversation } from "../ports/call-agent";
import type { CallNumberSource } from "../ports/calls";
import type { Ctl } from "../ports/common";
import type { SignedWebhook, TelephonyPort } from "../ports/telephony";
import { auditCall } from "./audit";
import type { LedgerEntry } from "./audit";
import { callBrief, callFirstWords } from "./brief";
import type { CallWords } from "./brief";
import {
  callEnvelopeSchema,
  checkProposal,
  proposalSchema,
  unreadableVerdict,
} from "./envelope";
import type { CallEnvelope, CallEnvelopeInput } from "./envelope";
import { callRuleFor, withinCallingHours } from "./markets";
import { reportForChat } from "./report";
import type { CallReportForChat } from "./report";
import { callRefusal } from "./rules";
import type { CallRefusal } from "./rules";

type DeskRefusal =
  | CallRefusal
  | "bad_envelope"
  | "market_not_listed"
  | "outside_market_hours"
  | "approval_mismatch"
  | "too_long";

export interface PlaceCallInput {
  readonly to: string;
  readonly numberSource: CallNumberSource;
  readonly isBusiness: boolean;
  /** ISO 3166 alpha-2 of where the business is. */
  readonly businessCountry: string;
  /** Where the business is: 0 is Sunday, and the hour on its clock. */
  readonly localWeekday: number;
  readonly localHour: number;
  /**
   * The agent's name, the person's, and the envelope's words, as slot text made where each was read
   * and handed on whole (the registry release's fix, decision PRG214): every word the call agent is
   * told of them. Each envelope word must be that envelope's own value, or no call is worded.
   */
  readonly words: CallWords;
  /** ISO 639-1 the call is in. */
  readonly language: string;
  readonly envelope: CallEnvelopeInput;
  /** The person's yes, and the subject it was bound to by the commit gate. */
  readonly approvalId: string;
  readonly approvedSubject: string;
  readonly maxMinutes: number;
}

export type PlaceCallResult =
  | {
      readonly placed: true;
      readonly callRef: string;
      readonly purpose: string;
    }
  | { readonly placed: false; readonly refusal: DeskRefusal };

interface CallRecord {
  readonly envelope: CallEnvelope;
  readonly opening: string;
  readonly ledger: LedgerEntry[];
  noteConsent: "given" | "declined" | "unknown";
  conversationId?: string;
  providerCallId?: string | undefined;
  reported?: CallReportForChat;
}

/**
 * What the approval binds: the number and every field of the envelope, in a fixed order. The
 * envelope is flat (its one list holds strings), so naming its keys in order is enough.
 */
export function approvalSubject(to: string, envelope: CallEnvelope) {
  return JSON.stringify({ call: to, envelope }, [
    "call",
    "envelope",
    ...Object.keys(envelope).toSorted(),
  ]);
}

/** The tool's request: whatever else it says, it names the call it is for. */
const toolAskSchema = z.looseObject({ call_ref: z.string() });

function jsonOf(text: string) {
  try {
    return jsonValueSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const longestCallMinutes = 10;

/**
 * The call's words from the registry: its brief where the market has a rule, and its first words
 * either way, which `callRefusal` reads. A name or an envelope's value its seed's slot cannot hold
 * (past its cap, or with a control character in it), or an envelope word that is not the approved
 * envelope's own value, words no call, so none is placed (fail closed, registry batch 6, decision
 * PRG194; PRG214).
 */
function wordsOf(
  prompts: RegistryView,
  input: PlaceCallInput,
  envelope: CallEnvelope,
  rule: ReturnType<typeof callRuleFor>
) {
  try {
    const brief =
      rule === undefined
        ? undefined
        : callBrief(prompts, {
            envelope,
            words: input.words,
            rule,
            language: input.language,
          });
    return {
      brief,
      opening: brief?.opening ?? callFirstWords(prompts, input.words),
    };
  } catch (cause) {
    if (cause instanceof RegistryFillError) return undefined;
    throw cause;
  }
}

export function createCallDesk(deps: {
  readonly agent: CallAgentPort;
  readonly telephony: TelephonyPort;
  /** A fresh unguessable reference, from the composition root. */
  readonly newRef: () => string;
  readonly now: () => number;
  /**
   * The prompt registry's view for a call (registry batch 6, decision PRG194): every word the
   * call agent is told and says first comes from it.
   */
  readonly prompts: (ctl: Ctl) => Promise<RegistryView>;
}) {
  const calls = new Map<string, CallRecord>();

  return {
    async place(input: PlaceCallInput, ctl: Ctl): Promise<PlaceCallResult> {
      const parsed = callEnvelopeSchema.safeParse(input.envelope);
      if (!parsed.success) return { placed: false, refusal: "bad_envelope" };
      const envelope = parsed.data;
      if (input.maxMinutes <= 0 || input.maxMinutes > longestCallMinutes) {
        return { placed: false, refusal: "too_long" };
      }
      const rule = callRuleFor(input.businessCountry);
      const worded = wordsOf(await deps.prompts(ctl), input, envelope, rule);
      if (worded === undefined) {
        return { placed: false, refusal: "bad_envelope" };
      }
      const { brief } = worded;
      const refusal = callRefusal(
        {
          to: input.to,
          numberSource: input.numberSource,
          opening: worded.opening.text,
          approvalId: input.approvalId,
        },
        { calledHour: input.localHour, isBusiness: input.isBusiness }
      );
      if (refusal !== undefined) return { placed: false, refusal };
      if (rule === undefined || brief === undefined) {
        return { placed: false, refusal: "market_not_listed" };
      }
      if (!withinCallingHours(rule, input.localWeekday, input.localHour)) {
        return { placed: false, refusal: "outside_market_hours" };
      }
      if (input.approvedSubject !== approvalSubject(input.to, envelope)) {
        return { placed: false, refusal: "approval_mismatch" };
      }
      const callRef = deps.newRef();
      const record: CallRecord = {
        envelope,
        opening: brief.opening.text,
        ledger: [],
        noteConsent: "unknown",
      };
      calls.set(callRef, record);
      const handle = await deps.agent.start(
        {
          to: input.to,
          via: deps.telephony.provider,
          opening: brief.opening,
          instructions: brief.instructions,
          language: input.language,
          maxSeconds: input.maxMinutes * 60,
          callRef,
        },
        ctl
      );
      record.conversationId = handle.conversationId;
      record.providerCallId = handle.providerCallId;
      return { placed: true, callRef, purpose: brief.purpose };
    },

    /** The agent's `check_with_approval`, as its webhook arrives. */
    answerTool(hook: SignedWebhook) {
      if (!deps.agent.verifyToolCall(hook)) {
        return { status: 401, body: { verdict: "refused", say: "" } };
      }
      const asked = toolAskSchema.safeParse(jsonOf(hook.rawBody));
      const record = asked.success ? calls.get(asked.data.call_ref) : undefined;
      if (record === undefined) {
        return {
          status: 404,
          body: { verdict: "refused", say: unreadableVerdict.say },
        };
      }
      const proposal = proposalSchema.safeParse(asked.data);
      const verdict = proposal.success
        ? checkProposal(record.envelope, proposal.data)
        : unreadableVerdict;
      if (proposal.success) {
        record.ledger.push({
          proposal: proposal.data,
          verdict,
          atMs: deps.now(),
        });
        if (proposal.data.action === "note_consent") {
          record.noteConsent =
            proposal.data.detail === "given" ? "given" : "declined";
        }
      }
      return {
        status: 200,
        body: { verdict: verdict.verdict, say: verdict.say },
      };
    },

    /** Ends a call now: the person said stop. Through the provider, which can end it. */
    async hangUp(callRef: string, ctl: Ctl) {
      const record = calls.get(callRef);
      if (record?.providerCallId === undefined) return false;
      // A provider with no hang-up of its own (Knowlarity, Enfonica: TL-5) ends only when the call
      // agent's leg does, and the call agent's port has no such call yet (TL-6), so say so.
      if (deps.telephony.hangUpBy === "agent_leg") return false;
      await deps.telephony.hangUp(record.providerCallId, ctl);
      return true;
    },

    /**
     * The report in chat, once the call is over. The conversation is then deleted on the agent's
     * side; a declined note is deleted unread beyond that answer.
     */
    async report(callRef: string, ctl: Ctl) {
      const record = calls.get(callRef);
      if (record === undefined) return undefined;
      if (record.reported !== undefined) return record.reported;
      if (record.conversationId === undefined) return undefined;
      const conversation: AgentConversation = await deps.agent.conversation(
        record.conversationId,
        ctl
      );
      const over =
        conversation.status === "done" || conversation.status === "failed";
      const turns = record.noteConsent === "declined" ? [] : conversation.turns;
      const flags = auditCall({
        envelope: record.envelope,
        opening: record.opening,
        turns,
        ledger: record.ledger,
      });
      const report = reportForChat({
        envelope: record.envelope,
        conversation: over ? conversation : { ...conversation, turns: [] },
        ledger: record.ledger,
        flags,
        noteConsent: record.noteConsent,
      });
      if (over) {
        await deps.agent.forget(record.conversationId, ctl);
        record.reported = report;
      }
      return report;
    },
  };
}
export type CallDesk = ReturnType<typeof createCallDesk>;
