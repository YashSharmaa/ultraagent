/**
 * `make_video`: their photos as a short vertical video with a narration, captions and the AI label
 * (the files-and-media round, B6; decisions MMV1 to MMV3). The photos are the ones kept for code
 * (HX14), by the names the turn's context gave them. The narration is read by a listed stock voice
 * or the deployment's own (never a clone), its captions are timed from its own transcript, the code
 * machine makes the video with its network denied (`sandbox-media slideshow`), and a vision model
 * looks at six stills before anything is sent; if it cannot look, nothing goes. "Made with AI" is
 * burned into the corner, in the file's comment tag and in the caption (VS3).
 *
 * GIFs, burned-in captions on their own clip, a 9:16 reframe and loudness or noise fixes are code
 * jobs (the media skill's recipes); a HyperFrames video waits for the `video` bundle (MMV4).
 *
 * Where the market has `soundMaking` on, the tool also takes a soft music bed and up to
 * `madeVideo.sound.maxEffects` sound effects, each described only by the sound and checked before
 * it goes (the sound round, SNB). `madeVideo.sound.byDefault` says whether the model adds them
 * unprompted or only when asked; "no music" or "no sound" always leaves them out (SNB1).
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { audioMaking, madeVideo } from "@config/settings";
import { mediaLimits } from "@core/media/limits";
import {
  lookInBatches,
  makeSlideshowVideo,
  soundNote,
  stillsQuestion,
} from "@core/media/made-video";
import { unavailableHere } from "@core/media/narration";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { openRecipeMachine } from "@agent/lib/compute/recipe-machine";
import { recipeMachine } from "@agent/lib/compute/recipe-runs";
import { featureOn } from "@agent/lib/commerce/buyer";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import { findOriginal, readOriginal } from "@agent/lib/media/originals";
import {
  describeWith,
  recentSaid,
  reusingSound,
  videoMachineOf,
} from "@agent/lib/media/sound-checks";
import { inGroupChat, turnAttributes } from "@agent/lib/messaging/attributes";
import { jsonIn } from "@agent/lib/messaging/action-cards";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

/**
 * make_video's seed with sound, by a setting the founders can turn down ([Review R7]): the one that
 * adds a music bed and effects unprompted, or the one that adds them only when asked. Each names
 * how many effects it takes in its slot; their parameters' words are the same.
 */
function soundSeedFor(byDefault: boolean) {
  return byDefault
    ? ("tool/make-video.sound" as const)
    : ("tool/make-video.sound-asked" as const);
}

const soundSeed = soundSeedFor(madeVideo.sound.byDefault);
const soundValues = { max_effects: madeVideo.sound.maxEffects };
const makeVideoSoundWords = toolWords(soundSeed, soundValues);

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

const lookSchema = z.object({
  ok: z.boolean(),
  problem: z.string().max(200).optional(),
});

/** The vision model's look; any failure to look counts as not fit to send (fail closed). */
function lookWith(stack: Stack, inGroup: boolean) {
  return async (stills: readonly Uint8Array[], ctl: Ctl) => {
    const answer = await stack.llm
      .complete(
        {
          route: "coordinator",
          maxOutputTokens: madeVideo.lookMaxOutputTokens,
          // Made in a group, it stays on OpenAI alone (BV1, MFV3).
          inGroup,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: stillsQuestion },
                ...stills.map((bytes) => ({
                  type: "image" as const,
                  mediaType: "image/jpeg",
                  bytes,
                  detail: "low" as const,
                })),
              ],
            },
          ],
        },
        {
          ...ctl,
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(madeVideo.lookMs),
          ]),
        }
      )
      .catch((cause: unknown) => {
        logFailure("made video look", cause);
        return undefined;
      });
    const read =
      answer === undefined ? undefined : jsonIn(answer.text, lookSchema);
    return read ?? { ok: false, problem: "the stills could not be checked" };
  };
}

const notes = {
  no_photos: "Name the photos by their kept names, exactly as given.",
  too_many_photos: `At most ${String(madeVideo.maxPhotos)} photos. Ask which to use.`,
  photo_too_large: "A photo is too large. Ask for a smaller one.",
  empty: "Write the narration first.",
  too_long: `The narration runs past ${String(madeVideo.maxSeconds)} seconds. Offer a shorter one.`,
  voice_not_listed: "That voice is not one of the listed voices.",
  machine_failed: "The video could not be made just now. Say so plainly.",
  looks_wrong:
    "The video did not look right, so it was not sent. Say so plainly.",
} as const;

const videoInput = z.object({
  photos: z
    .array(z.string().trim().min(1).max(80))
    .min(1)
    .max(madeVideo.maxPhotos),
  narration: z.string().trim().min(1).max(madeVideo.narrationMaxChars),
  title: z.string().trim().max(60).optional(),
  voice: z.string().trim().max(40).optional(),
});

/** A sound's description, only by the sound: never an artist, a song, a name or their words. */
const soundWords = z.string().trim().min(1).max(madeVideo.sound.promptMaxChars);

/** The sound a video may carry, offered only where the market makes sound (SNB). */
const videoWithSound = videoInput.extend({
  music: soundWords.optional().describe(makeVideoSoundWords.parameter("music")),
  effects: z
    .array(
      z.object({
        sound: soundWords,
        photo: z.number().int().min(1).max(madeVideo.maxPhotos),
        whole: z
          .boolean()
          .optional()
          .describe(makeVideoSoundWords.parameter("effects.whole")),
      })
    )
    .max(madeVideo.sound.maxEffects)
    .optional(),
});

/** The sound asked for, read the same way whichever schema the tool was built with. */
const askedSound = videoWithSound.pick({ music: true, effects: true });

const makeVideoTool = (withSound: boolean) =>
  registeredTool(
    withSound ? soundSeed : "tool/make-video",
    {
      inputSchema: withSound ? videoWithSound : videoInput,
      async execute(input, context) {
        const turn = turnAttributes(context.session.auth);
        if (!turn)
          return {
            made: false,
            note: "A video can only be made in a conversation with the person themselves.",
          };
        const userId = await conversationUserId(db, turn.conversationId);
        if (!userId) return { made: false, note: "Say it could not be done." };
        const machineSpec = recipeMachine(turn.market);
        if (machineSpec === undefined)
          return {
            made: false,
            note: "Making videos is not available here. Say so plainly.",
          };
        const { stack, ctl } = await turnStack(context);
        const call = ctl(context.abortSignal);
        const job: Ctl = {
          ...call,
          signal: AbortSignal.any([
            call.signal,
            AbortSignal.timeout(madeVideo.machineMs),
          ]),
        };
        const photos: Uint8Array[] = [];
        for (const name of input.photos) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One photo at a time, in their order.
          const found = await findOriginal(
            turn.conversationId,
            name,
            stack.blob,
            call
          ).catch(() => undefined);
          if (found?.kind !== "image")
            return {
              made: false,
              note: `"${name}" is not a photo kept here. Use the kept names exactly.`,
            };
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          const bytes = await readOriginal(found, stack.blob, call);
          photos.push(new Uint8Array(bytes));
        }
        const opened = await openRecipeMachine({
          compute: machineSpec.compute,
          template: machineSpec.template,
          limits: machineSpec.limits,
          runKey: `${turn.turnKey}:make_video:${context.callId}`,
          ctl: job,
        });
        if (opened.outcome !== "open") {
          return {
            made: false,
            note:
              opened.outcome === "queued"
                ? "The video maker is busy. Offer to try again in a minute."
                : "Making videos is not available here. Say so plainly.",
          };
        }
        // Sound only where this market makes it, and only with what was said lately to check against;
        // a conversation that cannot be read back sends no description at all (fail closed).
        const sound = withSound ? askedSound.parse(input) : {};
        const asked =
          sound.music !== undefined || (sound.effects?.length ?? 0) > 0;
        const recent = asked
          ? await recentSaid(db, turn.conversationId).catch(
              (cause: unknown) => {
                logFailure("made video recent", cause);
                return undefined;
              }
            )
          : [];
        try {
          const outcome = await makeSlideshowVideo(
            {
              photos,
              narration: input.narration,
              title: input.title,
              voice: input.voice,
              style: "fast",
              sound: asked ? { ...sound, recent: recent ?? [] } : undefined,
            },
            {
              voice: stack.voice,
              machine: videoMachineOf(opened.machine),
              // No call carries more than three files, so six stills go in two looks (SNX5).
              look: lookInBatches(
                lookWith(stack, inGroupChat(context.session.auth)),
                mediaLimits.filesKeptOnACall
              ),
              // The same sound asked again here is the one already made (SNY5).
              sound:
                recent === undefined
                  ? undefined
                  : reusingSound(turn.conversationId, stack.sound),
              describe:
                recent === undefined
                  ? undefined
                  : describeWith(stack.llm, turn.conversation.channel, () =>
                      turnPrompts(turn)
                    ),
            },
            {
              ...madeVideo,
              narration: {
                maxChars: audioMaking.narration.maxChars,
                titleMaxChars: audioMaking.narration.titleMaxChars,
                voices: audioMaking.narration.voices,
              },
              check: audioMaking,
            },
            job
          );
          if (!outcome.ok) return { made: false, note: notes[outcome.why] };
          const { made } = outcome;
          const kept = await keepMadeFile({
            stack,
            ctl: call,
            conversationId: turn.conversationId,
            userId,
            market: turn.market,
            kind: "document",
            file: { ...made.file, format: "mp4" },
            title: input.title ?? "Made video",
          });
          const sent = await sendMadeFile({
            stack,
            ctl: call,
            conversation: turn.conversation,
            file: made.file,
            kept,
            caption: made.caption,
            idempotencyKey: `${turn.turnKey}:make_video:${context.callId}`,
            toStore: false,
          });
          return {
            made: true,
            sent: landed(sent),
            seconds: Math.round(made.seconds),
            note: [
              landed(sent)
                ? "The video has gone to them with its AI label. One short line at most."
                : "It was made but could not be sent here. Say so.",
              made.captioned
                ? ""
                : "No captions: no timed transcript here. Say so in a few words.",
              soundNote(made.soundLeftOut),
            ]
              .filter((line) => line !== "")
              .join(" "),
          };
        } catch (cause) {
          logFailure("make video", cause);
          const unavailable =
            cause instanceof EmptyChainError || unavailableHere(cause);
          return {
            made: false,
            note: unavailable
              ? "Making videos is not available where this person is. Say so plainly."
              : notes.machine_failed,
          };
        } finally {
          await opened.close();
        }
      },
    },
    withSound ? soundValues : undefined
  );

/** Built once each: with sound for a market that makes it, and without (SNB). */
const videoTools = { sound: makeVideoTool(true), plain: makeVideoTool(false) };

export default defineDynamic((context) => {
  const turn = turnAttributes(context.session.auth);
  return turn
    ? resolveModeTools(context, {
        interactive: withSwitchOn(turn.market, {
          make_video: featureOn(turn.market, "soundMaking")
            ? videoTools.sound
            : videoTools.plain,
        }),
      })
    : null;
});
