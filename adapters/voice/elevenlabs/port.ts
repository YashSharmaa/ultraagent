/**
 * Voice through ElevenLabs (decisions VOX1 to VOX4): Scribe for transcription and the text to
 * speech API for voice notes. Speech is read, not answered: the endpoint takes text and returns
 * that text spoken, so unlike a conversational model it cannot reply to the words instead, and
 * no `saidAs` is needed. A note is Opus in Ogg, which is what a messaging app plays as a voice
 * note, so nothing has to be wrapped around it.
 *
 * Every request goes to one host, chosen once from `ELEVENLABS_RESIDENCY` (the isolated India,
 * EU or Singapore environment, Enterprise only), and carries `enable_logging=false` only when
 * `ELEVENLABS_ZERO_RETENTION` says the account has Zero Retention Mode, because ElevenLabs keeps
 * that mode for Enterprise customers and nothing here may claim it otherwise.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import type { VendorItemKind } from "@core/ports/vendor-items";
import type {
  HeardEvent,
  SpeakRequest,
  SpeechDelivery,
  SpeechLanguage,
  TimedWord,
  Transcript,
  VoicePort,
} from "@core/ports/voice";

/** Where each isolated environment answers, from ElevenLabs' data residency page (2026-11-14). */
const elevenlabsHosts = {
  default: "api.elevenlabs.io",
  us: "api.us.elevenlabs.io",
  eu: "api.eu.residency.elevenlabs.io",
  in: "api.in.residency.elevenlabs.io",
  sg: "api.sg.residency.elevenlabs.io",
} as const;

/** Scribe v2, the model ElevenLabs' examples use and the one priced at $0.20 an hour. */
export const scribeModel = "scribe_v2";
/**
 * Flash v2.5, because it takes `language_code` (Multilingual v2 ignores it), so Hindi and
 * Hinglish are said as a Hindi speaker says them, at half Multilingual's price per character.
 */
export const speechModel = "eleven_flash_v2_5";
/** Eleven v3, which acts words out, for a narration that asks for it (B5). */
export const expressiveSpeechModel = "eleven_v3";
/**
 * Eleven v4 and v4 Turbo, which `ELEVENLABS_TTS_MODEL` may pick, priced so a call on either is
 * accounted (SNC2). Flash stays the default: on the account on 2026-11-17 it answered a short line
 * in 0.23 to 0.32 s, v4 Turbo in 0.46 to 0.53 s and v4 in 1.1 to 1.3 s.
 */
export const v4SpeechModels = ["eleven_v4", "eleven_v4_turbo"] as const;

/**
 * The most characters one request takes, per model: Flash v2.5 takes 40,000 (ElevenLabs' models
 * page), v4 10,000 (read 2026-11-17), and v3 and v4 Turbo the smallest figure ElevenLabs has
 * published for each (the page gives v4 Turbo none, so it gets v3's 5,000 at most), so a request
 * is never sent that it would turn down part way.
 */
const narrationCharsOf: ReadonlyMap<string, number> = new Map([
  ["eleven_flash_v2_5", 40_000],
  ["eleven_turbo_v2_5", 40_000],
  ["eleven_multilingual_v2", 10_000],
  ["eleven_v3", 3_000],
  ["eleven_v4", 10_000],
  ["eleven_v4_turbo", 5_000],
]);

/**
 * $0.20 an hour for Scribe v2, and per thousand characters $0.04 for Flash and v4 Turbo and $0.08
 * for Multilingual, v3 and v4, in millionths (the API price page, 2026-11-14 and 2026-11-17).
 */
const scribeMicrosPerSecond = 0.2e6 / 3600;
const speechMicrosPerChar: ReadonlyMap<string, number> = new Map([
  ["eleven_flash_v2_5", 40],
  ["eleven_turbo_v2_5", 40],
  ["eleven_multilingual_v2", 80],
  ["eleven_v3", 80],
  ["eleven_v4", 80],
  ["eleven_v4_turbo", 40],
]);

/** A value with its blanks trimmed, or nothing when there is none. */
function present(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** A voice note is short. Past this the reply goes as text (`core/turn/voice-reply.ts`). */
const maxSpeechChars = 1200;
/** Scribe takes up to 5 GB; a voice note over this is not a voice note. */
const maxUploadBytes = 25 * 1024 * 1024;
/**
 * A recording sent for word times: Scribe's own limit is "less than 5.0GB". What we send is far
 * less, since `core/media/recording.ts` cuts a recording to its own setting first (decision MTH2).
 */
const maxTimedUploadBytes = 5 * 1000 * 1000 * 1000 - 1;
const callLimitMs = 45_000;
/** Reading one voice's record is a small GET; it answered in about 0.1 to 0.2 s (2026-11-17). */
const voiceReadLimitMs = 10_000;
/** A read of a voice's record that failed is tried again after this, never at once (SNC1). */
const voiceReadRetryMs = 60_000;
/** Three hours of audio is minutes of work for Scribe, so a timed request waits that long. */
const timedCallLimitMs = 20 * 60_000;
const retryWaitMs = 600;

/** Mean word log-probability under which a transcript is marked unsure (VOX3, to be fitted). */
const unsureMeanLogprob = -0.9;

const wordSchema = z.looseObject({
  text: z.string(),
  type: z.string().optional(),
  logprob: z.number().optional(),
  start: z.number().nullable().optional(),
  end: z.number().nullable().optional(),
  speaker_id: z.string().nullable().optional(),
});

const transcriptSchema = z.looseObject({
  text: z.string(),
  language_code: z.string().optional(),
  language_probability: z.number().optional(),
  words: z.array(wordSchema).optional(),
  audio_duration_secs: z.number().nonnegative().optional(),
  /** The id the transcript is kept by, which deleting it takes (2026-11-17). */
  transcription_id: z.string().optional(),
});

/** A time Scribe gives in seconds, as whole ms, or undefined where it gave none. */
function msOf(seconds: number | null | undefined) {
  return seconds === null || seconds === undefined || !Number.isFinite(seconds)
    ? undefined
    : Math.max(0, Math.round(seconds * 1000));
}

/**
 * Scribe's words as the port's: each word with its times and its voice's label, and each tagged
 * sound apart from them. Spacing is dropped, and so is a word Scribe gave no time.
 */
function scribeTimed(words: z.infer<typeof wordSchema>[] | undefined) {
  const timed: TimedWord[] = [];
  const events: HeardEvent[] = [];
  for (const word of words ?? []) {
    const startMs = msOf(word.start);
    const endMs = msOf(word.end);
    const text = word.text.trim();
    if (startMs === undefined || endMs === undefined || text === "") continue;
    if (word.type === "spacing") continue;
    if (word.type === "audio_event") {
      events.push({ text, startMs, endMs: Math.max(startMs, endMs) });
      continue;
    }
    const speaker = word.speaker_id?.trim();
    timed.push({
      text,
      startMs,
      endMs: Math.max(startMs, endMs),
      speaker: speaker === "" ? undefined : speaker,
    });
  }
  return { words: timed, events };
}

/**
 * Voice settings per delivery: steadier and a touch slower when soft, livelier when bright. The
 * fields and their defaults are ElevenLabs' (stability 0.5, similarity 0.75, style 0, speed 1).
 */
const deliverySettings: Readonly<
  Record<SpeechDelivery, Readonly<Record<string, number | boolean>>>
> = {
  warm: { stability: 0.5, similarity_boost: 0.75, style: 0.1, speed: 1 },
  soft: { stability: 0.7, similarity_boost: 0.75, style: 0, speed: 0.94 },
  bright: { stability: 0.38, similarity_boost: 0.75, style: 0.3, speed: 1.04 },
};

/** The environment an item is kept in, by this adapter's name for it, for the record (DVC1). */
function placeOf(env: AdapterDeps["env"]) {
  return present(env.ELEVENLABS_RESIDENCY)?.toLowerCase() ?? "default";
}

/** The host of one environment by its name, or nothing for a name no environment has. */
export function hostOfPlace(place: string) {
  return Object.entries(elevenlabsHosts).find(([name]) => name === place)?.[1];
}

function hostFor(env: AdapterDeps["env"]) {
  const host = hostOfPlace(placeOf(env));
  if (host !== undefined) return host;
  // A residency nobody can name is not quietly the US one.
  throw new PortError(
    "voice.residency_unknown",
    "ELEVENLABS_RESIDENCY names no ElevenLabs environment."
  );
}

/** Zero Retention Mode only where the account has it (Enterprise), which the operator states. */
function zeroRetentionOn(env: AdapterDeps["env"]) {
  return env.ELEVENLABS_ZERO_RETENTION?.trim().toLowerCase() === "on";
}

/** An id a vendor header or field gave, if it is one: letters, digits, `_` and `-`, at most 100. */
function vendorRef(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed !== undefined && /^[\w-]{1,100}$/u.test(trimmed)
    ? trimmed
    : undefined;
}

/**
 * What ElevenLabs now keeps in the account's history, by the id it gave back, for the job that
 * deletes it there (DVC1). Nothing under Zero Retention Mode, which keeps nothing. Ids, the kind,
 * the environment and the time only: never the words or the audio.
 */
function recordMade(
  deps: AdapterDeps,
  kind: VendorItemKind,
  ref: string | undefined
) {
  if (zeroRetentionOn(deps.env)) return;
  deps.vendorItems?.made({
    vendor: "elevenlabs",
    kind,
    ref,
    place: placeOf(deps.env),
    madeAt: deps.now(),
  });
}

function requireKey(deps: AdapterDeps) {
  const key = deps.env.ELEVENLABS_API_KEY;
  if (!key) {
    throw new PortError("voice.missing_key", "ELEVENLABS_API_KEY is not set.", {
      retryable: true,
    });
  }
  return key;
}

function query(env: AdapterDeps["env"], extra: Record<string, string> = {}) {
  const params = new URLSearchParams(extra);
  if (zeroRetentionOn(env)) params.set("enable_logging", "false");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

function unreachable(cause: unknown) {
  return new PortError(
    "voice.unreachable",
    "The voice vendor did not answer.",
    {
      retryable: true,
      cause: cause instanceof Error ? cause : undefined,
    }
  );
}

/** One call and, on a 429 or 5xx with time left, one more. */
async function call(
  deps: AdapterDeps,
  ctl: Ctl,
  send: (signal: AbortSignal) => Promise<Response>,
  limitMs = callLimitMs
) {
  const attempt = () =>
    send(AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]));
  const canRetry = () =>
    !ctl.signal.aborted &&
    (ctl.deadlineAt === undefined || deps.now() + retryWaitMs < ctl.deadlineAt);
  try {
    const first = await attempt();
    if (!(first.status === 429 || first.status >= 500) || !canRetry()) {
      return first;
    }
    await first.body?.cancel();
  } catch (cause) {
    if (!canRetry()) throw unreachable(cause);
  }
  await new Promise((resolve) => {
    setTimeout(resolve, retryWaitMs);
  });
  try {
    return await attempt();
  } catch (cause) {
    throw unreachable(cause);
  }
}

async function failed(response: Response, what: string): Promise<never> {
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) {
    throw new PortError("voice.key_refused", `The ${what} refused the key.`, {
      retryable: true,
    });
  }
  if (
    response.status === 400 ||
    response.status === 415 ||
    response.status === 422
  ) {
    throw new PortError(
      "voice.rejected_format",
      `The ${what} turned this request down.`
    );
  }
  throw new PortError(
    "voice.status",
    `The ${what} answered ${String(response.status)}.`,
    { retryable: true }
  );
}

/**
 * What Scribe is told the language is. One hint is a strong one, so it goes as `language_code`;
 * several, as India's `hi` and `en` for Hinglish, are left to Scribe to detect, since forcing one
 * of two languages writes the other in the wrong script.
 */
export function scribeLanguage(hints: readonly string[] | undefined) {
  return hints?.length === 1 ? hints[0] : undefined;
}

/** Unsure from the words' own log-probabilities, where Scribe gives them. */
export function scribeUnsure(words: z.infer<typeof wordSchema>[] | undefined) {
  const scored = (words ?? []).filter(
    (word) => word.type !== "spacing" && word.logprob !== undefined
  );
  if (scored.length === 0) return false;
  const mean =
    scored.reduce((sum, word) => sum + (word.logprob ?? 0), 0) / scored.length;
  return mean < unsureMeanLogprob;
}

/** The note's length from the last word's end, where nothing else says. */
function heardSeconds(words: z.infer<typeof wordSchema>[] | undefined) {
  const ends = (words ?? []).flatMap((word) => word.end ?? []);
  return ends.length === 0 ? undefined : Math.max(...ends);
}

/**
 * ElevenLabs' language code for a reply. Hinglish written in Latin letters is said as Hindi, so it
 * sounds like a Hindi speaker and not English read badly; Flash v2.5 lists Hindi.
 */
function speechLanguageCode(language: SpeechLanguage | undefined) {
  return language?.code ?? "en";
}

/**
 * Opus in Ogg, 48 kHz at 64 kbps: what a voice note is, and a quarter of an MP3's size. An MP3
 * asked for itself, a file to keep and play anywhere, is 128 kbps.
 */
function outputFormatFor(format: SpeakRequest["format"]) {
  if (format === "mp3") return "mp3_44100_128";
  return format === "aac" ? "mp3_44100_64" : "opus_48000_64";
}

/**
 * The voices a request may name: the stock voices the founders chose (`ELEVENLABS_STOCK_VOICES`,
 * comma separated), the deployment's default among them. Nothing else, so a cloned voice, or
 * anyone's own, cannot be asked for by any caller or any model (decision MTH4), and a default off
 * the list is refused too (SNC1).
 */
const voiceIdPattern = /^[A-Za-z0-9]{8,40}$/u;

/** The stock voices in the order the operator listed them, a malformed entry kept in its place. */
export function stockVoices(env: AdapterDeps["env"]) {
  return (env.ELEVENLABS_STOCK_VOICES ?? "")
    .split(",")
    .map((voice) => voice.trim())
    .filter((voice) => voice !== "");
}

/** A stock list the adapter takes: at least one entry, and every entry shaped like a voice id. */
export function stockListUsable(value: string) {
  const entries = stockVoices({ ELEVENLABS_STOCK_VOICES: value });
  return (
    entries.length > 0 && entries.every((voice) => voiceIdPattern.test(voice))
  );
}

/** The stock list alone, so the deployment's default counts only when it is on it (SNC1). */
function allowedVoices(env: AdapterDeps["env"]) {
  return new Set(
    stockVoices(env).filter((voice) => voiceIdPattern.test(voice))
  );
}

/** The one field of a voice's record read here: `premade` is a voice from ElevenLabs' library. */
const voiceRecordSchema = z.looseObject({ category: z.string() });

/** A listed voice ElevenLabs calls something other than `premade`, such as a clone (SNC1). */
function notStockVoice() {
  return new PortError(
    "voice.not_allowed",
    "ElevenLabs does not list that voice as one of its stock voices."
  );
}

/** A listed voice whose record could not be read, so it is not yet known to be stock (SNC1). */
function voiceUnconfirmed() {
  return new PortError(
    "voice.not_allowed",
    "That voice could not be confirmed as a stock voice yet."
  );
}

/**
 * The voice one request is read in: a stock voice by its place in `ELEVENLABS_STOCK_VOICES`, which
 * is how a voice a person named reaches this adapter (DVC5), else an id, else the deployment's
 * own. Undefined when nothing names one, or when both a place and an id are given.
 */
function voiceOf(request: SpeakRequest, env: AdapterDeps["env"]) {
  if (request.stockVoice !== undefined) {
    if (present(request.voice) !== undefined) return undefined;
    if (!Number.isInteger(request.stockVoice)) return "";
    return stockVoices(env)[request.stockVoice] ?? "";
  }
  return present(request.voice) ?? present(env.ELEVENLABS_VOICE_ID);
}

/** Scribe's form for one request, as ElevenLabs' reference names each field (2026-11-16). */
function scribeForm(
  request: Parameters<VoicePort["transcribe"]>[0],
  model: string
) {
  const timed = request.timed === true;
  const form = new FormData();
  form.set("model_id", model);
  // A timed transcript keeps "(laughter)" and the like apart from the words, with their times.
  form.set("tag_audio_events", timed ? "true" : "false");
  form.set("diarize", timed && request.speakers === true ? "true" : "false");
  form.set("timestamps_granularity", "word");
  const language = scribeLanguage(request.languageHints);
  if (language !== undefined) form.set("language_code", language);
  // Scribe v3 hears a second language beside the first, as Hinglish mixes Hindi and English. Only
  // that model takes the field, and it goes on only after VOX3's voice set is run on it (MTH3).
  const hints = request.languageHints ?? [];
  if (model === "scribe_v3" && hints.length > 1) {
    for (const code of hints) form.append("secondary_language_codes", code);
  }
  return form;
}

/** Opus's own header says how long it runs only at the end; read it from the last Ogg page. */
export function oggDurationMs(bytes: Uint8Array) {
  // An Ogg page starts "OggS"; its granule position (bytes 6..13) on the last page is the
  // number of 48 kHz samples, less the pre-skip in the Opus head (bytes 10..11 of "OpusHead").
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const last = view.lastIndexOf("OggS");
  if (last === -1 || last + 14 > view.length) return undefined;
  const granule = Number(view.readBigUInt64LE(last + 6));
  const head = view.indexOf("OpusHead");
  const preSkip = head === -1 ? 0 : view.readUInt16LE(head + 10);
  if (!Number.isFinite(granule) || granule <= preSkip) return undefined;
  return Math.round(((granule - preSkip) / 48_000) * 1000);
}

export function elevenlabsVoicePrice(usage: CallUsage) {
  if (usage.kind === "speech") return usage.costMicros;
  if (usage.kind !== "transcribe" || usage.audioSeconds === undefined) {
    return undefined;
  }
  return Math.ceil(usage.audioSeconds * scribeMicrosPerSecond);
}

export function createElevenlabsVoicePort(deps: AdapterDeps): VoicePort {
  /**
   * What ElevenLabs said of each voice this port has asked about, for the life of the port (one
   * per process, by the composition root): a library voice, another kind, or when a read failed.
   */
  const premade = new Set<string>();
  const notPremade = new Set<string>();
  const readFailedAt = new Map<string, number>();
  const reading = new Map<string, Promise<"premade" | "other" | "failed">>();

  /** `GET /v1/voices/{id}`: one voice by its id, never a list of the account, and free. */
  async function readCategory(
    voice: string,
    key: string,
    host: string,
    ctl: Ctl
  ) {
    try {
      const response = await call(
        deps,
        ctl,
        (signal) =>
          deps.fetch(`https://${host}/v1/voices/${encodeURIComponent(voice)}`, {
            method: "GET",
            headers: { "xi-api-key": key, accept: "application/json" },
            signal,
          }),
        voiceReadLimitMs
      );
      if (!response.ok) {
        await response.body?.cancel();
        return "failed";
      }
      const parsed = voiceRecordSchema.safeParse(await response.json());
      if (!parsed.success) return "failed";
      return parsed.data.category === "premade" ? "premade" : "other";
    } catch {
      return "failed";
    }
  }

  /**
   * Speak only in a voice ElevenLabs calls `premade`, read once before the first speech in it
   * (SNC1). A clone typed into the stock list answers `professional` or `cloned` and is refused,
   * as is a voice whose record could not be read, which is read again after a minute.
   */
  async function confirmPremade(
    voice: string,
    key: string,
    host: string,
    ctl: Ctl
  ) {
    if (premade.has(voice)) return;
    if (notPremade.has(voice)) throw notStockVoice();
    const failedAt = readFailedAt.get(voice);
    if (failedAt !== undefined && deps.now() - failedAt < voiceReadRetryMs) {
      throw voiceUnconfirmed();
    }
    const pending = reading.get(voice) ?? readCategory(voice, key, host, ctl);
    reading.set(voice, pending);
    const answer = await pending.finally(() => {
      reading.delete(voice);
    });
    if (answer === "premade") {
      premade.add(voice);
      readFailedAt.delete(voice);
      return;
    }
    if (answer === "other") {
      notPremade.add(voice);
      throw notStockVoice();
    }
    readFailedAt.set(voice, deps.now());
    throw voiceUnconfirmed();
  }

  return {
    async transcribe(request, ctl) {
      const timed = request.timed === true;
      // Off unless asked for: on our voice set Scribe heard no more than today's transcriber in
      // any language (VOX3), so the chain's next adapter hears notes and this one only speaks. A
      // recording asked for with its times is another job, which only this adapter can do (MTH1).
      if (
        !timed &&
        present(deps.env.ELEVENLABS_TRANSCRIBE)?.toLowerCase() !== "on"
      ) {
        throw new PortUnsupportedError(
          "elevenlabs-voice",
          "transcription while ELEVENLABS_TRANSCRIBE is off"
        );
      }
      const key = requireKey(deps);
      const host = hostFor(deps.env);
      const { audio } = request;
      if (audio.bytes.length > (timed ? maxTimedUploadBytes : maxUploadBytes)) {
        throw new PortError(
          "voice.too_large",
          "This audio is over the transcriber's limit."
        );
      }
      const model = present(deps.env.ELEVENLABS_STT_MODEL) ?? scribeModel;
      const form = scribeForm(request, model);
      form.set(
        "file",
        new Blob([Buffer.from(audio.bytes)], { type: audio.mediaType }),
        "voice"
      );
      // Written in one piece before the request starts, as the OpenAI adapter does (HX13).
      const encoded = new Response(form);
      const body = new Uint8Array(await encoded.arrayBuffer());
      const contentType = encoded.headers.get("content-type") ?? "";
      const response = await call(
        deps,
        ctl,
        (signal) =>
          deps.fetch(`https://${host}/v1/speech-to-text${query(deps.env)}`, {
            method: "POST",
            headers: { "xi-api-key": key, "content-type": contentType },
            body,
            signal,
          }),
        timed ? timedCallLimitMs : callLimitMs
      );
      if (!response.ok) return failed(response, "transcriber");
      const parsed = transcriptSchema.safeParse(await response.json());
      // Kept by ElevenLabs from here, so recorded before anything else can go wrong (DVC1).
      recordMade(
        deps,
        "transcript",
        vendorRef(response.headers.get("transcription-id")) ??
          vendorRef(parsed.success ? parsed.data.transcription_id : undefined)
      );
      ctl.account?.({
        kind: "transcribe",
        model,
        audioSeconds:
          audio.durationMs === undefined
            ? parsed.success
              ? (parsed.data.audio_duration_secs ??
                heardSeconds(parsed.data.words))
              : undefined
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
      const heard = {
        text: parsed.data.text.trim(),
        language: parsed.data.language_code?.slice(0, 2),
      };
      // Times only where they were asked for, so a voice note's transcript is as it always was.
      const transcript: Transcript = timed
        ? {
            ...heard,
            ...scribeTimed(parsed.data.words),
            durationMs: msOf(parsed.data.audio_duration_secs),
          }
        : heard;
      return scribeUnsure(parsed.data.words) || transcript.text === ""
        ? { ...transcript, unsure: true }
        : transcript;
    },

    async speak(request, ctl) {
      const key = requireKey(deps);
      const host = hostFor(deps.env);
      const text = request.text.trim();
      if (text === "") {
        throw new PortError("voice.empty", "There is nothing to say.");
      }
      const model =
        request.model === "expressive"
          ? expressiveSpeechModel
          : (present(deps.env.ELEVENLABS_TTS_MODEL) ?? speechModel);
      const mostChars =
        request.length === "narration"
          ? (narrationCharsOf.get(model) ?? maxSpeechChars)
          : maxSpeechChars;
      if (text.length > mostChars) {
        throw new PortError(
          "voice.too_long",
          request.length === "narration"
            ? "This is more text than one narration can hold."
            : "This is more text than one spoken reply can hold."
        );
      }
      const voice = voiceOf(request, deps.env);
      if (voice === undefined && request.stockVoice !== undefined) {
        throw new PortError(
          "voice.not_allowed",
          "A request names a stock voice by its place or by its id, never both."
        );
      }
      if (voice === undefined) {
        throw new PortError(
          "voice.missing_voice",
          "ELEVENLABS_VOICE_ID is not set.",
          { retryable: true }
        );
      }
      // Only the listed stock voices, the default among them, whoever or whatever asked.
      if (!allowedVoices(deps.env).has(voice)) {
        throw new PortError(
          "voice.not_allowed",
          "That voice is not one of the stock voices this deployment allows."
        );
      }
      // The list is an operator's say-so, so ElevenLabs itself must say the voice is stock.
      await confirmPremade(voice, key, host, ctl);
      const outputFormat = outputFormatFor(request.format);
      const rate = speechMicrosPerChar.get(model);
      const startedAt = deps.now();
      const response = await call(deps, ctl, (signal) =>
        deps.fetch(
          `https://${host}/v1/text-to-speech/${encodeURIComponent(voice)}${query(
            deps.env,
            { output_format: outputFormat }
          )}`,
          {
            method: "POST",
            headers: {
              "xi-api-key": key,
              "content-type": "application/json",
              accept: "audio/*",
            },
            body: JSON.stringify({
              text,
              model_id: model,
              language_code: speechLanguageCode(request.language),
              voice_settings: deliverySettings[request.delivery ?? "warm"],
              apply_text_normalization: "auto",
            }),
            signal,
          }
        )
      );
      if (!response.ok) return failed(response, "speech service");
      // In the account's history from here, by the id its header gives (DVC1).
      recordMade(
        deps,
        "speech",
        vendorRef(response.headers.get("history-item-id"))
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      const isOgg = outputFormat.startsWith("opus");
      const durationMs = isOgg ? oggDurationMs(bytes) : undefined;
      ctl.account?.({
        kind: "speech",
        model,
        audioSeconds: durationMs === undefined ? undefined : durationMs / 1000,
        costMicros: rate === undefined ? undefined : text.length * rate,
        state: "finished",
        startedAt,
        endedAt: deps.now(),
      });
      if (bytes.length === 0) {
        throw new PortError("voice.unreadable", "The speech came back empty.", {
          retryable: true,
        });
      }
      if (
        isOgg &&
        Buffer.from(bytes.subarray(0, 4)).toString("latin1") !== "OggS"
      ) {
        throw new PortError(
          "voice.unreadable",
          "The speech did not come back as Ogg Opus.",
          { retryable: true }
        );
      }
      const mediaType = isOgg ? "audio/ogg" : "audio/mpeg";
      return durationMs === undefined
        ? { bytes, mediaType }
        : { bytes, mediaType, durationMs };
    },
  };
}
