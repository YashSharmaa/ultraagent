/**
 * A long recording they sent, heard with its times (the files-and-media round, B2; decisions MTH1
 * to MTH6): a meeting, a lecture or an interview of up to three hours becomes a summary, its
 * action items each at the [mm:ss] it was said, and a transcript file with speakers, plus .srt and
 * .vtt captions when they want them. The recording is the one kept for code (HX14), by the name
 * the turn's context gave it, so a file the chat could not hand over whole comes through our
 * upload link first (`request_upload_link`).
 *
 * The words are other people's speech: they reach the model as data, through the same read as a
 * connector's (`asConnectorRead`), and a voice is "Speaker 2" unless the recording names it. Every
 * time shown is put in by code from the words' own times (`placeNotes`), never one a model wrote.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { timedRecordings } from "@config/settings";
import { cuesOf, srtOf, transcriptText, vttOf } from "@core/media/captions";
import { hearRecording, notesPrompt, placeNotes } from "@core/media/recording";
import type { HeardRecording } from "@core/media/recording";
import { sniffMedia } from "@core/media/sniff";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { AudioContainer } from "@core/ports/media";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { findOriginal, readOriginal } from "@agent/lib/media/originals";
import { inGroupChat, turnAttributes } from "@agent/lib/messaging/attributes";
import { jsonIn } from "@agent/lib/messaging/action-cards";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { callPrompts } from "@agent/lib/registry/call";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const transcribeAudioWords = toolWords("tool/transcribe-audio");

const fileKinds = ["txt", "srt", "vtt"] as const;

/** The sound's container, from the bytes: a film's sound comes out as a voice note's does (AC3). */
function containerOf(bytes: Uint8Array): AudioContainer | undefined {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family === "audio") return sniffed.container;
  if (sniffed.family === "mp4") return "m4a";
  if (sniffed.family === "video" && sniffed.container === "ogg") return "ogg";
  return undefined;
}

const notesSchema = z.object({
  summary: z.string().max(4000),
  actions: z
    .array(
      z.object({
        text: z.string().min(1).max(300),
        run: z.number().int().min(1),
        quote: z.string().max(200).optional(),
      })
    )
    .max(12),
  answer: z.string().max(1000).optional(),
});

/** The transcript file: what it is, the notes, then every run with its time. */
function transcriptFile(
  heard: HeardRecording,
  notes: ReturnType<typeof placeNotes> | undefined
) {
  const head = [
    "Transcript made by AI from the recording. Check anything that matters against the audio.",
    heard.speakersPerPart
      ? "Heard in parts: speakers are numbered within each part."
      : "",
    notes?.summary ? `\nSummary\n${notes.summary}` : "",
    notes && notes.actions.length > 0
      ? `\nAction items\n${notes.actions.map((action) => `[${action.at}] ${action.text}`).join("\n")}`
      : "",
    "\nTranscript",
  ].filter((line) => line !== "");
  const body = heard.timed
    ? transcriptText(heard.transcript.segments)
    : heard.transcript.text;
  return `${head.join("\n")}\n${body}\n`;
}

const transcribeRecording = registeredTool("tool/transcribe-audio", {
  inputSchema: z.object({
    file: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .describe(transcribeAudioWords.parameter("file")),
    speakers: z.boolean().default(true),
    files: z.array(z.enum(fileKinds)).max(3).default(["txt"]),
    ask: z.string().trim().max(500).optional(),
    language: z
      .string()
      .regex(/^[a-z]{2}$/u)
      .optional(),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        heard: false,
        note: "Recordings can only be transcribed in a conversation with the person themselves.",
      };
    }
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) return { heard: false, note: "Say it could not be done." };
    const { stack, ctl } = await turnStack(context);
    const call = ctl(context.abortSignal);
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
        heard: false,
        note: "That is not a recording kept here. Use its kept name exactly; if it was too large for the chat, offer request_upload_link.",
      };
    }
    if (found.bytes > timedRecordings.maxInputBytes) {
      return {
        heard: false,
        note: "That file is too large to transcribe here. Say so, and ask for the sound alone.",
      };
    }
    try {
      const bytes = new Uint8Array(await readOriginal(found, stack.blob, call));
      const container = containerOf(bytes);
      if (container === undefined) {
        return {
          heard: false,
          note: "Its sound could not be read. Say so plainly.",
        };
      }
      const heard = await hearRecording(
        {
          bytes,
          container,
          speakers: input.speakers,
          languageHints:
            input.language === undefined ? undefined : [input.language],
        },
        { media: stack.media, voice: stack.voice },
        timedRecordings,
        call
      );
      if (heard.transcript.text.trim() === "") {
        return {
          heard: false,
          note: "No words were heard in it. Say so plainly.",
        };
      }
      let notes: ReturnType<typeof placeNotes> | undefined;
      if (heard.timed) {
        // The notes' system text is a seed (registry batch 2). Where this process cannot read the
        // registry, `callPrompts` serves the deployed seeds (PRG47); any other failure here, as a
        // failed call does, leaves the recording without notes.
        const written = await callPrompts(call)
          .then((prompts) => {
            const prompt = notesPrompt(prompts, {
              segments: heard.transcript.segments,
              maxChars: timedRecordings.notesMaxChars,
              ask: input.ask,
            });
            return stack.llm.complete(
              {
                route: "coordinator",
                maxOutputTokens: timedRecordings.notesMaxOutputTokens,
                // Heard in a group, it stays on OpenAI alone (BV1, MFV3).
                inGroup: inGroupChat(context.session.auth),
                messages: [
                  {
                    role: "system",
                    content: [{ type: "text", text: prompt.system }],
                  },
                  {
                    role: "user",
                    content: [{ type: "text", text: prompt.user }],
                  },
                ],
              },
              {
                ...call,
                signal: AbortSignal.any([
                  call.signal,
                  AbortSignal.timeout(timedRecordings.notesMs),
                ]),
              }
            );
          })
          .catch((cause: unknown) => {
            logFailure("recording notes", cause);
            return undefined;
          });
        const parsed =
          written === undefined ? undefined : jsonIn(written.text, notesSchema);
        notes =
          parsed === undefined
            ? undefined
            : placeNotes(parsed, heard.transcript);
      }
      const durationMs = heard.transcript.durationMs ?? 0;
      const wanted = heard.timed
        ? [...new Set<(typeof fileKinds)[number]>(["txt", ...input.files])]
        : (["txt"] as const);
      const cues = heard.timed
        ? cuesOf(heard.transcript.words, timedRecordings.captions, durationMs)
        : [];
      const contents = {
        txt: () => transcriptFile(heard, notes),
        srt: () => srtOf(cues),
        vtt: () => vttOf(cues),
      };
      const mediaTypes = {
        txt: "text/plain",
        srt: "application/x-subrip",
        vtt: "text/vtt",
      } as const;
      const sent: string[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- One file after another, in the order listed. */
      for (const kind of wanted) {
        const file = {
          name: `transcript.${kind}`,
          mediaType: mediaTypes[kind],
          bytes: new TextEncoder().encode(contents[kind]()),
          format: kind,
        };
        const kept = await keepMadeFile({
          stack,
          ctl: call,
          conversationId: turn.conversationId,
          userId,
          market: turn.market,
          kind: "document",
          file,
          title: `Transcript (${kind})`,
        });
        const outcome = await sendMadeFile({
          stack,
          ctl: call,
          conversation: turn.conversation,
          file,
          kept,
          idempotencyKey: `${turn.turnKey}:transcript:${kind}:${context.callId}`,
          toStore: true,
        });
        if (landed(outcome)) sent.push(file.name);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const shown = {
        heard: true,
        minutes: Math.round(durationMs / 60_000),
        timed: heard.timed,
        speakers: new Set(
          heard.transcript.segments.flatMap((segment) =>
            segment.speaker === undefined ? [] : [segment.speaker]
          )
        ).size,
        summary: notes?.summary ?? "",
        actions:
          notes?.actions.map((action) => `[${action.at}] ${action.text}`) ?? [],
        answer: notes?.answer ?? "",
        // With no times there are no runs to cite, so the gist comes from its opening words.
        opening: heard.timed
          ? ""
          : heard.transcript.text.slice(0, timedRecordings.untimedOpeningChars),
        filesSent: sent,
        note: [
          sent.length > 0
            ? "The files have gone to them. Reply in two short bubbles at most: the gist and the top action items with their times; the file holds the rest."
            : "The files could not be sent here. Give the gist and the action items, and say the file did not go.",
          heard.timed ? "" : "No times could be heard here, so give none.",
          heard.speakersPerPart
            ? "It was heard in parts, so speakers are numbered within each part."
            : "",
          heard.stoppedAtMs === undefined
            ? ""
            : `Only the first ${String(Math.round(heard.stoppedAtMs / 3_600_000))} hours were heard; say so.`,
          heard.cardRemoved ? "A card number read out was taken out." : "",
          heard.unsure ? "The transcriber was unsure of parts of it." : "",
          "Name nobody the recording does not name.",
        ]
          .filter((line) => line !== "")
          .join(" "),
      };
      return await asConnectorRead(context, JSON.stringify(shown));
    } catch (cause) {
      logFailure("transcribe recording", cause);
      const unavailable =
        cause instanceof EmptyChainError ||
        (cause instanceof PortError &&
          (cause.code.startsWith("toggle.") ||
            cause.code === "adapter.unsupported"));
      const tooLarge =
        cause instanceof PortError && cause.code === "voice.too_large";
      return {
        heard: false,
        note: unavailable
          ? "Transcribing recordings is not available where this person is. Say so plainly."
          : tooLarge
            ? "It is too long to transcribe in one go here. Say so plainly."
            : "The recording could not be transcribed just now. Say so plainly.",
      };
    }
  },
});

export default defineDynamic((context) => {
  const turn = turnAttributes(context.session.auth);
  return turn
    ? resolveModeTools(context, {
        interactive: withSwitchOn(turn.market, {
          transcribe_audio: transcribeRecording,
        }),
      })
    : null;
});
