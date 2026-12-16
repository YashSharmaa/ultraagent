/**
 * Sound effects, instrumental music and voice isolation through ElevenLabs (the files-and-media
 * round, B5; decisions MNS1 to MNS6), read on 2026-11-16:
 *
 * - `POST /v1/sound-generation`: `text`, `duration_seconds` (0.5 to 30), `loop`, `prompt_influence`
 *   and `model_id`, with `output_format` in the query. On `eleven_text_to_sound_v3` since the sound
 *   round (2026-11-17): v2 is removed on 2027-03-01, and on the account v3 honoured `loop` (3 of 3
 *   pairs joined cleanly with it and broke without it) and a `duration_seconds` exactly.
 * - `POST /v1/music`: `prompt`, `music_length_ms` (3,000 to 600,000), `model_id`,
 *   `force_instrumental`, which this adapter always sets, so no words are ever sung, and
 *   `sign_with_c2pa`, a machine-readable AI label in the MP3, free (SNA3). On `music_v2_5`, since
 *   `music_v1` is removed on 2027-01-31; it took this exact request on the account.
 * - `POST /v1/audio-isolation`: the recording as the multipart field `audio`; its id comes back in
 *   the header `audio-isolation-id`.
 *
 * Every request goes to the host `ELEVENLABS_RESIDENCY` names, and carries `enable_logging=false`
 * only where `ELEVENLABS_ZERO_RETENTION` says the account has Zero Retention Mode (Enterprise), as
 * the voice adapter does. The host table is this adapter's own copy, since an adapter never
 * imports another.
 */
import { PortError } from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import type { MadeSound, SoundPort } from "@core/ports/sound";
import { soundFailureCodes } from "@core/ports/sound";
import type { VendorItemKind } from "@core/ports/vendor-items";

const elevenlabsHosts = {
  default: "api.elevenlabs.io",
  us: "api.us.elevenlabs.io",
  eu: "api.eu.residency.elevenlabs.io",
  in: "api.in.residency.elevenlabs.io",
  sg: "api.sg.residency.elevenlabs.io",
} as const;

export const soundEffectModel = "eleven_text_to_sound_v3";
export const musicModel = "music_v2_5";
/** Not a model ElevenLabs names; how this adapter's isolation calls show on the ledger. */
export const isolationModel = "audio_isolation";

/** MP3 at 44.1 kHz and 128 kbps: what every phone and player opens, and what we label. */
const outputFormat = "mp3_44100_128";

/** The vendor's own ranges, so a request it would turn down is never sent. */
const effectSeconds = { min: 0.5, max: 30 } as const;
const musicSeconds = { min: 3, max: 600 } as const;
/** A recording sent to be cleaned; ours are far less, since the caller caps them at minutes. */
const maxIsolationBytes = 100 * 1024 * 1024;
/** The most words a prompt carries, well inside what either endpoint takes. */
const maxPromptChars = 2000;

/**
 * Prices in millionths of a dollar a second, from the API price page (read 2026-11-16 and again on
 * 2026-11-17, one rate for every model of each): sound effects $0.12 a minute, music $0.15 a
 * minute, isolation $0.12 a minute. A sound effect's minimum charge is not in any source, so its
 * figure is by length and may be low.
 */
const microsPerSecond: ReadonlyMap<string, number> = new Map([
  [soundEffectModel, 0.12e6 / 60],
  [musicModel, 0.15e6 / 60],
  [isolationModel, 0.12e6 / 60],
]);

/** Music takes minutes to make; a sound effect or an isolation far less. */
const limitsMs = {
  effect: 60_000,
  music: 5 * 60_000,
  isolation: 5 * 60_000,
} as const;
const retryWaitMs = 600;

function present(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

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
    soundFailureCodes.residencyUnknown,
    "ELEVENLABS_RESIDENCY names no ElevenLabs environment."
  );
}

function zeroRetentionOn(env: AdapterDeps["env"]) {
  return env.ELEVENLABS_ZERO_RETENTION?.trim().toLowerCase() === "on";
}

/** An id a vendor header gave, if it is one: letters, digits, `_` and `-`, at most 100. */
function vendorRef(value: string | null) {
  const trimmed = value?.trim();
  return trimmed !== undefined && /^[\w-]{1,100}$/u.test(trimmed)
    ? trimmed
    : undefined;
}

/**
 * Which header carries the id each kind is kept by, read on the account on 2026-11-17: a song's
 * `song-id`, and an isolation's `audio-isolation-id` (the sound round's probe c; round 3d read
 * `history-item-id`, which an isolation never carries, so none was ever recorded). A sound effect
 * came back with no id at all, so it is recorded with none, and kept until cleared by hand (SNA5).
 */
const refHeaderOf: Readonly<
  Record<"sound" | "music" | "isolation", string | undefined>
> = {
  sound: undefined,
  music: "song-id",
  isolation: "audio-isolation-id",
};

/**
 * What ElevenLabs now keeps, by the id it gave back where it gave one (DVC1). Never the sound.
 * Zero retention covers speech and transcription alone, so sound, music and isolation are
 * recorded under it too (finding 25).
 */
function recordMade(
  deps: AdapterDeps,
  kind: Extract<VendorItemKind, "sound" | "music" | "isolation">,
  response: Response
) {
  const header = refHeaderOf[kind];
  deps.vendorItems?.made({
    vendor: "elevenlabs",
    kind,
    ref:
      header === undefined
        ? undefined
        : vendorRef(response.headers.get(header)),
    place: placeOf(deps.env),
    madeAt: deps.now(),
  });
}

function query(env: AdapterDeps["env"], extra: Record<string, string>) {
  const params = new URLSearchParams(extra);
  if (zeroRetentionOn(env)) params.set("enable_logging", "false");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

function requireKey(deps: AdapterDeps) {
  const key = deps.env.ELEVENLABS_API_KEY;
  if (!key) {
    throw new PortError(
      soundFailureCodes.missingKey,
      "ELEVENLABS_API_KEY is not set.",
      {
        retryable: true,
      }
    );
  }
  return key;
}

function unreachable(cause: unknown) {
  return new PortError(
    soundFailureCodes.unreachable,
    "The sound vendor did not answer.",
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
  limitMs: number
) {
  const attempt = () =>
    send(AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]));
  const canRetry = () =>
    !ctl.signal.aborted &&
    (ctl.deadlineAt === undefined || deps.now() + retryWaitMs < ctl.deadlineAt);
  try {
    const first = await attempt();
    if (!(first.status === 429 || first.status >= 500) || !canRetry())
      return first;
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
    throw new PortError(
      soundFailureCodes.keyRefused,
      `The ${what} refused the key.`,
      {
        retryable: true,
      }
    );
  }
  // A prompt naming someone's music or a file it cannot read: either way, not this request.
  if (
    response.status === 400 ||
    response.status === 415 ||
    response.status === 422
  ) {
    throw new PortError(
      soundFailureCodes.refused,
      `The ${what} turned this request down.`
    );
  }
  throw new PortError(
    soundFailureCodes.status,
    `The ${what} answered ${String(response.status)}.`,
    {
      retryable: true,
    }
  );
}

function prompt(words: string) {
  const text = words.trim();
  if (text === "")
    throw new PortError(soundFailureCodes.empty, "There is nothing to make.");
  if (text.length > maxPromptChars) {
    throw new PortError(
      soundFailureCodes.tooLong,
      "This description is too long to send."
    );
  }
  return text;
}

function secondsWithin(
  seconds: number,
  range: { readonly min: number; readonly max: number }
) {
  if (!Number.isFinite(seconds) || seconds < range.min || seconds > range.max) {
    throw new PortError(
      soundFailureCodes.tooLong,
      `A length of ${String(seconds)} s is outside ${String(range.min)} to ${String(range.max)} s.`
    );
  }
  return seconds;
}

async function bodyOf(response: Response): Promise<MadeSound> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw new PortError(
      soundFailureCodes.unreadable,
      "The sound came back empty.",
      {
        retryable: true,
      }
    );
  }
  const type =
    response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  return { bytes, mediaType: type === "" ? "audio/mpeg" : type };
}

export function elevenlabsSoundPrice(usage: CallUsage) {
  return usage.kind === "speech" ? usage.costMicros : undefined;
}

export function createElevenlabsSoundPort(deps: AdapterDeps): SoundPort {
  function account(
    ctl: Ctl,
    model: string,
    seconds: number | undefined,
    startedAt: number,
    state: CallUsage["state"]
  ) {
    const rate = microsPerSecond.get(model);
    ctl.account?.({
      kind: "speech",
      model,
      audioSeconds: seconds,
      costMicros:
        seconds === undefined || rate === undefined
          ? undefined
          : Math.ceil(seconds * rate),
      state,
      startedAt,
      endedAt: deps.now(),
    });
  }

  async function makeFrom(
    ctl: Ctl,
    kind: "sound" | "music",
    path: string,
    model: string,
    seconds: number,
    body: Readonly<Record<string, string | number | boolean>>,
    limitMs: number,
    what: string
  ) {
    const key = requireKey(deps);
    const host = hostFor(deps.env);
    const startedAt = deps.now();
    const response = await call(
      deps,
      ctl,
      (signal) =>
        deps.fetch(
          `https://${host}${path}${query(deps.env, { output_format: outputFormat })}`,
          {
            method: "POST",
            headers: {
              "xi-api-key": key,
              "content-type": "application/json",
              accept: "audio/*",
            },
            body: JSON.stringify(body),
            signal,
          }
        ),
      limitMs
    );
    if (!response.ok) {
      account(ctl, model, undefined, startedAt, "finished");
      return failed(response, what);
    }
    account(ctl, model, seconds, startedAt, "finished");
    recordMade(deps, kind, response);
    return bodyOf(response);
  }

  return {
    async soundEffect(request, ctl) {
      const seconds = secondsWithin(request.seconds, effectSeconds);
      return makeFrom(
        ctl,
        "sound",
        "/v1/sound-generation",
        soundEffectModel,
        seconds,
        {
          text: prompt(request.prompt),
          duration_seconds: seconds,
          loop: request.loop === true,
          prompt_influence: 0.3,
          model_id: soundEffectModel,
        },
        limitsMs.effect,
        "sound effect service"
      );
    },

    async music(request, ctl) {
      const seconds = secondsWithin(request.seconds, musicSeconds);
      return makeFrom(
        ctl,
        "music",
        "/v1/music",
        musicModel,
        seconds,
        {
          prompt: prompt(request.prompt),
          music_length_ms: Math.round(seconds * 1000),
          model_id: musicModel,
          // Always: no lyrics are written or sung, so no song's words can come back.
          force_instrumental: true,
          // A C2PA manifest in the MP3: a machine-readable AI label under ours, free (SNA3).
          sign_with_c2pa: true,
        },
        limitsMs.music,
        "music service"
      );
    },

    async isolateVoice(request, ctl) {
      const key = requireKey(deps);
      const host = hostFor(deps.env);
      const { audio } = request;
      if (audio.bytes.length === 0) {
        throw new PortError(
          soundFailureCodes.empty,
          "There is no recording to clean."
        );
      }
      if (audio.bytes.length > maxIsolationBytes) {
        throw new PortError(
          soundFailureCodes.tooLarge,
          "This recording is over the cleaner's limit."
        );
      }
      const form = new FormData();
      form.set(
        "audio",
        new Blob([Buffer.from(audio.bytes)], { type: audio.mediaType }),
        "recording"
      );
      form.set("file_format", "other");
      // Written in one piece before the request starts, as the voice adapter does (HX13).
      const encoded = new Response(form);
      const body = new Uint8Array(await encoded.arrayBuffer());
      const contentType = encoded.headers.get("content-type") ?? "";
      const startedAt = deps.now();
      const response = await call(
        deps,
        ctl,
        (signal) =>
          deps.fetch(
            `https://${host}/v1/audio-isolation${query(deps.env, {})}`,
            {
              method: "POST",
              headers: {
                "xi-api-key": key,
                "content-type": contentType,
                accept: "audio/*",
              },
              body,
              signal,
            }
          ),
        limitsMs.isolation
      );
      const seconds =
        audio.durationMs === undefined ? undefined : audio.durationMs / 1000;
      account(
        ctl,
        isolationModel,
        response.ok ? seconds : undefined,
        startedAt,
        "finished"
      );
      if (!response.ok) return failed(response, "voice cleaner");
      recordMade(deps, "isolation", response);
      return bodyOf(response);
    },
  };
}
