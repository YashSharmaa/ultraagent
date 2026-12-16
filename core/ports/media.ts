import type { Ctl } from "./common";
import type { IndexSpread } from "./video-schedule";

export type ImageFormat =
  | "jpeg"
  | "png"
  | "gif"
  | "webp"
  | "heic"
  | "avif"
  | "tiff";

export type AudioContainer =
  | "caf"
  | "aac"
  | "ogg"
  | "amr"
  | "m4a"
  | "3gp"
  | "mp3"
  | "wav"
  | "aiff"
  | "webm"
  | "flac";

/** What a transcode can produce. */
export type AudioTarget = "m4a" | "ogg-opus";

/**
 * The formats a person's phone plays as a voice bubble. `speech` is for a transcriber,
 * which needs far less than a listener does.
 */
export type AudioProfile = "speech" | "listening";

export interface ImageLimits {
  /** What a decoder may be asked to hold. Over this, nothing is decoded at all. */
  readonly maxPixels: number;
  readonly maxBytes: number;
  readonly maxSidePx: number;
  /** Past this much wall clock the work is stopped and the image is refused. */
  readonly maxMs: number;
}

export interface NormalizeImageRequest {
  readonly bytes: Uint8Array;
  /** Detected from the bytes by the caller, never taken from a name or a header. */
  readonly format: ImageFormat;
  readonly limits: ImageLimits;
  /**
   * A grid this many pixels a side of the picture as drawn, for a card's colours (decision CD2).
   * Left out, none is made.
   */
  readonly sample?: number | undefined;
}

/** A picture's pixels at a few to a side, four bytes each (red, green, blue, alpha), row by row. */
export interface ImageSample {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface NormalizedImage {
  /** Freshly encoded pixels, with nothing else from the original file. */
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg" | "image/png";
  readonly width: number;
  readonly height: number;
  /** Frames left behind, for an animation. Only the first goes on. */
  readonly droppedFrames: number;
  /** The grid `sample` asked for, where it could be made. */
  readonly sample?: ImageSample | undefined;
}

export interface TranscodeRequest {
  readonly bytes: Uint8Array;
  /** Detected from the bytes by the caller. */
  readonly container: AudioContainer;
  readonly to: AudioTarget;
  readonly profile: AudioProfile;
  /** Anything longer is cut at this point, and the result says so. */
  readonly maxSeconds: number;
  readonly maxMs: number;
  /**
   * Where to start, in seconds from the beginning, for one piece of a long recording (decision
   * MTH2). Left out, the start.
   */
  readonly fromSeconds?: number | undefined;
}

export interface TranscodedAudio {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  /** Output that reached `maxSeconds`, so there may be more that was not converted. */
  readonly truncated: boolean;
}

/** What a document's bytes turned out to hold. */
export type DocumentKind =
  | "docx"
  | "xlsx"
  | "pptx"
  | "html"
  | "text"
  /** A Keynote, Pages or Numbers file, read through the PDF preview inside it (MOF5). */
  | "iwork";

export interface ExtractTextRequest {
  readonly bytes: Uint8Array;
  /** `zip` holds an office file or anything else. `text` and `html` are plain text. */
  readonly format: "zip" | "text" | "html";
  /** Reading stops at this much text. What it did read is returned as truncated. */
  readonly maxChars: number;
  /** The most a compressed file may expand to, in total. A bomb stops at this line. */
  readonly maxInflatedBytes: number;
  readonly maxMs: number;
  /**
   * Read a Keynote, Pages or Numbers file through the PDF preview inside it (`officeExtras`,
   * decision MOF5). Left out, such a file is refused as any zip that is not Office is.
   */
  readonly iwork?: boolean | undefined;
}

export interface ExtractedText {
  readonly kind: DocumentKind;
  readonly text: string;
  readonly truncated: boolean;
}

export interface CheckPdfRequest {
  readonly bytes: Uint8Array;
  readonly maxMs: number;
  /** Reading stops at this much text, and the result says so. */
  readonly maxTextChars: number;
}

export interface CheckedPdf {
  readonly pages: number;
  /**
   * Every word the parser can read in it: its pages, what is filled in on a form, and its
   * title. Pictures of words are not in here, because nothing reads those.
   */
  readonly text: string;
  /** It holds more than `maxTextChars`, so `text` is not all of it. */
  readonly truncated: boolean;
}

export interface PdfPagesRequest {
  readonly bytes: Uint8Array;
  /** Pages from the first, at most this many: the rest are not drawn. */
  readonly maxPages: number;
  /** A page's picture past this many pixels is not decoded (a decompression bomb). */
  readonly maxPixels: number;
  /** Scaled down to fit this many pixels on its longer side, never up. */
  readonly maxSide: number;
  readonly maxMs: number;
}

export interface PdfPagePicture {
  /** Its page, from 1. */
  readonly page: number;
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg";
  readonly width: number;
  readonly height: number;
}

export interface PdfPages {
  /** How many pages the file has, drawn or not. */
  readonly pages: number;
  /** The scanned picture of each page that has one, in page order: a page of text has none. */
  readonly pictures: readonly PdfPagePicture[];
}

/**
 * Turning what a person sends into what a model can take. A port so the choice of
 * decoder and transcoder is config: what these need on a host is a deployment matter,
 * and the pipeline in `core/media` knows nothing about it.
 *
 * Every failure is a `PortError` with a code from `mediaFailureCodes`, and a retryable
 * one moves on to the next adapter in the chain.
 */
export interface RasterizeRequest {
  /** SVG we wrote ourselves. Nothing in it may load anything from outside. */
  readonly svg: string;
  readonly maxMs: number;
  /**
   * A JPEG on white instead of a PNG, for what only takes a JPEG, such as a document's thumbnail
   * on Telegram (GAP-50). PNG when left out.
   */
  readonly format?: "png" | "jpeg" | undefined;
  /** Scaled down to fit this many pixels on its longer side, never up. */
  readonly maxSide?: number | undefined;
}

/** What holds a video, named from its bytes by the caller, which picks the demuxer (decision AC3). */
export type VideoContainer = "mp4" | "matroska" | "avi" | "ogg";

export interface ReadVideoRequest {
  readonly bytes: Uint8Array;
  /** Detected from the bytes by the caller, never taken from a name or a header. */
  readonly container: VideoContainer;
  /** At most this many stills, spread evenly over what is looked at. */
  readonly maxFrames: number;
  /** Each still fits inside this many pixels on its longer side. */
  readonly maxSidePx: number;
  /** Only this much of it is looked at and listened to. Past it, the result says so. */
  readonly maxSeconds: number;
  readonly maxMs: number;
  /**
   * Stills at exactly these times, in seconds from the start, in place of an even spread (the
   * files-and-media round, B3; decision MVQ1). A time past what is looked at draws nothing. Still
   * held to `maxFrames`.
   */
  readonly at?: readonly number[] | undefined;
  /**
   * The index's stills by the video's length (MVQ1), and a still where the picture changes, by
   * the decoder's own scene score, as many a minute as its band allows (MVQ2). Under `at`, never
   * used; with neither, the old even spread. Still held to `maxFrames`, thinned evenly past it.
   */
  readonly spread?: IndexSpread | undefined;
  /**
   * `squeezed`, the default, takes long quiet stretches out of the sound for a transcriber that
   * gives no times. `timed` also hands over the sound exactly as long as the film, so a word's
   * time is the film's time (MVQ3). `none` leaves the sound alone, for a second look.
   */
  readonly sound?: "squeezed" | "timed" | "none" | undefined;
}

/** One still from a video, freshly encoded, with nothing else from the file. */
export interface VideoFrame {
  /** Seconds from its start. */
  readonly atSeconds: number;
  /** Taken where the picture changed, rather than on the even spread (MVQ2). */
  readonly scene?: boolean | undefined;
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg";
  readonly width: number;
  readonly height: number;
}

export interface ReadVideo {
  readonly durationSeconds: number;
  /** In order of time. Empty when nothing in it could be drawn. */
  readonly frames: readonly VideoFrame[];
  /**
   * The same stills as one picture, in reading order (left to right, then down), each marked with
   * its time in its corner: a model is sent a call's newest files only (decision S4), so a film
   * goes as one file and not eight.
   */
  readonly sheet?:
    | {
        readonly bytes: Uint8Array;
        readonly mediaType: "image/jpeg";
        readonly width: number;
        readonly height: number;
        readonly columns: number;
      }
    | undefined;
  /** Its sound, ready for a transcriber. Absent when it has no sound at all. */
  readonly audio?: TranscodedAudio | undefined;
  /**
   * With `sound: "timed"`, its sound with nothing taken out, so a word heard at 75 s was said 75 s
   * into the film (MVQ3). Absent when it has no sound, or when it was not asked for.
   */
  readonly timedAudio?: TranscodedAudio | undefined;
  /** Where the picture changed, in seconds, when a `spread` with scene stills was asked for. */
  readonly sceneChangesAt?: readonly number[] | undefined;
  /** It runs past `maxSeconds`, so its end was neither looked at nor heard. */
  readonly truncated: boolean;
}

/**
 * Several pictures drawn as one, in reading order (left to right, then down), each marked in its
 * corner with its label in our own words (F91, SFC5). A call carries a message's newest few files
 * only (decision S4), so an album goes as one picture, as a film's stills do.
 */
export interface DrawSheetRequest {
  /** Already normalized: decoded and encoded again, with nothing but pixels. */
  readonly pictures: readonly { readonly bytes: Uint8Array }[];
  /** One per picture, in order, short: "1", "2". */
  readonly labels: readonly string[];
  readonly maxSidePx: number;
  readonly maxBytes: number;
  readonly maxMs: number;
}

export interface DrawnSheet {
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg";
  readonly width: number;
  readonly height: number;
  readonly columns: number;
}

/** A file code made, read for anything in it that could run or reach out (decision HX16). */
export interface InspectFileRequest {
  readonly bytes: Uint8Array;
  /** What a compressed file may expand to, in total. */
  readonly maxInflatedBytes: number;
  readonly maxMs: number;
}

/**
 * What a file holds that runs, reaches out, or could not be read, as a closed set safe for a metric
 * (decision HX16). Never anything taken from the file.
 */
export const activeContentCodes = [
  // Office files.
  "macro",
  "activex",
  "ole_object",
  "external_link",
  "data_connection",
  "remote_reference",
  "field_code",
  "launch_action",
  // PDFs.
  "pdf_javascript",
  "pdf_embedded_file",
  "pdf_xfa",
  "pdf_media",
  "pdf_unsafe_link",
  // SVG and markup.
  "script",
  "event_handler",
  "external_resource",
  "foreign_object",
  // Containers.
  "nested_archive",
  "unsafe_entry",
  // What could not be read cannot be vouched for.
  "encrypted",
  "unreadable",
] as const;
export type ActiveContentCode = (typeof activeContentCodes)[number];

export interface InspectedFormula {
  /** A sheet's name and a cell, or where a name or a rule sits. */
  readonly where: string;
  readonly text: string;
  /** Whether the file holds its last calculated value, and whether that value is an error. */
  readonly cached: "value" | "error" | "none";
}

/** How much of each zip entry an inspection hands back for the verdict to read (finding 295). */
export const entryHeadBytes = 8 * 1024 * 1024;

export interface FileInspection {
  readonly format: "xlsx" | "docx" | "pptx" | "pdf" | "svg" | "zip" | "other";
  /** Every kind of active content found, each once. Empty is the only pass. */
  readonly active: readonly ActiveContentCode[];
  /** A workbook's formulas: its cells', its names' and its rules'. */
  readonly formulas: readonly InspectedFormula[];
  /** A workbook's sheets and defined names, which its formulas may refer to. */
  readonly sheets: readonly string[];
  readonly names: readonly string[];
  /** Addresses a link in it opens, as written: hyperlinks, never anything that runs. */
  readonly links: readonly string[];
  /** A zip's own files, each by name and inflated size, already read for active content. */
  readonly entries: readonly {
    readonly name: string;
    readonly bytes: number;
    /**
     * Its first bytes, up to `entryHeadBytes`, so the verdict reads its kind and a picture's
     * camera data as it would for the file on its own (finding 295). Left out, only its name is.
     */
    readonly head?: Uint8Array | undefined;
  }[];
}

export interface MediaPort {
  /**
   * What a file code made holds that could run or reach out (decision HX16), read in place with
   * nothing rendered or run. An adapter that cannot read made files leaves it out, and then none
   * is handed back.
   */
  inspectFile?(request: InspectFileRequest, ctl: Ctl): Promise<FileInspection>;
  normalizeImage(
    request: NormalizeImageRequest,
    ctl: Ctl
  ): Promise<NormalizedImage>;
  transcodeAudio(request: TranscodeRequest, ctl: Ctl): Promise<TranscodedAudio>;
  /**
   * Stills from a video and its sound, for a model to look at and a transcriber to hear (VO-08,
   * GAP-35). An adapter that cannot open video leaves it out.
   */
  readVideo?(request: ReadVideoRequest, ctl: Ctl): Promise<ReadVideo>;
  /**
   * An album as one marked picture (F91, SFC5). An adapter that cannot draw one leaves it out, and
   * then each picture goes on its own.
   */
  drawSheet?(request: DrawSheetRequest, ctl: Ctl): Promise<DrawnSheet>;
  extractText(request: ExtractTextRequest, ctl: Ctl): Promise<ExtractedText>;
  /**
   * Whether a PDF will open, and what it says. A damaged one and a locked one fail with
   * their own codes.
   */
  checkPdf(request: CheckPdfRequest, ctl: Ctl): Promise<CheckedPdf>;
  /**
   * A scanned PDF's pages as pictures (F98), for a page reader on this machine: each page's own
   * scanned picture, decoded from the file with no script run and nothing fetched. An adapter
   * that cannot read them leaves it out, and a scan goes as the file alone, as before.
   */
  pdfPages?(request: PdfPagesRequest, ctl: Ctl): Promise<PdfPages>;
  /** A picture of our own drawing, such as a card of options, as a PNG. */
  rasterizeSvg(request: RasterizeRequest, ctl: Ctl): Promise<NormalizedImage>;
  /**
   * A GIF as a short silent H.264 MP4, for a channel with no GIF of its own (WhatsApp, decision
   * MCH3). An adapter that cannot encode video leaves it out, and then the GIF does not go there.
   */
  animationToVideo?(
    request: AnimationToVideoRequest,
    ctl: Ctl
  ): Promise<AnimationVideo>;
}

export interface AnimationToVideoRequest {
  /** Read as a GIF by the caller, from its bytes. */
  readonly bytes: Uint8Array;
  /** Anything longer is cut here. */
  readonly maxSeconds: number;
  /** The most the clip may come to; past this the encoder stops. */
  readonly maxBytes: number;
  /** The widest it is made, in pixels; a narrower one keeps its size. */
  readonly maxWidth: number;
  readonly maxMs: number;
}

export interface AnimationVideo {
  readonly bytes: Uint8Array;
  readonly mediaType: "video/mp4";
}

/** A closed set, so a code can go on a metric. Never anything from the file itself. */
export const mediaFailureCodes = {
  /** Not what it claimed, or too damaged for the decoder. */
  unreadable: "media.unreadable",
  /** More pixels, bytes or inflated size than this deployment will touch. */
  tooLarge: "media.too_large",
  /** The limit on wall clock was reached. */
  timedOut: "media.timed_out",
  /** A format nothing here reads. */
  unsupported: "media.unsupported",
  /** A file with a password. */
  encrypted: "media.encrypted",
  /** The host has no transcoder, which is a deployment problem and not the file's. */
  transcoderMissing: "media.transcoder_missing",
  /** A decoder that should be on this host would not load. */
  decoderMissing: "media.decoder_missing",
} as const;
