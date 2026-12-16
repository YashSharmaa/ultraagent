/**
 * The narration lane (the files-and-media round, B5; decisions MNS1 and MNS2), on the real stack in
 * one process: the composition at `internal` with its gate, the real ElevenLabs voice adapter
 * against a fake ElevenLabs in this process, the core's narration, and the real Telegram adapter
 * against a fake Bot API (nobody has agreed to get a message). Checks, each by what the fakes saw:
 *
 * - "narrate this" goes to the voice vendor as one Flash request, and only to ElevenLabs, since
 *   no other voice adapter declares narration;
 * - it arrives by sendAudio, its title ending "(AI voice)", its performer "AI voice", its caption
 *   saying the voice is AI, and the uploaded MP3's own ID3 title ending "(AI voice)";
 * - for testers (the market at `beta`, its `narration` switch off), the switch stops it and nothing
 *   is sent (FD1).
 *
 * The integrator calls `narrationScenario` from `scripts/e2e-telegram.ts`; `run.ts` beside this runs
 * it alone.
 */
import type { JsonObject } from "@core/control-plane/types";
import { readMp3Label } from "@core/media/ai-audio-label";
import { audioDelivery, makeNarration } from "@core/media/narration";
import type { NarrationLimits } from "@core/media/narration";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { VoicePort } from "@core/ports/voice";

export interface SeenCalls {
  callsTo(method: string): readonly {
    readonly params: JsonObject;
    readonly files: Readonly<
      Record<
        string,
        { readonly name: string; readonly bytes: Uint8Array } | undefined
      >
    >;
  }[];
}

/** What the fake ElevenLabs saw, by path and body. */
export interface SeenVoiceCalls {
  readonly seen: readonly {
    readonly url: URL;
    readonly json?: JsonObject | undefined;
  }[];
}

export interface LaneCheck {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** What they asked to hear: our own words, nobody's. */
const laneText =
  "Welcome to the morning brief. Today is clear and mild, with a light breeze by the afternoon. " +
  "Three things are on the list: the quarterly numbers, a call with the design team, and the " +
  "train tickets for Friday. Take a short walk at lunch.";

/** The gate's reasons on a refusal, as codes, or its error's name. */
function reasonsOf(cause: unknown) {
  if (cause instanceof EmptyChainError) {
    return cause.reasons.map((reason) => reason.code).join(", ") || cause.name;
  }
  return cause instanceof Error ? cause.name : "failed";
}

export async function narrationScenario(input: {
  readonly stack: {
    readonly channel: Pick<ChannelPort, "sendFile">;
    readonly voice: Pick<VoicePort, "speak">;
  };
  /** The same composition as testers have it: the market at `beta`, its `narration` switch off. */
  readonly offStack: { readonly voice: Pick<VoicePort, "speak"> };
  readonly fake: SeenCalls;
  readonly vendor: SeenVoiceCalls;
  readonly limits: NarrationLimits;
  readonly conversation: ConversationRef;
  readonly ctl: Ctl;
}): Promise<readonly LaneCheck[]> {
  const { stack, fake, vendor, conversation, ctl } = input;
  const checks: LaneCheck[] = [];
  const before = vendor.seen.length;

  // 1. "Narrate this": one request, to ElevenLabs alone, on its fast model.
  const outcome = await makeNarration(
    { text: laneText, title: "Morning brief", style: "fast" },
    stack.voice,
    input.limits,
    ctl
  );
  const spoken = vendor.seen.slice(before);
  checks.push({
    what: "the narration goes as one Flash request to ElevenLabs, the only voice adapter that declares it",
    ok:
      outcome.ok &&
      spoken.length === 1 &&
      spoken[0]?.url.pathname.startsWith("/v1/text-to-speech/") === true &&
      spoken[0].json?.model_id === "eleven_flash_v2_5" &&
      spoken[0].url.searchParams.get("output_format") === "mp3_44100_128",
    detail: `outcome ${outcome.ok ? "made" : outcome.why}, vendor requests ${String(spoken.length)}`,
  });
  if (!outcome.ok) return checks;

  // 2. It arrives as a track, labelled in its title, its performer, its caption and its tags.
  const sent = await stack.channel.sendFile(
    conversation,
    {
      name: outcome.made.file.name,
      mediaType: outcome.made.file.mediaType,
      bytes: outcome.made.file.bytes,
    },
    {
      ...audioDelivery(outcome.made),
      idempotencyKey: "b5-narration",
      caption: outcome.made.caption,
    },
    ctl
  );
  const audio = fake.callsTo("sendAudio")[0];
  const uploaded = audio?.files.audio?.bytes;
  const tags = uploaded === undefined ? undefined : readMp3Label(uploaded);
  checks.push({
    what: "it arrives by sendAudio with the AI title, performer and caption, and the MP3's own title ends (AI voice)",
    ok:
      sent.mode === "native" &&
      fake.callsTo("sendDocument").length === 0 &&
      audio?.params.title === "Morning brief (AI voice)" &&
      audio.params.performer === "AI voice" &&
      JSON.stringify(audio.params.caption ?? "").includes("AI voice") &&
      tags?.title?.endsWith("(AI voice)") === true &&
      tags.comment === "Made with AI" &&
      tags.aiGenerated === true,
    detail: `outcome ${sent.mode}, sendAudio ${String(fake.callsTo("sendAudio").length)}, title ${JSON.stringify(audio?.params.title ?? null)}, tag "${tags?.title ?? ""}", duration ${JSON.stringify(audio?.params.duration ?? null)}`,
  });

  // 3. With the switch off, the gate stops it before the vendor.
  const offBefore = vendor.seen.length;
  const off = await makeNarration(
    { text: laneText, style: "fast" },
    input.offStack.voice,
    input.limits,
    ctl
  ).then(
    () => "made",
    (cause: unknown) => reasonsOf(cause)
  );
  checks.push({
    what: "for testers, with narration off, the switch stops it and nothing reaches the vendor",
    ok: off.includes("toggle.feature_off") && vendor.seen.length === offBefore,
    detail: `outcome ${off}, vendor requests ${String(vendor.seen.length - offBefore)}`,
  });
  return checks;
}
