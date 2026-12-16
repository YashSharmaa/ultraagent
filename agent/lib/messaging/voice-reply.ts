/**
 * Spoken replies (wave 4, D; decisions VR1 to VR8). At dispatch, whether this turn's answer goes
 * as a voice note too, kept on the turn as a closed code, and a line telling the turn so. Once
 * the turn has settled, the words it put in front of them, as they can be heard, sent as a voice
 * note after the text. The text always goes: a voice note is never the only copy of an answer.
 */
import { productionComposition } from "@compose/production";
import { canMakeVoiceBubble, renderVoiceReply } from "@core/media/speech";
import type { ConversationCapabilities } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { deliveryFor } from "@core/turn/eq/voice";
import { fixedLineIn, languageNote } from "@core/turn/language";
import {
  speechLanguageOf,
  spokenForm,
  voiceReplyNote,
  voiceReplyReason,
} from "@core/turn/voice-reply";
import type { VoiceReplyReason } from "@core/turn/voice-reply";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { db } from "@db";
import {
  finishOutboundMessage,
  reserveOutboundMessage,
  turnHasHeldBack,
} from "@db/services/messaging";
import {
  repliesOfTurn,
  turnAskedSomething,
  voiceSettingOf,
} from "@db/services/voice-replies";
import type { TurnAttributes } from "./attributes";
import { sendOwed } from "./delivery";
import { currentTrace, logFailure, recordTag, traceMetric } from "./trace";

/** On the turn's row: why its answer goes as a voice note too. */
const voiceReplyTag = "voice_reply";
const voiceOutcomeTag = "voice_reply_outcome";
/** Once per conversation, where a voice note cannot carry its caption (VR3). */
const firstVoiceKey = "voice:first";

type Stack = ReturnType<(typeof productionComposition)["stackFor"]>;

const voiceReasons: readonly VoiceReplyReason[] = [
  "asked",
  "voice_in",
  "always",
];

export function voiceReasonOf(
  tags: Readonly<Record<string, string>> | undefined
): VoiceReplyReason | undefined {
  const value = tags?.[voiceReplyTag];
  return voiceReasons.find((reason) => reason === value);
}

/** A voice bubble this conversation can take: not a group, and in a format we can make. */
function takesVoiceNotes(capabilities: ConversationCapabilities | undefined) {
  return (
    capabilities !== undefined &&
    !capabilities.group.member &&
    capabilities.voiceNote.out !== "none" &&
    canMakeVoiceBubble(capabilities.voiceNote.formats)
  );
}

const nothing = { tags: {}, notes: [] } as const;

/**
 * Whether this turn's answer goes as a voice note too, before the turn starts. Asking is free:
 * the gate is asked whether spoken replies may go here, with no adapter called. What they asked
 * for and cannot have here is said, so a model does not promise it.
 */
export async function planVoiceReply(input: {
  readonly conversationId: string;
  readonly conversation: TurnAttributes["conversation"];
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** A voice note of theirs was heard in this burst. */
  readonly heardVoice: boolean;
  /** What they typed in this burst, with nothing passed on or quoted. */
  readonly typed: string;
  /** What their voice notes in this burst said. */
  readonly heard: string;
  readonly crisis: boolean;
  /** Background work answers later, as a result of its own: what this turn says is "on it". */
  readonly route: TurnAttributes["route"];
  /** The turn's view of the prompt registry, which the notes are filled from. */
  readonly prompts: RegistryView;
}): Promise<{
  readonly tags: Readonly<Record<string, string>>;
  readonly notes: readonly RegisteredText[];
}> {
  // A referral is read, and nothing else is said over it.
  if (input.crisis || input.route === "work") return nothing;
  const setting = await voiceSettingOf(db, input.conversationId).catch(
    (cause: unknown) => {
      logFailure("voice setting", cause);
      return "auto" as const;
    }
  );
  const reason = voiceReplyReason({
    setting,
    sentVoiceNote: input.heardVoice,
    words: [input.typed, input.heard].filter(Boolean).join("\n"),
  });
  if (!reason) return nothing;
  // Nothing here may stop a turn: what cannot be read is a spoken reply that does not go.
  const [decision, available, capabilities] = await Promise.all([
    Promise.resolve()
      .then(() =>
        input.stack.authorize(
          { port: "voice", features: ["voiceReplies"] },
          input.ctl
        )
      )
      .catch(() => undefined),
    Promise.resolve()
      .then(() => input.stack.available("voice", input.ctl))
      .catch(() => false),
    Promise.resolve()
      .then(() =>
        input.stack.channel.capabilities(input.conversation, input.ctl)
      )
      .catch(() => undefined),
  ]);
  if (
    decision?.outcome !== "allow" ||
    !available ||
    !takesVoiceNotes(capabilities)
  ) {
    return reason === "asked"
      ? { tags: {}, notes: [voiceReplyNote(input.prompts, "unavailable")] }
      : nothing;
  }
  // The language note reads what they typed. A note that was only spoken is answered, and so
  // said back, in the language it was spoken in (VR5).
  const spokenIn =
    input.typed.trim() === ""
      ? languageNote(input.prompts, input.heard)
      : undefined;
  return {
    tags: { [voiceReplyTag]: reason },
    notes: [
      voiceReplyNote(input.prompts, reason),
      ...(spokenIn ? [spokenIn] : []),
    ],
  };
}

function ctlFor(turn: TurnAttributes): Ctl {
  return {
    market: turn.market,
    // Speech, a transcode where iMessage needs one, and the upload, with room to spare.
    signal: AbortSignal.timeout(45_000),
    correlationHash: turn.subjectHash,
    trace:
      currentTrace() ??
      (turn.traceId
        ? { traceId: turn.traceId, turnKey: turn.turnKey }
        : undefined),
  };
}

function onRecordFailed(cause: unknown) {
  logFailure("voice reply record", cause);
}

type VoiceOutcome =
  | "landed"
  | "failed"
  | "nothing_to_say"
  | "asked_something"
  | "held_back"
  | "no_bubble"
  | "already";

function counted(
  turn: TurnAttributes,
  reason: VoiceReplyReason,
  outcome: VoiceOutcome
) {
  recordTag(turn.turnKey, voiceOutcomeTag, outcome);
  traceMetric("voice.reply", 1, {
    market: turn.market,
    channel: turn.channel,
    trigger: reason,
    outcome,
  });
  return outcome;
}

/**
 * A voice copy that did not go (C9). One they asked for, or set on, is what their ask is answered
 * in, so one line after the text says it did not come through and that the answer is above, in the
 * language of their reply, and they are never left waiting on it. One read off their own voice note
 * is a copy they can do without, and goes unsaid as before. Never throws.
 */
async function missed(
  turn: TurnAttributes,
  reason: VoiceReplyReason,
  written: string
) {
  if (reason !== "voice_in") {
    try {
      const { plane } = await productionComposition.source.effective();
      const line = fixedLineIn(
        written,
        plane.copy.voice.missedIn,
        plane.copy.voice.missed
      );
      await sendOwed({
        conversationId: turn.conversationId,
        conversation: turn.conversation,
        market: turn.market,
        subjectHash: turn.subjectHash,
        turnKey: turn.turnKey,
        key: `${turn.turnKey}:voice:missed`,
        body: line,
        bubbles: [line],
      });
    } catch (cause) {
      logFailure("voice reply missed", cause);
    }
  }
  return counted(turn, reason, "failed");
}

/**
 * The turn's answer, as a voice note after the text. Only words that went out on this turn and
 * landed, which the output guard has already passed, and never a turn that asked them something,
 * since their next message answers that. Once per turn, whichever replica settles it. It never
 * throws: a voice note that does not go leaves them with the text they already have, and one they
 * asked for, or set on, is said not to have come through (`missed`, C9).
 */
export async function sayItToo(
  turn: TurnAttributes,
  reason: VoiceReplyReason
): Promise<VoiceOutcome> {
  let written = "";
  try {
    if (await turnAskedSomething(db, turn.turnKey)) {
      return counted(turn, reason, "asked_something");
    }
    // It would land ahead of the text it says, which waits on a provider.
    if (await turnHasHeldBack(db, turn.turnKey)) {
      return counted(turn, reason, "held_back");
    }
    written = (await repliesOfTurn(db, turn.turnKey)).join("\n");
    const spoken = spokenForm(written);
    if (!spoken) return counted(turn, reason, "nothing_to_say");
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.voice;
    const words = spoken.cut
      ? `${spoken.text} ${fixedLineIn(written, copy.restIn, copy.rest)}`
      : spoken.text;
    const stack = productionComposition.stackFor(turn.market);
    const ctl = ctlFor(turn);
    const capabilities = await stack.channel
      .capabilities(turn.conversation, ctl)
      .catch(() => undefined);
    if (!capabilities || !takesVoiceNotes(capabilities)) {
      return counted(turn, reason, "no_bubble");
    }
    const key = `${turn.turnKey}:voice`;
    const reserved = await reserveOutboundMessage(db, {
      conversationId: turn.conversationId,
      channel: turn.channel,
      idempotencyKey: key,
      turnKey: turn.turnKey,
      body: words,
    });
    if (reserved === undefined) return counted(turn, reason, "already");
    try {
      const file = await renderVoiceReply(
        {
          text: words,
          formats: capabilities.voiceNote.formats,
          language: speechLanguageOf(words),
          // Softly on a hard day, brightly on good news: how we speak, never a reading of their
          // voice (the EQ round, section 2.5).
          delivery: deliveryFor(turn.eqMode),
        },
        { voice: stack.voice, media: stack.media },
        ctl
      );
      // The vendor asks that a listener is told it is an AI voice: under it where the channel
      // shows that, and once, before the first, where it does not (VR3).
      const caption = capabilities.voiceNote.captions
        ? fixedLineIn(written, copy.captionIn, copy.caption)
        : undefined;
      if (!caption) {
        const first = fixedLineIn(written, copy.firstIn, copy.first);
        await sendOwed({
          conversationId: turn.conversationId,
          conversation: turn.conversation,
          market: turn.market,
          subjectHash: turn.subjectHash,
          turnKey: turn.turnKey,
          key: firstVoiceKey,
          body: first,
          bubbles: [first],
        });
      }
      // Its length, where the audio said, so the bubble shows it (CV-8, decision KB8).
      const durationSeconds =
        file.durationMs === undefined ? undefined : file.durationMs / 1000;
      const outcome = await stack.channel.sendVoice(
        turn.conversation,
        { name: file.name, mediaType: file.mediaType, bytes: file.bytes },
        caption
          ? { idempotencyKey: key, caption, durationSeconds }
          : { idempotencyKey: key, durationSeconds },
        ctl
      );
      const landed = outcome.mode === "native" || outcome.mode === "degraded";
      await finishOutboundMessage(
        db,
        reserved,
        landed ? "sent" : "failed",
        "id" in outcome && outcome.id ? [outcome.id] : []
      );
      return landed
        ? counted(turn, reason, "landed")
        : await missed(turn, reason, written);
    } catch (cause) {
      // Past its time (speech, a transcode and the upload in 45 s) or failed.
      logFailure("voice reply", cause);
      await finishOutboundMessage(db, reserved, "failed").catch(onRecordFailed);
      return await missed(turn, reason, written);
    }
  } catch (cause) {
    logFailure("voice reply", cause);
    return await missed(turn, reason, written);
  }
}
