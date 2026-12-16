/**
 * The AI label on every made audio file (the files-and-media round, B5; decisions MNS2 and VS3): a
 * tiny ID3v2.3 writer that puts "(AI voice)", "(AI music)" or the like at the end of the title, "AI"
 * as the performer, "Made with AI" as the comment and an `AI_GENERATED` field, in front of the MPEG
 * audio, after taking off any tag the vendor or anyone else put there. A player, a phone's music
 * app and Telegram's own player all show the title, so the label travels with the file.
 *
 * The bytes may be a person's (a cleaned recording), so every read is bounded: a tag whose size runs
 * past the file ends the read, a frame that claims more than its tag holds ends it, and each walk
 * stops after a fixed number of steps. Pure.
 */

/** What a made file is, and so how its title ends. */
export type AiAudioKind = "voice" | "music" | "sound" | "cleaned";

const suffixes: Readonly<Record<AiAudioKind, string>> = {
  voice: "(AI voice)",
  music: "(AI music)",
  sound: "(AI sound effect)",
  cleaned: "(cleaned up by AI)",
};

/** The comment in the tags: made, or a person's own recording that AI cleaned up. */
const aiAudioComments: Readonly<Record<AiAudioKind, string>> = {
  voice: "Made with AI",
  music: "Made with AI",
  sound: "Made with AI",
  cleaned: "Cleaned up with AI",
};

/** The caption under the file in the chat: the visible half of the label, every time. */
export const aiAudioCaptions: Readonly<Record<AiAudioKind, string>> = {
  voice: "Read by an AI voice, not a person.",
  music: "Music made with AI.",
  sound: "Sound effect made with AI.",
  cleaned: "Cleaned up with AI: the background taken out.",
};

/** The performer a player shows; a cleaned recording is the person's own, so it names none. */
export const aiAudioPerformers: Readonly<
  Record<AiAudioKind, string | undefined>
> = {
  voice: "AI voice",
  music: "AI",
  sound: "AI",
  cleaned: undefined,
};

/** What a title's own words may be: no controls, no marks that turn text around, one line. */
function cleanTitle(words: string, maxChars: number) {
  const flat = words
    .normalize("NFC")
    .replaceAll(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const graphemes = [
    ...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(flat),
  ];
  return graphemes
    .slice(0, maxChars)
    .map((part) => part.segment)
    .join("")
    .trim();
}

/**
 * The title a made file carries: its own words, cut to `maxChars`, then the kind's label, once. A
 * label a person or a model already wrote in is not counted as the label: ours always ends it.
 */
export function aiAudioTitle(
  words: string,
  kind: AiAudioKind,
  fallback: string,
  maxChars = 60
) {
  const own = cleanTitle(words, maxChars) || cleanTitle(fallback, maxChars);
  return `${own} ${suffixes[kind]}`;
}

/** Whether a title ends with the label its kind needs. */
export function titleIsLabelled(title: string | undefined, kind: AiAudioKind) {
  return title?.endsWith(suffixes[kind]) === true;
}

// Writing ---------------------------------------------------------------------------------------

/** UTF-16 with its byte order mark, which every ID3v2.3 reader takes for any script. */
function utf16(text: string, terminated: boolean) {
  const out = new Uint8Array(2 + text.length * 2 + (terminated ? 2 : 0));
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    out[2 + at * 2] = unit & 0xff;
    out[3 + at * 2] = unit >> 8;
  }
  return out;
}

function join(parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function frame(id: string, body: Uint8Array) {
  const head = new Uint8Array(10);
  for (let at = 0; at < 4; at += 1) head[at] = id.charCodeAt(at);
  // ID3v2.3 frame sizes are plain 32-bit big-endian; flags stay zero.
  head[4] = (body.length >>> 24) & 0xff;
  head[5] = (body.length >>> 16) & 0xff;
  head[6] = (body.length >>> 8) & 0xff;
  head[7] = body.length & 0xff;
  return join([head, body]);
}

const textFrame = (id: string, text: string) =>
  frame(id, join([Uint8Array.of(1), utf16(text, false)]));

/** The tag's own size is "syncsafe": seven bits a byte, so no byte of it looks like a frame sync. */
function syncsafe(size: number) {
  return Uint8Array.of(
    (size >>> 21) & 0x7f,
    (size >>> 14) & 0x7f,
    (size >>> 7) & 0x7f,
    size & 0x7f
  );
}

export interface AiAudioLabel {
  readonly title: string;
  readonly kind: AiAudioKind;
}

/**
 * The MPEG audio with our tag in front and nobody else's anywhere: a leading ID3v2 tag (or several)
 * and a trailing ID3v1 tag are taken off first. Undefined where what is left is not MPEG audio,
 * so nothing unlabelled or unknown is ever handed on as a labelled MP3.
 */
export function labelMp3(
  bytes: Uint8Array,
  label: AiAudioLabel
): Uint8Array | undefined {
  const audio = mpegAudioOf(bytes);
  if (audio === undefined) return undefined;
  const performer = aiAudioPerformers[label.kind];
  const comment = aiAudioComments[label.kind];
  const frames = join([
    textFrame("TIT2", label.title),
    ...(performer === undefined ? [] : [textFrame("TPE1", performer)]),
    frame(
      "COMM",
      join([
        Uint8Array.of(1),
        Uint8Array.from([0x65, 0x6e, 0x67]),
        utf16("", true),
        utf16(comment, false),
      ])
    ),
    frame(
      "TXXX",
      join([
        Uint8Array.of(1),
        utf16("AI_GENERATED", true),
        utf16("true", false),
      ])
    ),
  ]);
  const header = join([
    Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0]),
    syncsafe(frames.length),
  ]);
  return join([header, frames, audio]);
}

// Reading ---------------------------------------------------------------------------------------

const maxTags = 4;
const maxFrames = 256;

interface Id3Header {
  readonly major: number;
  readonly flags: number;
  /** Where the tag ends, header and footer included. */
  readonly end: number;
}

function syncsafeAt(bytes: Uint8Array, at: number) {
  let size = 0;
  for (let step = 0; step < 4; step += 1) {
    const byte = bytes[at + step];
    if (byte === undefined || byte > 0x7f) return undefined;
    size = size * 128 + byte;
  }
  return size;
}

function id3At(bytes: Uint8Array, at: number): Id3Header | undefined {
  if (at + 10 > bytes.length) return undefined;
  if (bytes[at] !== 0x49 || bytes[at + 1] !== 0x44 || bytes[at + 2] !== 0x33)
    return undefined;
  const major = bytes[at + 3] ?? 0;
  if (major < 2 || major > 4) return undefined;
  const size = syncsafeAt(bytes, at + 6);
  if (size === undefined) return undefined;
  const flags = bytes[at + 5] ?? 0;
  const footer = major === 4 && (flags & 0x10) !== 0 ? 10 : 0;
  const end = at + 10 + size + footer;
  return end <= bytes.length ? { major, flags, end } : undefined;
}

const versionOf = (header: number) => (header >> 3) & 3;
const layerOf = (header: number) => (header >> 1) & 3;

const bitratesV1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
] as const;
const bitratesV2 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
] as const;
/** By the version bits: 0 is MPEG 2.5, 1 is reserved, 2 is MPEG 2 and 3 is MPEG 1. */
const sampleRates = [
  [11_025, 12_000, 8000],
  undefined,
  [22_050, 24_000, 16_000],
  [44_100, 48_000, 32_000],
] as const;

interface MpegFrame {
  readonly length: number;
  readonly samples: number;
  readonly sampleRate: number;
}

/** A Layer III frame header at `at`, or undefined: the only kind of MPEG audio we make or send. */
function mpegFrameAt(bytes: Uint8Array, at: number): MpegFrame | undefined {
  const b0 = bytes[at];
  const b1 = bytes[at + 1];
  const b2 = bytes[at + 2];
  if (
    b0 !== 0xff ||
    b1 === undefined ||
    b2 === undefined ||
    (b1 & 0xe0) !== 0xe0
  )
    return undefined;
  const version = versionOf(b1);
  if (version === 1 || layerOf(b1) !== 1) return undefined;
  const bitrate = (version === 3 ? bitratesV1 : bitratesV2)[b2 >> 4];
  const sampleRate = sampleRates[version]?.[(b2 >> 2) & 3];
  if (!bitrate || sampleRate === undefined) return undefined;
  const padding = (b2 >> 1) & 1;
  const perFrame = version === 3 ? 144 : 72;
  const length = Math.floor((perFrame * bitrate * 1000) / sampleRate) + padding;
  return { length, samples: version === 3 ? 1152 : 576, sampleRate };
}

/** Where the MPEG audio starts and ends, past any ID3v2 tags in front and an ID3v1 tag behind. */
function audioBounds(bytes: Uint8Array) {
  let start = 0;
  for (let step = 0; step < maxTags; step += 1) {
    const tag = id3At(bytes, start);
    if (tag === undefined) break;
    start = tag.end;
  }
  let end = bytes.length;
  if (
    end - start >= 128 &&
    bytes[end - 128] === 0x54 &&
    bytes[end - 127] === 0x41 &&
    bytes[end - 126] === 0x47
  ) {
    end -= 128;
  }
  return { start, end };
}

/**
 * The MPEG audio alone, or undefined unless it starts with a whole Layer III frame whose next frame
 * is where the first says (or the audio ends there): one lucky 0xFF byte is not an MP3.
 */
function mpegAudioOf(bytes: Uint8Array) {
  const { start, end } = audioBounds(bytes);
  const audio = bytes.subarray(start, end);
  const first = mpegFrameAt(audio, 0);
  if (first === undefined || first.length > audio.length) return undefined;
  if (
    first.length < audio.length &&
    mpegFrameAt(audio, first.length) === undefined
  )
    return undefined;
  return audio;
}

/** Whether these bytes are an MP3 we can label and say the length of. */
export const isMp3 = (bytes: Uint8Array) => mpegAudioOf(bytes) !== undefined;

/** The most frames one walk visits: past six hours at 44.1 kHz, and short of a long loop. */
const maxMpegFrames = 1_000_000;
/** How far a walk looks for the next frame past a broken one before it stops. */
const resyncBytes = 4096;

/**
 * How long an MP3 plays, by walking its frames: undefined where it holds none. Nothing is
 * guessed from a header that claims a length, since a header is whatever someone wrote.
 */
export function mp3DurationMs(bytes: Uint8Array) {
  const audio = mpegAudioOf(bytes);
  if (audio === undefined) return undefined;
  let at = 0;
  let seconds = 0;
  let frames = 0;
  while (at < audio.length && frames < maxMpegFrames) {
    const found = mpegFrameAt(audio, at);
    if (found === undefined) {
      let next = at + 1;
      const stop = Math.min(audio.length, at + resyncBytes);
      while (next < stop && mpegFrameAt(audio, next) === undefined) next += 1;
      if (next >= stop) break;
      at = next;
      continue;
    }
    if (at + found.length > audio.length) break;
    seconds += found.samples / found.sampleRate;
    frames += 1;
    at += found.length;
  }
  return frames === 0 ? undefined : Math.round(seconds * 1000);
}

function decodeText(body: Uint8Array) {
  const encoding = body[0];
  const rest = body.subarray(1);
  const decoder =
    encoding === 0
      ? new TextDecoder("latin1")
      : encoding === 1
        ? new TextDecoder("utf-16")
        : encoding === 2
          ? new TextDecoder("utf-16be")
          : new TextDecoder("utf-8");
  return decoder.decode(rest).replaceAll("\0", "");
}

/** A COMM or TXXX body's parts: its description and its text, split at the encoding's terminator. */
function splitAtTerminator(body: Uint8Array, skip: number) {
  const encoding = body[0];
  const wide = encoding === 1 || encoding === 2;
  for (let at = skip; at + (wide ? 1 : 0) < body.length; at += wide ? 2 : 1) {
    if (body[at] === 0 && (!wide || body[at + 1] === 0)) {
      const width = wide ? 2 : 1;
      return {
        description: decodeText(
          Uint8Array.of(encoding ?? 0, ...body.subarray(skip, at))
        ),
        text: decodeText(
          Uint8Array.of(encoding ?? 0, ...body.subarray(at + width))
        ),
      };
    }
  }
  return undefined;
}

export interface ReadLabel {
  readonly title?: string | undefined;
  readonly performer?: string | undefined;
  readonly comment?: string | undefined;
  readonly aiGenerated?: boolean | undefined;
}

/** The first ID3v2.3 or v2.4 tag's title, performer, comment and AI field, read with bounds. */
export function readMp3Label(bytes: Uint8Array): ReadLabel | undefined {
  const tag = id3At(bytes, 0);
  if (tag === undefined || tag.major < 3) return undefined;
  // A tag written unsynchronised needs undoing first, which we never write and never trust.
  if ((tag.flags & 0x80) !== 0) return undefined;
  let title: string | undefined;
  let performer: string | undefined;
  let comment: string | undefined;
  let aiGenerated: boolean | undefined;
  let at = 10;
  for (let step = 0; step < maxFrames && at + 10 <= tag.end; step += 1) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (!/^[A-Z0-9]{4}$/u.test(id)) break;
    const size =
      tag.major === 4
        ? syncsafeAt(bytes, at + 4)
        : ((bytes[at + 4] ?? 0) * 0x1_00_00_00 +
            ((bytes[at + 5] ?? 0) << 16) +
            ((bytes[at + 6] ?? 0) << 8) +
            (bytes[at + 7] ?? 0)) >>>
          0;
    if (size === undefined || size === 0 || at + 10 + size > tag.end) break;
    const body = bytes.subarray(at + 10, at + 10 + size);
    if (id === "TIT2") title = decodeText(body);
    if (id === "TPE1") performer = decodeText(body);
    if (id === "COMM") comment = splitAtTerminator(body, 4)?.text;
    if (id === "TXXX") {
      const field = splitAtTerminator(body, 1);
      if (field?.description === "AI_GENERATED")
        aiGenerated = field.text === "true";
    }
    at += 10 + size;
  }
  return { title, performer, comment, aiGenerated };
}
