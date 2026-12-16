/**
 * Voice notes to text on OpenAI's file transcription, and text to speech on its Realtime API
 * (decision FI8, which carries out VR7): the speech endpoint's models shut down on 2027-01-06,
 * and the vendor's replacement, `gpt-realtime-2.1-mini`, is offered on the Realtime API alone.
 * The sender's file name and identity go nowhere: the upload is named for its format, and
 * nothing else about the person is on either request. What the speech model is told is the prompt
 * registry's (`system/speech.*`, registry batch 6, decision PRG193), read for each note from the
 * words the composition hands this adapter.
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  registryWordsFor,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import { registeredWords } from "@core/ports/registered-text";
import type {
  RegisteredText,
  RegistryWords,
} from "@core/ports/registered-text";
import type {
  SpeakRequest,
  SpeechDelivery,
  SpeechLanguage,
  VoicePort,
} from "@core/ports/voice";
import { readsAsSaid } from "@core/ports/voice";

const transcriptionsEndpoint = "https://api.openai.com/v1/audio/transcriptions";

/**
 * The speech model, on the Realtime API over one WebSocket a note. Speech has no route in the
 * control plane on purpose: a Realtime model is conversational, so it is told to read the words
 * and nothing else, and its own transcript of what it said is checked against them before the
 * note goes (`readsAsSaid`), with one more try if it strays. Spoken replies are held to
 * `internal` all the same (decision VR2).
 */
export const speechModel = "gpt-realtime-2.1-mini";
const realtimeUrl = `wss://api.openai.com/v1/realtime?model=${speechModel}`;
/** One of the two the vendor names as its best (decision VR4). */
const defaultVoice = "marin";
const maxSpeechChars = 4096;
/** Speech, both tries and the wait for the first byte, well inside the caller's 45 s. */
const speechLimitMs = 30_000;

/**
 * How the words are said, from the reply's shape (the EQ round, section 2.5): softly on a hard day,
 * brightly on good news, and as it always was otherwise. It sets how we speak, and nothing here
 * reads anyone's voice. Each is a seed of the registry's.
 */
const toneArtifacts = {
  warm: "system/speech.tone-warm",
  soft: "system/speech.tone-soft",
  bright: "system/speech.tone-bright",
} as const satisfies Readonly<Record<SpeechDelivery, string>>;

/**
 * The words' language, said so the model does not read Hinglish out as English (VR5). The seed's
 * slot takes the request's own code, and the registry places the language's English name for it
 * from the runtime's locale data, as this adapter once did itself (decision PRG214): a code is what
 * this port read, so no word of its own stands there.
 */
function languageInstructions(
  words: RegistryWords,
  language: SpeechLanguage | undefined
): readonly RegisteredText[] {
  if (!language || language.code === "en") return [];
  if (language.code === "hi" && language.romanised) {
    return [words.text("system/speech.hinglish")];
  }
  const said = words.text("system/speech.language", { name: language.code });
  return language.mixedWithEnglish
    ? [said, words.text("system/speech.language-mixed")]
    : [said];
}

/**
 * What the speech model is told for one note, its pieces in the order the code always gave them:
 * what it is (a voice that reads, never one that answers; the words have already been checked as
 * text, so they are said exactly as given), how to say them, and their language. Each is the
 * registry's words, as registered text; only the spaces between them are this adapter's.
 */
function speechInstructions(
  words: RegistryWords,
  request: Pick<SpeakRequest, "delivery" | "language">
): readonly RegisteredText[] {
  return [
    words.text("system/speech.reading"),
    words.text(toneArtifacts[request.delivery ?? "warm"]),
    ...languageInstructions(words, request.language),
  ];
}

/** The Realtime API's audio: 16-bit little-endian mono PCM at 24 kHz. */
const pcmRate = 24_000;

/** PCM in a WAV file, so the caller's transcoder can read what it is. Pure byte work. */
function wavOf(pcm: Uint8Array) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const ascii = (at: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(at + index, text.charCodeAt(index));
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, pcmRate, true);
  view.setUint32(28, pcmRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, pcm.length, true);
  const wav = new Uint8Array(44 + pcm.length);
  wav.set(new Uint8Array(header), 0);
  wav.set(pcm, 44);
  return wav;
}

/** What the server sends that this reads. Anything else is passed over. */
const realtimeEventSchema = z.looseObject({
  type: z.string(),
  delta: z.string().optional(),
  transcript: z.string().optional(),
  error: z
    .looseObject({
      code: z.string().nullish(),
      type: z.string().nullish(),
      message: z.string().nullish(),
    })
    .optional(),
  response: z
    .looseObject({
      status: z.string().optional(),
      usage: z
        .looseObject({
          input_tokens: z.number().optional(),
          output_tokens: z.number().optional(),
          input_token_details: z
            .looseObject({
              text_tokens: z.number().optional(),
              audio_tokens: z.number().optional(),
            })
            .optional(),
          output_token_details: z
            .looseObject({
              text_tokens: z.number().optional(),
              audio_tokens: z.number().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

type RealtimeUsage = NonNullable<
  NonNullable<z.infer<typeof realtimeEventSchema>["response"]>["usage"]
>;

/**
 * `gpt-realtime-2.1-mini` is $0.60 a million text tokens in, $2.40 out, $10 a million audio
 * tokens in and $20 out (pricing page, 2026-11-09), in millionths of a dollar. What the vendor
 * reports for a note is what it costs; a note it reports nothing for has no price.
 */
function realtimeSpeechMicros(usage: RealtimeUsage | undefined) {
  if (usage === undefined) return undefined;
  const textIn = usage.input_token_details?.text_tokens ?? usage.input_tokens;
  const audioIn = usage.input_token_details?.audio_tokens ?? 0;
  const textOut = usage.output_token_details?.text_tokens ?? 0;
  const audioOut = usage.output_token_details?.audio_tokens;
  if (textIn === undefined || audioOut === undefined) return undefined;
  return Math.ceil(textIn * 0.6 + audioIn * 10 + textOut * 2.4 + audioOut * 20);
}

interface Spoken {
  readonly pcm: Uint8Array;
  readonly transcript: string;
  readonly usage: RealtimeUsage | undefined;
}

/**
 * One note over one socket: the session, the words, and the audio back until it is done. What the
 * model is told comes as the registry's pieces, registered text, so words of the code's own do not
 * compile here (registry batch 6's cold check, PRG200); their words are joined by a space, as the
 * code always joined its lines, before the socket opens.
 */
function speakOnce(
  deps: AdapterDeps,
  key: string,
  input: {
    readonly text: string;
    readonly voice: string;
    readonly instructions: readonly RegisteredText[];
  },
  ctl: Ctl
): Promise<Spoken> {
  const open = deps.openSocket;
  if (open === undefined) {
    return Promise.reject(
      new PortError(
        "voice.unavailable",
        "Nothing here may open the speech model's socket.",
        { retryable: true }
      )
    );
  }
  const told = input.instructions
    .map((piece) => registeredWords(piece))
    .join(" ");
  return new Promise<Spoken>((resolve, reject) => {
    const socket = open(realtimeUrl, {
      headers: { authorization: `Bearer ${key}` },
    });
    const pieces: Uint8Array[] = [];
    let transcript = "";
    let heardSoFar = "";
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      ctl.signal.removeEventListener("abort", aborted);
      try {
        socket.close();
      } catch {
        // Closing what is already closed.
      }
      outcome();
    };
    const fail = (error: PortError) => {
      finish(() => {
        reject(error);
      });
    };
    const limit = setTimeout(() => {
      fail(unreachable(new Error("The speech model took too long.")));
    }, speechLimitMs);
    const aborted = () => {
      fail(unreachable(new Error("Stopped.")));
    };
    ctl.signal.addEventListener("abort", aborted);
    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            model: speechModel,
            output_modalities: ["audio"],
            instructions: told,
            audio: {
              output: {
                format: { type: "audio/pcm", rate: pcmRate },
                voice: input.voice,
              },
            },
          },
        })
      );
      socket.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: input.text }],
          },
        })
      );
      socket.send(JSON.stringify({ type: "response.create" }));
    });
    socket.addEventListener("message", ({ data }) => {
      let parsed: z.infer<typeof realtimeEventSchema> | undefined;
      try {
        const text =
          data instanceof ArrayBuffer ? new TextDecoder().decode(data) : data;
        if (text === undefined || text instanceof Blob) return;
        const read = realtimeEventSchema.safeParse(JSON.parse(text));
        parsed = read.success ? read.data : undefined;
      } catch {
        parsed = undefined;
      }
      if (parsed === undefined) return;
      switch (parsed.type) {
        case "response.output_audio.delta":
          if (parsed.delta) {
            pieces.push(new Uint8Array(Buffer.from(parsed.delta, "base64")));
          }
          return;
        case "response.output_audio_transcript.done":
          transcript = parsed.transcript ?? transcript;
          return;
        case "response.output_audio_transcript.delta":
          heardSoFar += parsed.delta ?? "";
          return;
        case "error": {
          const code = parsed.error?.code ?? parsed.error?.type ?? "";
          fail(
            /insufficient_quota|invalid_api_key|billing/u.test(code)
              ? new PortError(
                  "voice.billing",
                  "The voice vendor's account cannot take this.",
                  { retryable: true }
                )
              : new PortError(
                  "voice.status",
                  "The speech model turned this down.",
                  { retryable: true }
                )
          );
          return;
        }
        case "response.done": {
          const status = parsed.response?.status;
          if (status !== undefined && status !== "completed") {
            fail(
              new PortError(
                "voice.status",
                `The speech model ended ${status}.`,
                { retryable: true }
              )
            );
            return;
          }
          const length = pieces.reduce((sum, piece) => sum + piece.length, 0);
          const pcm = new Uint8Array(length);
          let at = 0;
          for (const piece of pieces) {
            pcm.set(piece, at);
            at += piece.length;
          }
          const said = transcript === "" ? heardSoFar : transcript;
          finish(() => {
            resolve({ pcm, transcript: said, usage: parsed.response?.usage });
          });
          return;
        }
        default:
          return;
      }
    });
    socket.addEventListener("error", () => {
      fail(unreachable(new Error("The speech model's socket failed.")));
    });
    socket.addEventListener("close", () => {
      fail(unreachable(new Error("The speech model's socket closed.")));
    });
  });
}

/** The documented limit on one upload. */
const maxUploadBytes = 25 * 1000 * 1000;

const callLimitMs = 45_000;
const retryWaitMs = 400;

const transcriptSchema = z.looseObject({
  text: z.string(),
  languages: z.array(z.looseObject({ code: z.string().optional() })).optional(),
  logprobs: z.array(z.looseObject({ logprob: z.number() })).optional(),
  usage: z.looseObject({ seconds: z.number().optional() }).optional(),
});

const wordSegments = new Intl.Segmenter(undefined, { granularity: "word" });

function wordCount(text: string) {
  let count = 0;
  for (const segment of wordSegments.segment(text)) {
    if (segment.isWordLike) count += 1;
  }
  return count;
}

/**
 * Whether this transcript is a guess. Set from 280 transcripts of made-up clips, where it
 * caught 30 of 34 bad ones and raised 4 false alarms, which cost a person one short question.
 * Each of these came up on its own: a mean token probability under about 90%, more than a
 * tenth of tokens under even odds, under a word a second of speech, or a trail of dots.
 */
const unsureMeanLogprob = -0.1;
/** The log of even odds. */
const unlikelyToken = -Math.LN2;
const unsureLowShare = 0.1;
const unsureWordsPerSecond = 1;
const shortestPaceCheckSeconds = 3;

function soundsUnsure(transcript: z.infer<typeof transcriptSchema>) {
  const { text, logprobs = [], usage } = transcript;
  if (text.trim() === "") return false;
  const seconds = usage?.seconds ?? 0;
  const tooFewWords =
    seconds >= shortestPaceCheckSeconds &&
    wordCount(text) / seconds < unsureWordsPerSecond;
  if (tooFewWords || /\u2026|\.\.\./u.test(text)) return true;
  if (logprobs.length === 0) return false;
  const total = logprobs.reduce((sum, token) => sum + token.logprob, 0);
  const low = logprobs.filter((token) => token.logprob < unlikelyToken).length;
  return (
    total / logprobs.length < unsureMeanLogprob ||
    low / logprobs.length > unsureLowShare
  );
}

/** The transcriber decides by a file's name and contents. These are the names it knows. */
const uploadNames: ReadonlyMap<string, string> = new Map([
  ["audio/mp4", "voice.m4a"],
  ["audio/m4a", "voice.m4a"],
  ["audio/x-m4a", "voice.m4a"],
  ["audio/mpeg", "voice.mp3"],
  ["audio/mp3", "voice.mp3"],
  ["audio/wav", "voice.wav"],
  ["audio/x-wav", "voice.wav"],
  ["audio/webm", "voice.webm"],
  ["audio/ogg", "voice.ogg"],
]);

function requireKey(deps: AdapterDeps) {
  const key = deps.env.OPENAI_API_KEY;
  if (!key) {
    throw new PortError("voice.missing_key", "OPENAI_API_KEY is not set.", {
      retryable: true,
    });
  }
  return key;
}

function passing(status: number) {
  return status === 429 || status >= 500;
}

function unreachable(cause: Error | undefined) {
  return new PortError(
    "voice.unreachable",
    "The voice vendor did not answer.",
    {
      retryable: true,
      cause,
    }
  );
}

/**
 * The form as multipart bytes, and the type that names its boundary. Node 24's fetch (undici 7)
 * writes a form body from a task of its own, and when a stop or a time limit closes the request
 * first, that task writes into the closed stream and throws where no caller can catch it, which
 * ends the process. Bytes are written in one piece before the request starts, so a stopped call
 * just fails. The body is read before the type: a built server's host puts its own `Response` on
 * `globalThis` (Nitro's, since Eve 1.0.0-rc.3), whose headers name the boundary only once the body
 * exists, and a form sent with no boundary is one the vendor cannot read (decision HX13).
 */
async function formBytes(form: FormData) {
  const encoded = new Response(form);
  const bytes = new Uint8Array(await encoded.arrayBuffer());
  return { contentType: encoded.headers.get("content-type") ?? "", bytes };
}

/** One call and, if it failed in a way that passes and time allows, one more. */
async function call(
  deps: AdapterDeps,
  ctl: Ctl,
  send: (signal: AbortSignal) => Promise<Response>
) {
  const canRetry = () =>
    !ctl.signal.aborted &&
    (ctl.deadlineAt === undefined || deps.now() + retryWaitMs < ctl.deadlineAt);
  const attempt = () =>
    send(AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]));
  let first: Response | undefined;
  try {
    first = await attempt();
    if (!passing(first.status) || !canRetry()) return first;
    await first.body?.cancel();
  } catch (cause) {
    if (!canRetry()) {
      throw unreachable(cause instanceof Error ? cause : undefined);
    }
  }
  await new Promise((resolve) => {
    setTimeout(resolve, retryWaitMs);
  });
  try {
    return await attempt();
  } catch (cause) {
    throw unreachable(cause instanceof Error ? cause : undefined);
  }
}

/**
 * $0.0045 a minute on `gpt-transcribe`, from OpenAI's model page on 2026-11-04, in millionths
 * of a dollar. A note whose length nobody knows has no price.
 */
const transcribeMicrosPerSecond = {
  "gpt-transcribe": 75,
} as const satisfies Readonly<Record<string, number>>;

export function openaiVoicePrice(usage: CallUsage) {
  // Speech says its own cost, from what the vendor reported for the note (FI8).
  if (usage.kind === "speech") return usage.costMicros;
  const rates: Readonly<Record<string, number>> =
    usage.kind === "transcribe" ? transcribeMicrosPerSecond : {};
  const rate = Object.entries(rates).find(
    ([model]) => model === usage.model
  )?.[1];
  if (rate === undefined) return undefined;
  return usage.audioSeconds === undefined
    ? undefined
    : Math.ceil(usage.audioSeconds * rate);
}

export function createOpenaiVoicePort(deps: AdapterDeps): VoicePort {
  return {
    async transcribe(request, ctl) {
      // OpenAI's speech-to-text guide (read 2026-11-16) gives word times only for whisper-1, and
      // speakers only on the diarize model, both deprecated; the transcribe model returns the text
      // and its languages. So a request for times is never answered here as though it had them:
      // the chain's next adapter is asked, or the caller goes on without times and says so (MTH1).
      if (request.timed === true) {
        throw new PortUnsupportedError("openai-transcribe", "word times");
      }
      const key = requireKey(deps);
      const { audio } = request;
      if (audio.bytes.length > maxUploadBytes) {
        throw new PortError(
          "voice.too_large",
          "This audio is over the transcriber's limit."
        );
      }
      const name = uploadNames.get(audio.mediaType);
      if (name === undefined) {
        throw new PortError(
          "voice.rejected_format",
          "The transcriber does not take this format."
        );
      }
      const model = deps.routeFor("transcribe", ctl.market).model;
      const send = async (hints: readonly string[]) => {
        const form = new FormData();
        form.set("model", model);
        form.set("response_format", "json");
        form.append("include[]", "logprobs");
        for (const hint of hints) form.append("languages[]", hint);
        form.set(
          "file",
          new Blob([Buffer.from(audio.bytes)], { type: audio.mediaType }),
          name
        );
        const upload = await formBytes(form);
        return call(deps, ctl, (signal) =>
          deps.fetch(transcriptionsEndpoint, {
            method: "POST",
            headers: {
              authorization: `Bearer ${key}`,
              "content-type": upload.contentType,
            },
            body: upload.bytes,
            signal,
          })
        );
      };
      const hints = request.languageHints ?? [];
      let response = await send(hints);
      // It turns down a language it does not list, such as Punjabi, and a hint is not
      // worth a transcript.
      if (response.status === 400 && hints.length > 0) {
        await response.body?.cancel();
        response = await send([]);
      }
      if (response.status === 400) {
        await response.body?.cancel();
        throw new PortError(
          "voice.rejected_format",
          "The transcriber turned this audio down."
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "voice.status",
          `The transcriber answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const parsed = transcriptSchema.safeParse(await response.json());
      // Answered, so billed, by how long the note ran, whether or not this can read the reply.
      // The vendor says how long, when nobody here knew, and an unknown length costs a
      // person's ceiling more than a dozen times what the note did.
      const heardSeconds = parsed.success
        ? parsed.data.usage?.seconds
        : undefined;
      ctl.account?.({
        kind: "transcribe",
        model,
        audioSeconds:
          audio.durationMs === undefined
            ? heardSeconds
            : audio.durationMs / 1000,
        state: "finished",
      });
      if (!parsed.success) {
        throw new PortError(
          "voice.unreadable",
          "The transcriber answered something this adapter cannot read.",
          { retryable: true }
        );
      }
      const transcript = {
        text: parsed.data.text,
        language: parsed.data.languages?.[0]?.code,
      };
      return soundsUnsure(parsed.data)
        ? { ...transcript, unsure: true }
        : transcript;
    },

    async speak(request, ctl) {
      // A conversational model reads a voice note; a narration file, an MP3 or an acted reading is
      // asked of a speech model that cannot answer the words instead (decision MTH4).
      if (
        request.length === "narration" ||
        request.format === "mp3" ||
        request.model === "expressive"
      ) {
        throw new PortUnsupportedError("openai-transcribe", "narration files");
      }
      const key = requireKey(deps);
      if (request.text.length > maxSpeechChars) {
        throw new PortError(
          "voice.too_long",
          "This is more text than one spoken reply can hold."
        );
      }
      // The registry's words for this note; none in reach is no note (fail closed).
      const instructions = speechInstructions(
        await registryWordsFor(deps.prompts, ctl),
        request
      );
      const voice = request.voice ?? defaultVoice;
      /* oxlint-disable eslint/no-await-in-loop -- A second try only if the first strayed. */
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const startedAt = deps.now();
        let spoken: Spoken;
        try {
          spoken = await speakOnce(
            deps,
            key,
            { text: request.text, voice, instructions },
            ctl
          );
        } catch (cause) {
          // Sent, and nothing says it was free.
          ctl.account?.({
            kind: "speech",
            model: speechModel,
            state: "abandoned",
            reason: "socket",
            startedAt,
            endedAt: deps.now(),
          });
          throw cause;
        }
        const durationMs = (spoken.pcm.length / 2 / pcmRate) * 1000;
        ctl.account?.({
          kind: "speech",
          model: speechModel,
          audioSeconds: durationMs / 1000,
          costMicros: realtimeSpeechMicros(spoken.usage),
          state: "finished",
          attempt: attempt === 0 ? "first" : "retry",
          startedAt,
          endedAt: deps.now(),
        });
        // A conversational model can answer the words instead of saying them. What it says it
        // said has to be the words, or the note does not go.
        if (
          spoken.pcm.length > 0 &&
          readsAsSaid(request.text, spoken.transcript)
        ) {
          return {
            bytes: wavOf(spoken.pcm),
            mediaType: "audio/wav",
            durationMs,
            saidAs: spoken.transcript,
          };
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw new PortError(
        "voice.not_verbatim",
        "The speech model said something other than the words, twice."
      );
    },
  };
}
