/**
 * Narration, sound effects, music and a cleaned-up recording, each sent to them as a track that
 * plays in the chat (the files-and-media round, B5; decisions MNS1 to MNS6):
 *
 * - `make_audio`: their words read as an MP3 by the deployment's voice or a listed stock voice.
 * - `make_sound`: a sound effect up to 30 s, or music up to 2 minutes, always instrumental and
 *   never anyone's music. One tool for both, so a turn carries fewer tool words (MNS6).
 * - `clean_audio`: a recording they sent, with the background taken out, up to 10 minutes.
 *
 * Every file is labelled as made by AI in its title, its tags and its caption (VS3), by code. No
 * voice is cloned or imitated: a voice is a label from the settings' list, so no argument can name
 * any other. Each is reversible and goes to them alone, behind its own switch (FD1).
 *
 * Only a checked description of a sound reaches the vendor (the sound round, SNB): each prompt goes
 * through `describedSound` with what was said in the conversation lately. Where the market makes
 * sound, a narration can carry a soft bed under it, only when asked, mixed in the code machine
 * ([Review R6]); without one no machine is opened, so a narration is as fast as before.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { audioMaking, madeVideo } from "@config/settings";
import type { SoundOutcome } from "@core/media/made-sound";
import {
  bedNote,
  cleanRecording,
  makeMusic,
  makeSoundEffect,
  narrationWithBed,
} from "@core/media/made-sound";
import type { MadeAudio } from "@core/media/narration";
import {
  audioDelivery,
  makeNarration,
  unavailableHere,
} from "@core/media/narration";
import { sniffMedia } from "@core/media/sniff";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AudioContainer } from "@core/ports/media";
import { soundFailureCodes } from "@core/ports/sound";
import { speechLanguageOf } from "@core/turn/voice-reply";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { featureOn } from "@agent/lib/commerce/buyer";
import { openRecipeMachine } from "@agent/lib/compute/recipe-machine";
import { recipeMachine } from "@agent/lib/compute/recipe-runs";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import { findOriginal, readOriginal } from "@agent/lib/media/originals";
import {
  describeWith,
  recentSaid,
  reusingSound,
  videoMachineOf,
} from "@agent/lib/media/sound-checks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import { stockVoices } from "@agent/lib/registry/copy-slots";

const cleanAudioWords = toolWords("tool/clean-audio");

/** A tool call's context, as each tool here is handed it. */
type CallContext = Parameters<typeof turnStack>[0] & {
  readonly callId: string;
  readonly abortSignal?: AbortSignal | undefined;
};

const limits = {
  ...audioMaking,
  titleMaxChars: audioMaking.narration.titleMaxChars,
};

const notHere = {
  made: false,
  note: "This can only be made in a conversation with the person themselves.",
};

/** Sends a made track to them alone, kept like any made file, and says how it went. */
async function sendTrack(
  context: CallContext,
  made: MadeAudio,
  label: string,
  also = ""
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return notHere;
  const userId = await conversationUserId(db, turn.conversationId);
  if (!userId) return { made: false, note: "Say it could not be done." };
  const { stack, ctl } = await turnStack(context);
  const call = ctl(context.abortSignal);
  const kept = await keepMadeFile({
    stack,
    ctl: call,
    conversationId: turn.conversationId,
    userId,
    market: turn.market,
    kind: "document",
    file: made.file,
    title: made.title,
  });
  const outcome = await sendMadeFile({
    stack,
    ctl: call,
    conversation: turn.conversation,
    file: made.file,
    kept,
    // The visible half of the label, every time (VS3).
    caption: made.caption,
    idempotencyKey: `${turn.turnKey}:${label}:${context.callId}`,
    // A track plays in the chat; a link to a store would not.
    toStore: false,
    delivery: audioDelivery(made),
  });
  return landed(outcome)
    ? {
        made: true,
        sent: true,
        minutes: Math.round(((made.durationSeconds ?? 0) / 60) * 10) / 10,
        note: `It has gone to them, labelled as made with AI. A few words at most.${also === "" ? "" : ` ${also}`}`,
      }
    : {
        made: true,
        sent: false,
        note: "It was made but could not be sent here. Say so plainly.",
      };
}

/** What a failure means to them, in one plain line for the model to pass on. */
function failedNote(cause: unknown, what: string) {
  if (cause instanceof EmptyChainError || unavailableHere(cause)) {
    return {
      made: false,
      note: `Making ${what} is not available where this person is. Say so plainly.`,
    };
  }
  if (cause instanceof PortError && cause.code === soundFailureCodes.refused) {
    return {
      made: false,
      note: "The service would not make that. Say so, and offer something else.",
    };
  }
  return {
    made: false,
    note: `The ${what} could not be made just now. Say so plainly.`,
  };
}

/** A refusal before anything was sent, as a short note. */
function refusalNote(outcome: Exclude<SoundOutcome, { ok: true }>) {
  switch (outcome.why) {
    case "empty":
      return "There was nothing to read. Ask what they want read.";
    case "too_long":
      return "parts" in outcome
        ? `Too long for one file: offer it as ${String(outcome.parts)} files, then make each with part 1, 2 and so on.`
        : `That is over the ${String(outcome.maxSeconds)} s limit. Offer that length instead.`;
    case "too_short":
      return `The shortest is ${String(outcome.minSeconds)} s.`;
    case "no_such_part":
      return `It has ${String(outcome.parts)} parts only.`;
    case "voice_not_listed":
      return outcome.labels.length === 0
        ? "Only the usual voice is available. No other voice, and never anyone's own."
        : `Only these voices: ${outcome.labels.join(", ")}. Never anyone's own or a real person's.`;
    case "prompt_too_long":
      return `Describe it in under ${String(outcome.maxChars)} characters.`;
    case "names_music":
      return "Music can't copy a real artist, song or soundtrack. Offer a mood, genre, instruments and tempo instead.";
    case "imitates_person":
      return "A sound can't be a real person's voice. Offer one described by what makes it instead.";
    case "not_a_description":
      return outcome.how === "words"
        ? "It repeats words said in the chat. Describe the sound afresh, only by what makes it and how it sounds, and try once more."
        : "Only a description of the sound itself can be sent, nothing about a person. Offer one.";
    case "unchecked":
      return "The request could not be checked just now, so nothing was made. Say so plainly.";
    case "not_mp3":
    case "ran_long":
    case "unreadable":
      return "What came back could not be used. Say it could not be made just now.";
    default:
      return "It could not be made. Say so plainly.";
  }
}

/**
 * make_audio's seed: the one that names those voices, in its slot, or the one for no choice. Its
 * parameters' words are the same in both. The voices are the settings' reviewed words, slot text
 * from the control plane's own file (the registry release, PRG210).
 */
const makeAudioSeed =
  stockVoices === undefined
    ? { id: "tool/make-audio.no-voices" as const, values: undefined }
    : { id: "tool/make-audio" as const, values: { voices: stockVoices } };
const makeAudioWords = toolWords(makeAudioSeed.id, makeAudioSeed.values);

const narrationInput = z.object({
  text: z.string().trim().min(1).max(200_000),
  title: z.string().trim().max(80).optional(),
  style: z.enum(["fast", "expressive"]).default("fast"),
  part: z.number().int().min(1).max(50).optional(),
});

/** A voice to choose only where the founders listed some, so its words cost nothing otherwise. */
const narrationSchema =
  audioMaking.narration.voices.length > 0
    ? narrationInput.extend({ voice: z.string().trim().max(40).optional() })
    : narrationInput;

/** The voice asked for, read the same way whichever schema the tool was built with. */
const chosenVoice = z.object({ voice: z.string().optional() });

/** A soft bed under the narration, offered only where the market makes sound ([Review R6]). */
const bedField = {
  music: z
    .string()
    .trim()
    .min(1)
    .max(madeVideo.sound.promptMaxChars)
    .optional()
    .describe(makeAudioWords.parameter("music")),
};
const narrationWithMusic =
  audioMaking.narration.voices.length > 0
    ? narrationInput.extend({
        voice: z.string().trim().max(40).optional(),
        ...bedField,
      })
    : narrationInput.extend(bedField);

/** The bed asked for, read the same way whichever schema the tool was built with. */
const chosenBed = z.object({ music: z.string().optional() });

const makeAudioTool = (withBed: boolean) =>
  registeredTool(
    makeAudioSeed.id,
    {
      inputSchema: withBed ? narrationWithMusic : narrationSchema,
      execute: (input, context) => narrate(input, context, withBed),
    },
    makeAudioSeed.values
  );

async function narrate(
  input: z.infer<typeof narrationInput>,
  context: CallContext,
  withBed: boolean
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return notHere;
  const { stack, ctl } = await turnStack(context);
  const call = ctl(context.abortSignal);
  try {
    const outcome = await makeNarration(
      {
        text: input.text,
        title: input.title,
        voice: chosenVoice.parse(input).voice,
        style: input.style,
        part: input.part,
        language: speechLanguageOf(input.text),
      },
      stack.voice,
      audioMaking.narration,
      withLimit(call, audioMaking.narration.ms)
    );
    if (!outcome.ok) return { made: false, note: refusalNote(outcome) };
    const music = withBed ? chosenBed.parse(input).music : undefined;
    if (music === undefined)
      return await sendTrack(context, outcome.made, "narration");
    const recent = await recentSaid(db, turn.conversationId).catch(
      (cause: unknown) => {
        logFailure("narration bed recent", cause);
        return undefined;
      }
    );
    const machineSpec = recipeMachine(turn.market);
    const bedded =
      recent === undefined
        ? { made: outcome.made, bed: "left_out" as const }
        : await narrationWithBed(
            { narration: outcome.made, words: input.text, music, recent },
            {
              // The same bed asked again here is the one already made (SNY5).
              sound: reusingSound(turn.conversationId, stack.sound),
              describe: describeWith(stack.llm, turn.conversation.channel, () =>
                turnPrompts(turn)
              ),
              machine: async () => {
                if (machineSpec === undefined) return undefined;
                const opened = await openRecipeMachine({
                  compute: machineSpec.compute,
                  template: machineSpec.template,
                  limits: machineSpec.limits,
                  runKey: `${turn.turnKey}:make_audio:${context.callId}`,
                  ctl: call,
                });
                return opened.outcome === "open"
                  ? {
                      machine: videoMachineOf(opened.machine),
                      close: opened.close,
                    }
                  : undefined;
              },
            },
            {
              ...audioMaking,
              promptMaxChars: madeVideo.sound.promptMaxChars,
            },
            withLimit(call, audioMaking.music.ms)
          );
    return await sendTrack(
      context,
      bedded.made,
      "narration",
      bedNote(bedded, audioMaking.narrationBed.maxSeconds)
    );
  } catch (cause) {
    logFailure("make narration", cause);
    return failedNote(cause, "narration");
  }
}

const makeSound = registeredTool("tool/make-sound", {
  inputSchema: z.object({
    kind: z.enum(["effect", "music"]),
    prompt: z.string().trim().min(1).max(audioMaking.music.promptMaxChars),
    seconds: z.number().optional(),
    loop: z.boolean().optional(),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return notHere;
    const { stack, ctl } = await turnStack(context);
    const call = ctl(context.abortSignal);
    // The kind's question and the description's in one call; no answer is a refusal (SNB, MNS3).
    const describe = describeWith(stack.llm, turn.conversation.channel, () =>
      turnPrompts(turn)
    );
    // What was said lately, to check against: unreadable, and nothing is sent (fail closed).
    const recent = await recentSaid(db, turn.conversationId).catch(
      (cause: unknown) => {
        logFailure("sound recent", cause);
        return undefined;
      }
    );
    if (recent === undefined)
      return {
        made: false,
        note: refusalNote({ ok: false, why: "unchecked" }),
      };
    if (input.kind === "effect") {
      try {
        const outcome = await makeSoundEffect(
          {
            prompt: input.prompt,
            seconds: input.seconds ?? audioMaking.soundEffect.defaultSeconds,
            loop: input.loop,
            recent,
          },
          { sound: stack.sound, describe },
          limits,
          withLimit(call, audioMaking.soundEffect.ms)
        );
        if (!outcome.ok) return { made: false, note: refusalNote(outcome) };
        return await sendTrack(context, outcome.made, "sound-effect");
      } catch (cause) {
        logFailure("make sound effect", cause);
        return failedNote(cause, "sound effect");
      }
    }
    try {
      const outcome = await makeMusic(
        {
          prompt: input.prompt,
          seconds: input.seconds ?? audioMaking.music.defaultSeconds,
          recent,
        },
        { sound: stack.sound, describe },
        limits,
        withLimit(call, audioMaking.music.ms)
      );
      if (!outcome.ok) return { made: false, note: refusalNote(outcome) };
      return await sendTrack(context, outcome.made, "music");
    } catch (cause) {
      logFailure("make music", cause);
      return failedNote(cause, "music");
    }
  },
});

/** The sound's container, from the bytes: a film's sound comes out as a voice note's does (AC3). */
function containerOf(bytes: Uint8Array): AudioContainer | undefined {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family === "audio") return sniffed.container;
  if (sniffed.family === "mp4") return "m4a";
  if (sniffed.family === "video" && sniffed.container === "ogg") return "ogg";
  return undefined;
}

const cleanAudio = registeredTool("tool/clean-audio", {
  inputSchema: z.object({
    file: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .describe(cleanAudioWords.parameter("file")),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return notHere;
    const { stack, ctl } = await turnStack(context);
    const call = ctl(context.abortSignal);
    try {
      const found = await findOriginal(
        turn.conversationId,
        input.file,
        stack.blob,
        call
      ).catch(() => undefined);
      if (
        found === undefined ||
        (found.kind !== "audio" && found.kind !== "video")
      ) {
        return {
          made: false,
          note: "That is not a recording kept here. Use its kept name exactly; if it was too large for the chat, offer request_upload_link.",
        };
      }
      if (found.bytes > audioMaking.cleaning.maxInputBytes) {
        return {
          made: false,
          note: "That file is too large to clean here. Say so plainly.",
        };
      }
      const bytes = new Uint8Array(await readOriginal(found, stack.blob, call));
      const container = containerOf(bytes);
      if (container === undefined) {
        return {
          made: false,
          note: "Its sound could not be read. Say so plainly.",
        };
      }
      const outcome = await cleanRecording(
        { bytes, container, name: input.file },
        { media: stack.media, sound: stack.sound },
        limits,
        withLimit(call, audioMaking.cleaning.ms)
      );
      if (!outcome.ok) return { made: false, note: refusalNote(outcome) };
      return await sendTrack(context, outcome.made, "cleaned");
    } catch (cause) {
      logFailure("clean audio", cause);
      return failedNote(cause, "cleaned recording");
    }
  },
});

/** The call's own signal, cut short at `ms`. */
function withLimit(call: Ctl, ms: number): Ctl {
  return {
    ...call,
    signal: AbortSignal.any([call.signal, AbortSignal.timeout(ms)]),
  };
}

/** Built once each: with a bed for a market that makes sound, and without ([Review R6]). */
const audioTools = {
  withBed: makeAudioTool(true),
  plain: makeAudioTool(false),
};

export default defineDynamic((context) => {
  const turn = turnAttributes(context.session.auth);
  return turn
    ? resolveModeTools(context, {
        interactive: withSwitchOn(turn.market, {
          make_audio: featureOn(turn.market, "soundMaking")
            ? audioTools.withBed
            : audioTools.plain,
          make_sound: makeSound,
          clean_audio: cleanAudio,
        }),
      })
    : null;
});
