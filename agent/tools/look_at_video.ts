/**
 * Ask about a video and get the moment (the files-and-media round, B3; decisions MVQ1 to MVQ7).
 * The video is the one kept for code (HX14), by the name the turn's context gave it.
 *
 * - With no `at`, the index (pass 1): its stills on one picture, each marked with its time, and
 *   what was said in runs a [m:ss] points at. It stays in the conversation, so a later question
 *   reads it again for nothing.
 * - With `at`, the close look (pass 2): two or three sharp stills around each of up to four
 *   moments, a dozen at most, each named by its own time. Only the newest look keeps its pictures
 *   on later calls (`withNewestVideoLookOnly`).
 *
 * What it shows and says is someone else's content: it reaches the model through the connector
 * read (`asConnectorRead`), and nobody in it is named unless it names them.
 */
import { defineDynamic, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { timedRecordings, videoMoments } from "@config/settings";
import {
  cardSeenInStills,
  clock,
  indexVideo,
  indexWords,
  lookAtMoments,
  momentSeconds,
} from "@core/media/video-look";
import { sniffMedia } from "@core/media/sniff";
import { EmptyChainError, PortError } from "@core/ports/common";
import { nameWithDetail } from "@core/ports/llm";
import type { VideoContainer } from "@core/ports/media";
import { findOriginal, readOriginal } from "@agent/lib/media/originals";
import { pictureReaderFor } from "@agent/lib/media/scans";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool } from "@agent/lib/registry/define";

/** What holds the film, from its bytes, never from a name. */
function containerOf(bytes: Uint8Array): VideoContainer | undefined {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family === "mp4") return "mp4";
  if (sniffed.family === "video") return sniffed.container;
  if (sniffed.family === "audio") {
    if (sniffed.container === "webm") return "matroska";
    if (sniffed.container === "ogg") return "ogg";
    if (sniffed.container === "3gp") return "mp4";
  }
  return undefined;
}

/** A look whose stills held a card: no picture goes, and the model is told why (MY1). */
const cardWithheld = {
  words: {
    looked: false,
    note: "A card number is seen in it, so no still can be shown. Say so; never ask them to show the card.",
  },
  pictures: [],
};

const moment = z.union([
  z.string().trim().min(1).max(12),
  z.number().min(0).max(videoMoments.mostSeconds),
]);

const lookAtVideo = registeredTool("tool/look-at-video", {
  inputSchema: z.object({
    file: z.string().trim().min(1).max(80),
    at: z.array(moment).max(videoMoments.look.mostMoments).optional(),
    from: moment.optional(),
    to: moment.optional(),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        words: {
          looked: false,
          note: "Videos can only be looked at in a conversation with the person themselves.",
        },
        pictures: [],
      };
    }
    const { stack, ctl } = await turnStack(context);
    const call = ctl(context.abortSignal);
    /** Read here first, as a photo is: a card seen in any still keeps them all back (MY1). */
    const cardSeenIn = async (
      stills: readonly {
        readonly bytes: Uint8Array;
        readonly mediaType?: "image/jpeg" | "image/png";
      }[]
    ) => {
      const reader = await pictureReaderFor(stack, call);
      return (
        reader !== undefined &&
        cardSeenInStills(
          reader.ocr,
          stills.map((still) => ({
            bytes: still.bytes,
            mediaType: still.mediaType ?? "image/jpeg",
          })),
          call.signal
        )
      );
    };
    const found = await findOriginal(
      turn.conversationId,
      input.file,
      stack.blob,
      call
    ).catch(() => undefined);
    if (found?.kind !== "video") {
      return {
        words: {
          looked: false,
          note: "That is not a video kept here. Use its kept name exactly; if it was too large for the chat, offer request_upload_link.",
        },
        pictures: [],
      };
    }
    if (found.bytes > videoMoments.maxInputBytes) {
      return {
        words: {
          looked: false,
          note: "That video is too large to look at here. Say so, and ask for a shorter clip.",
        },
        pictures: [],
      };
    }
    const moments = (input.at ?? []).map(momentSeconds);
    if (moments.some((value) => value === undefined)) {
      return {
        words: {
          looked: false,
          note: "Give each moment as m:ss, h:mm:ss or seconds.",
        },
        pictures: [],
      };
    }
    try {
      const bytes = new Uint8Array(await readOriginal(found, stack.blob, call));
      const container = containerOf(bytes);
      if (container === undefined) {
        return {
          words: {
            looked: false,
            note: "It could not be opened. Say so plainly.",
          },
          pictures: [],
        };
      }
      if (moments.length > 0) {
        const looked = await lookAtMoments(
          {
            bytes,
            container,
            moments: moments.filter((value) => value !== undefined),
          },
          stack.media,
          videoMoments,
          call
        );
        if (await cardSeenIn(looked.stills)) return cardWithheld;
        const shown = await asConnectorRead(
          context,
          JSON.stringify({
            looked: true,
            length: clock(looked.durationSeconds),
            stills: looked.stills.map(
              (still) => `${clock(still.at)} (near ${clock(still.moment)})`
            ),
            note: "The stills follow in time order, each named by its time. Answer from them and the index's words, cite the time, and say when it rests on the sound, not the picture. Describe people; never name a stranger.",
          })
        );
        return {
          words: shown,
          pictures: looked.stills.map((still) => ({
            name: nameWithDetail(
              `still-${clock(still.at).replaceAll(":", "m")}s`,
              "jpg",
              videoMoments.detail.look
            ),
            base64: Buffer.from(still.bytes).toString("base64"),
          })),
        };
      }
      const from =
        input.from === undefined ? undefined : momentSeconds(input.from);
      const to = input.to === undefined ? undefined : momentSeconds(input.to);
      const index = await indexVideo(
        {
          bytes,
          container,
          range:
            from === undefined && to === undefined
              ? undefined
              : {
                  fromSeconds: from ?? 0,
                  toSeconds: to ?? (from ?? 0) + videoMoments.indexMostSeconds,
                },
        },
        { media: stack.media, voice: stack.voice },
        videoMoments,
        timedRecordings,
        call
      );
      const shown = await asConnectorRead(
        context,
        JSON.stringify({
          looked: true,
          index: indexWords(index),
          heard: index.sound,
          timed: index.timed,
          transcript: index.timed ? index.transcript : index.untimedWords,
          note: [
            "Pick 2 to 4 moments from this and call look_at_video with at to see them sharply before answering about anything small.",
            index.timed
              ? ""
              : index.sound === "heard"
                ? "Its words came with no times: cite a time only from a still."
                : "",
            index.runsOn
              ? `Only ${clock(index.range.fromSeconds)} to ${clock(index.range.toSeconds)} was indexed; for the rest ask which part, and use from and to.`
              : "",
            index.transcriptCut ? "The transcript was cut short here." : "",
            index.cardRemoved ? "A card number read out was taken out." : "",
            index.unsure ? "The transcriber was unsure of parts of it." : "",
            "Describe people; never name a stranger.",
          ]
            .filter((line) => line !== "")
            .join(" "),
        })
      );
      if (index.sheet !== undefined && (await cardSeenIn([index.sheet])))
        return cardWithheld;
      return {
        words: shown,
        pictures:
          index.sheet === undefined
            ? []
            : [
                {
                  name: nameWithDetail(
                    "index",
                    "jpg",
                    videoMoments.detail.index
                  ),
                  base64: Buffer.from(index.sheet.bytes).toString("base64"),
                },
              ],
      };
    } catch (cause) {
      logFailure("look at video", cause);
      const unavailable =
        cause instanceof EmptyChainError ||
        (cause instanceof PortError &&
          (cause.code.startsWith("toggle.") ||
            cause.code === "adapter.unsupported"));
      return {
        words: {
          looked: false,
          note: unavailable
            ? "Looking at videos is not available where this person is. Say so plainly."
            : "The video could not be looked at just now. Say so plainly.",
        },
        pictures: [],
      };
    }
  },
  toModelOutput(output) {
    if (output.pictures.length === 0) return toolOutput.json(output.words);
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(output.words)),
      ...output.pictures.map((picture) =>
        toolOutputPart.file(picture.base64, {
          mediaType: "image/jpeg",
          filename: picture.name,
        })
      ),
    ]);
  },
});

export default defineDynamic((context) => {
  const turn = turnAttributes(context.session.auth);
  return turn
    ? resolveModeTools(context, {
        interactive: withSwitchOn(turn.market, { look_at_video: lookAtVideo }),
      })
    : null;
});
