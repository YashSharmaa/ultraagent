/**
 * Simple mode (wave 9, 9A; bet F4, decision CR6): big buttons, short answers and every answer spoken
 * too, in Hindi, Hinglish or English, theirs to turn on and off. It sets their spoken replies to
 * "always" (VR1), so the turn's own voice note says each answer, and a care reminder goes with a
 * voice note of its own. The turn reads the mode from `agent/instructions/45-simple-mode.ts`.
 */
import { productionComposition } from "@compose/production";
import { canMakeVoiceBubble, renderVoiceReply } from "@core/media/speech";
import type { CareLanguage } from "@core/circles/copy";
import { fixedLineIn } from "@core/turn/language";
import { speechLanguageOf } from "@core/turn/voice-reply";
import { db } from "@db";
import { careSettingsOf, saveCareSettings } from "@db/services/circles";
import { recordVoiceSetting } from "@db/services/voice-replies";
import { auditLater, logFailure } from "../messaging/trace";
import type { Chat } from "./reach";

export async function simpleModeOf(userId: string) {
  const row = await careSettingsOf(db, userId).catch(() => undefined);
  return row?.simpleMode === true
    ? { on: true as const, language: row.language }
    : { on: false as const };
}

/**
 * On, in a language, or off, for the person themselves in their own chat. Spoken replies follow it:
 * always while it is on, back to the default once it is off.
 */
export async function setSimpleMode(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly on: boolean;
  readonly language: CareLanguage;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}) {
  await saveCareSettings(db, {
    userId: input.userId,
    simpleMode: input.on,
    language: input.language,
    now: input.now,
  });
  await recordVoiceSetting(db, {
    conversationId: input.conversationId,
    setting: input.on ? "always" : "auto",
  });
  auditLater({
    type: "consent.recorded",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "simple_mode", id: input.userId },
    reasonCode: input.on
      ? `simple_mode_on.${input.language}`
      : "simple_mode_off",
  });
}

/**
 * A line of ours said out loud too, as a voice note after it, for someone in simple mode, where the
 * market lets spoken replies run and the channel has a voice bubble. The AI voice is named as the
 * vendor asks (VR3). Never throws: the words have gone already.
 */
export async function speakToo(chat: Chat, key: string, text: string) {
  try {
    const stack = productionComposition.stackFor(chat.market);
    const ctl = {
      market: chat.market,
      signal: AbortSignal.timeout(30_000),
      correlationHash: chat.subjectHash,
    };
    const allowed =
      (await stack
        .authorize({ port: "voice", features: ["voiceReplies"] }, ctl)
        .then(({ outcome }) => outcome === "allow")
        .catch(() => false)) &&
      (await stack.available("voice", ctl).catch(() => false));
    if (!allowed) return false;
    const capabilities = await stack.channel
      .capabilities(chat.conversation, ctl)
      .catch(() => undefined);
    if (
      !capabilities ||
      capabilities.group.member ||
      capabilities.voiceNote.out === "none" ||
      !canMakeVoiceBubble(capabilities.voiceNote.formats)
    ) {
      return false;
    }
    const file = await renderVoiceReply(
      {
        text,
        formats: capabilities.voiceNote.formats,
        language: speechLanguageOf(text),
      },
      { voice: stack.voice, media: stack.media },
      ctl
    );
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.voice;
    await stack.channel.sendVoice(
      chat.conversation,
      file,
      {
        idempotencyKey: `${key}:voice`,
        caption: capabilities.voiceNote.captions
          ? fixedLineIn(text, copy.captionIn, copy.caption)
          : undefined,
      },
      ctl
    );
    return true;
  } catch (cause) {
    logFailure("circle voice", cause);
    return false;
  }
}
