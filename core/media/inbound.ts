/**
 * What runs on a person's files before anything reaches the framework. Photos come out
 * as small clean JPEGs or PNGs, voice notes come out as text, documents come out as text
 * framed as data, and whatever cannot be read comes out as a plain statement that it was
 * not delivered. There is no fourth outcome: a model handed only a file's name will
 * cheerfully say it can see the file.
 *
 * Nothing here throws for a bad file or a broken dependency. One person's corrupt
 * attachment, or a host with no transcoder, is a sentence in the model's context.
 */
import {
  cardPlaces,
  maskCardsInFile,
  scanForCards,
} from "../safety/card-guard";
import type { CardFamily, FileCardRefusal } from "../safety/card-guard";
import { asSpokenWords } from "../safety/untrusted";
import { pendingFromMedia } from "../control-plane/registry/pending";
import type { PendingNote } from "../control-plane/registry/pending";
import type { FetchedAttachment, InboundAttachment } from "../ports/channel";
import { PortError } from "../ports/common";
import type { Ctl } from "../ports/common";
import { mediaFailureCodes } from "../ports/media";
import type { AudioContainer, MediaPort, VideoContainer } from "../ports/media";
import type { OcrPort } from "../ports/ocr";
import type { IndexSpread } from "../ports/video-schedule";
import type { SegmentRules } from "./captions";
import { cardSeenInStills, hearFilmTimed } from "./video-look";
import type { VoicePort } from "../ports/voice";
import { readPictureAndPage } from "../ocr/picture";
import { billArithmetic } from "../documents/invoice";
import { mediaLimits } from "./limits";
import {
  albumContext,
  documentContext,
  scannedPdfNote,
  transcriptContext,
  undeliveredNote,
  videoContext,
} from "./notes";
import {
  keptAnywaySentence,
  looksLikeEightBitText,
  originalLimits,
  originalFormatOf,
  tooLargeForChatSentence,
} from "./originals";
import type { OriginalFormat } from "./originals";
import { declaredImageSize, sniffMedia } from "./sniff";

/** What a channel hands over, once it has fetched the bytes it was told about. */
export interface InboundFile {
  readonly kind: "image" | "video" | "document" | "audio" | "voice";
  /** What the sender's app said, which is good for nothing but wording. */
  readonly declaredMediaType?: string | undefined;
  readonly name?: string | undefined;
  /** Absent when the channel could not fetch it. The model is told that too. */
  readonly bytes?: Uint8Array | undefined;
}

/** What a channel's stored attachment and its fetched bytes come to, for this pipeline. */
export function inboundFileFrom(
  attachment: InboundAttachment,
  fetched: FetchedAttachment | undefined
): InboundFile {
  return {
    kind: attachment.kind,
    declaredMediaType: fetched?.mediaType ?? attachment.mediaType,
    name: fetched?.name ?? attachment.name,
    bytes: fetched?.bytes,
  };
}

/** Exactly what the model can read, under the limits it can read them at. */
export interface DeliverableFile {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  /** A plain name of our own. What a sender called it can carry anything. */
  readonly filename: string;
}

/** A closed set, safe for a metric or a span. Never anything from the file. */
type MediaProblem =
  | "too_many_files"
  | "not_fetched"
  | "not_an_image"
  | "svg"
  | "image_failed"
  | "too_many_pixels"
  | "pdf_too_large"
  // Which card check refused a file (FCG1): a card's own code, an expiry or a code beside a number,
  // a window that may hold a card in pieces, or a card seen in a picture no reader could read.
  | "pdf_card_code"
  | "pdf_card_details"
  | "pdf_card_unsure"
  | "pdf_card_unread"
  | "image_card_code"
  | "image_card_details"
  | "image_card_unsure"
  | "image_card_unread"
  // The page reader failed on a picture that would have gone on, so no card check could run and
  // nothing of it went (KG1).
  | "image_unchecked"
  | "pdf_unchecked"
  | "video_unchecked"
  | "pdf_damaged"
  | "pdf_locked"
  | "voice_too_large"
  | "not_audio"
  | "transcoder_missing"
  | "transcode_failed"
  | "transcribe_failed"
  | "nothing_said"
  | "transcript_unsure"
  | "video"
  | "video_too_large"
  | "video_failed"
  | "document_too_large"
  | "document_failed"
  | "document_empty"
  | "unsupported";

export interface PreparedMedia {
  /** File parts for the message, for the framework to stage. */
  readonly files: readonly DeliverableFile[];
  /** One entry per piece of context: transcripts, framed documents and honest notes. */
  readonly context: readonly string[];
  /**
   * The same entries as the turn's pending notes (registry batch 5, decision PRG163), made here from
   * the words this pipeline made: the one road by which they reach a turn, since a pending note is
   * never made from a string where a turn's notes are put together. Their sentences move into
   * `config/prompts/note/` in batch 5b.
   */
  readonly notes: readonly PendingNote[];
  /**
   * What a voice note said, with any card details gone. It is what belongs in the
   * transcript, and when the message has no text of its own, it is the message.
   */
  readonly spoken: string | undefined;
  /**
   * What each recording said, a voice note's or a video's sound, by the position of the file it
   * came from: for the transcript, the danger read and the split-card check (F33, SFC1).
   */
  readonly spokenByFile: ReadonlyMap<number, string>;
  /**
   * Which of those were a video's sound. Its words are read like a voice note's, but they are not
   * the message, and the video itself, whose stills nobody has on record, stays with its row.
   */
  readonly heardInVideo: ReadonlySet<number>;
  /**
   * A file's words or pictures are in this turn, or a recording's, and nobody can say they
   * are the person's own. The gate on what a tainted turn may do reads this.
   */
  readonly untrusted: boolean;
  /**
   * Card details turned up in a recording or a file: taken out, shown by their last 4 digits, or
   * the file refused. Nothing that held one is kept as an original.
   */
  readonly cardDataRemoved: boolean;
  /**
   * A file was refused, unread, for its card details (FCG2): the person gets `copy.cardFileRefusal`.
   * A file read with its card numbers masked says nothing out of band.
   */
  readonly cardFileRefused: boolean;
  /**
   * A recording's words held card details, which were taken out of its transcript. They said the
   * number themselves, as a typed one is, so they get `copy.cardRefusal` (FCG2).
   */
  readonly cardSpoken: boolean;
  /**
   * Each number in a document the guard took for a card, by its network's family and whether a
   * card word sat near it: closed codes for `card.reference` at `internal`,
   * never a digit.
   */
  readonly cardReferences: readonly CardReference[];
  /**
   * A photo's or a scan's words read as a bill and code redid its sums, in its words' note, as a
   * PDF's are: no model needs to read its lines into `check_bill` again (F35, decision CBN4).
   */
  readonly billChecked?: boolean;
  readonly problems: readonly MediaProblem[];
  /**
   * Each file exactly as they sent it, for code (decision HX14), where `keepOriginals` asked for
   * them. Never one that held a card, and never part of the message: the caller keeps them beside
   * the conversation.
   */
  readonly originals: readonly HeldOriginal[];
}

/** A file to keep as it came, with what its bytes say it is. */
export interface HeldOriginal {
  /** Its place among the message's files. */
  readonly index: number;
  readonly bytes: Uint8Array;
  readonly format: OriginalFormat;
}

export interface MediaPorts {
  readonly media: MediaPort;
  readonly voice: Pick<VoicePort, "transcribe">;
  /**
   * The reader of photographed pages (MS item 7, WMS8; a vendor's model since LO1). Left out, a picture goes as
   * it always did; with it, a picture that reads as a bill or a statement also goes as its words.
   */
  readonly pageReader?: OcrPort | undefined;
}

/** What is known about this person that helps read what they sent. */
export interface MediaHints {
  /** See `voiceLanguageHints`. */
  readonly languages?: readonly string[] | undefined;
  /**
   * What a scan's or a scanned PDF's note says about a figure its reader may have misread, in the
   * registry's words (`note/media.scan-misread`, SXS2-C2-14): settled from its own sums where
   * they can, and asked only where they cannot and the answer rests on it. Left out, it only says
   * that a reader can misread a figure.
   */
  readonly misread?:
    | { readonly photo: string; readonly page: string }
    | undefined;
  /**
   * Videos are looked at as stills and heard (`videoUnderstanding`, decision AC3). Off, a video gets
   * the note that it cannot be watched here.
   */
  readonly video?: boolean | undefined;
  /**
   * With `video`, its stills by its length on one picture and its words heard with their times
   * (`videoMoments`, decisions MVQ1 to MVQ3). Left out, eight stills and no times, as before.
   */
  readonly videoIndex?:
    | {
        readonly spread: IndexSpread;
        readonly mostStills: number;
        readonly sidePx: number;
        readonly segments: SegmentRules;
      }
    | undefined;
  /**
   * Keep every file as it came, for code (`codeExecution`, decision HX14): the whole CSV, the
   * locked PDF, the photo before it was shrunk. Off, nothing but what a model can read is kept.
   */
  readonly keepOriginals?: boolean | undefined;
  /**
   * The files-and-media round's office work (`officeExtras`, decisions MOF3 and MOF5): a deck they
   * send can be changed and sent back, and a Keynote, Pages or Numbers file is read through its
   * preview. Off, as before.
   */
  readonly office?: boolean | undefined;
  /**
   * The market's day order, for a statement's dates that no row shows the order of: day first
   * everywhere but the US, as the money desk reads (MM-STATEMENT-READER). Day first when left out.
   */
  readonly dayFirst?: boolean | undefined;
  /**
   * The market's GST slabs, so a bill read off a picture holds a misread rate to them, as
   * `check_bill` does (MD2, A2B8). Left out, a rate is taken as printed.
   */
  readonly gstSlabsBp?: readonly number[] | undefined;
  /**
   * The message's room for stills, one for its files and its video links' films alike, so a
   * linked film spends from the same twelve as an attached one (MY1, A2B12). Left out, each call
   * has a room of its own.
   */
  readonly frameRoom?: { remaining: number } | undefined;
  /**
   * What a picture's local reading needs before it counts as a document (`localOcrConfig`): fewer
   * characters or figures, and it was a photo. Read only with `ports.pageReader`.
   */
  readonly pictureReading?:
    | {
        readonly minChars: number;
        readonly minFigures: number;
        /** A scanned PDF's pages read, from the first (F98). Left out, none are. */
        readonly scannedPdfPages?: number | undefined;
      }
    | undefined;
}

/**
 * The per-message budgets are spent in the files' own order, never in the order their reading
 * finishes, so which of two large files gets cut is the same every time (MM-STATEMENT-READER).
 * Each file waits for the files before it to have finished before it spends.
 */
function inFileOrder(count: number) {
  const done = Array.from({ length: count }, () =>
    Promise.withResolvers<undefined>()
  );
  return {
    /** Until every file before this one has finished. */
    turn: (index: number) =>
      index <= 0
        ? Promise.resolve()
        : done[index - 1]?.promise.then(() => undefined),
    finished: (index: number) => {
      done[index]?.resolve(undefined);
    },
  };
}
type FileOrder = ReturnType<typeof inFileOrder>;

/** A number a document held that the guard took for a card, as codes only. */
interface CardReference {
  readonly family: CardFamily;
  readonly carded: boolean;
}

/** The card-like numbers in a document's words, as codes, for the count 7.1 reads. */
function referencesIn(text: string): readonly CardReference[] {
  return cardPlaces(text).flatMap((place) =>
    place.finding === "card_number"
      ? [{ family: place.family ?? "other", carded: place.carded }]
      : []
  );
}

/** One file's contribution. Everything optional, because each file gives one of them. */
interface FileOutcome {
  readonly file?: DeliverableFile;
  /** A video's stills, which go on as pictures in their order. */
  readonly files?: readonly DeliverableFile[];
  readonly context?: string;
  readonly spoken?: string;
  /** The words came from a video's sound, and not a voice note's (F33). */
  readonly spokenInVideo?: boolean;
  /** `file` is a photo of theirs, one an album can go with (F91). */
  readonly picture?: boolean;
  readonly untrusted?: boolean;
  readonly cardDataRemoved?: boolean;
  /** Not delivered for its card details (FCG2). */
  readonly cardFileRefused?: boolean;
  /** A recording's words held card details, taken out (FCG2). */
  readonly cardSpoken?: boolean;
  /**
   * The card guard read only part of the file's words, so a card past where it stopped cannot be
   * ruled out: the file is never kept as an original or handed on as itself (F3Y4).
   */
  readonly partlyChecked?: boolean;
  readonly cardReferences?: readonly CardReference[];
  /** A photo's or a scan's words read as a bill whose sums code redid (F35, decision CBN4). */
  readonly billChecked?: boolean;
  readonly problems: readonly MediaProblem[];
}

const noted = (context: string, problem: MediaProblem): FileOutcome => ({
  context,
  problems: [problem],
});

function failureCode(cause: unknown) {
  return cause instanceof PortError ? cause.code : undefined;
}

function withDeadline(ctl: Ctl, ms: number): Ctl {
  return {
    ...ctl,
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(ms)]),
    deadlineAt: Math.min(ctl.deadlineAt ?? Infinity, Date.now() + ms),
  };
}

// Images ----------------------------------------------------------------------

function imageNote(file: InboundFile, reason: string) {
  return undeliveredNote({
    what: "an image",
    name: file.name,
    reason,
    ask: "ask them to send it again as a normal photo",
  });
}

/** Which card check refused a file, as the model is told it and as its closed problem code. */
type CardRefusal = FileCardRefusal | "unread";

const pdfCardProblems = {
  card_code: "pdf_card_code",
  with_details: "pdf_card_details",
  unsure: "pdf_card_unsure",
  unread: "pdf_card_unread",
} as const satisfies Record<CardRefusal, MediaProblem>;

const imageCardProblems = {
  card_code: "image_card_code",
  with_details: "image_card_details",
  unsure: "image_card_unsure",
  unread: "image_card_unread",
} as const satisfies Record<CardRefusal, MediaProblem>;

/** Why a file with a card in it was deleted, for the model's note (FCG1, FCG3; KG1). */
const cardRefusalReasons: Readonly<
  Record<CardRefusal, { readonly reason: string; readonly ask: string }>
> = {
  card_code: {
    reason:
      "It held the short code from the back of a card, so it was deleted, and nothing of it was passed to you or kept.",
    ask: "ask them to send it again with the expiry and the code on the back covered",
  },
  with_details: {
    reason:
      "It held a card number with its expiry or the code from its back beside it, so it was deleted, and nothing of it was passed to you or kept.",
    ask: "ask them to send it again with the expiry and the code on the back covered",
  },
  unsure: {
    reason:
      "It held what may be a card number written in pieces, so it was deleted, and nothing of it was passed to you or kept.",
    ask: "ask them to send it again with the card number covered",
  },
  unread: {
    reason:
      "A card number was seen in it, and it could not be read as words, so it was deleted, and nothing of it was passed to you or kept.",
    ask: "ask them to send it again with the card number covered, or as a PDF with its text in it",
  },
};

/** A file refused, unread, for its card details (FCG1 to FCG3): nothing of it goes on. */
function cardRefused(
  what: string,
  file: InboundFile,
  refusal: CardRefusal,
  problems: Record<CardRefusal, MediaProblem>,
  cardReferences: readonly CardReference[]
): FileOutcome {
  return {
    context: undeliveredNote({
      what,
      name: file.name,
      ...cardRefusalReasons[refusal],
    }),
    cardDataRemoved: true,
    cardFileRefused: true,
    cardReferences,
    problems: [problems[refusal]],
  };
}

/**
 * What a picture's reading comes to: its words, the picture withheld, a refusal, or no check at
 * all because the read failed (KG1).
 */
type PictureWords =
  | (Pick<
      FileOutcome,
      "context" | "cardDataRemoved" | "cardReferences" | "billChecked"
    > & {
      readonly refused?: undefined;
      readonly unchecked?: undefined;
      /** A card was seen in it: only its masked words go, never the picture (FCG3). */
      readonly withheld: boolean;
    })
  | {
      readonly refused: CardRefusal;
      readonly unchecked?: undefined;
      readonly cardReferences: readonly CardReference[];
    }
  | {
      readonly refused?: undefined;
      readonly withheld?: undefined;
      readonly unchecked: true;
    };

/** A read that failed is no check: the picture is held back, never sent as a clean one (KG1). */
const notChecked = { unchecked: true } as const;

/** What the model is told of a file the card guard could not check, and why nothing of it went. */
const uncheckedReason =
  "The reader that checks a file for card details failed on it just now, so nothing of it was opened or kept.";

/**
 * A picture that reads as a bill or a statement, read by the page reader, goes with its words
 * beside it (MS item 7, F98; WMS8 to WMS10), framed as any document's are. A card seen anywhere in
 * what the reader read means the picture never goes on to the reply model, as pixels or as bytes,
 * and is never kept: its words go with every card number shown by its last 4 digits, or, where its
 * words cannot be masked or did not read as a document, nothing of it goes and the person is told
 * (FCG3). The page reader is a vendor's model since v0.27.0 (LO1), so it sees the picture first.
 * A read that failed is no check, and the picture is held back (KG1). Undefined is today's
 * picture: no reader on this stack, or no document and no card.
 */
async function pictureWords(
  file: InboundFile,
  image: {
    readonly bytes: Uint8Array;
    readonly mediaType: "image/jpeg" | "image/png";
  },
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints
): Promise<PictureWords | undefined> {
  const { pageReader } = ports;
  const thresholds = hints.pictureReading;
  if (!pageReader || !thresholds) return undefined;
  const seen = await readPictureAndPage(
    pageReader,
    { bytes: image.bytes, mimeType: image.mediaType },
    { ...thresholds, dayFirst: hints.dayFirst, signal: ctl.signal }
  ).catch(() => undefined);
  if (seen === undefined || seen.failed) return notChecked;
  if (seen.page === undefined) return undefined;
  const onPage = maskCardsInFile(seen.page);
  if (onPage.verdict === "refuse") {
    return { refused: onPage.reason, cardReferences: referencesIn(seen.page) };
  }
  const carded = onPage.verdict === "masked";
  if (!seen.reading) {
    return carded
      ? { refused: "unread", cardReferences: referencesIn(seen.page) }
      : undefined;
  }
  return scanWords(file, seen.reading.text, hints, "scan", carded);
}

/**
 * What a page reader read, framed as a document's words, with every card number shown by its last
 * 4 digits (FCG1). `cardSeen` is a card the reader saw in a page's own words that this reading may
 * not hold: the picture is withheld for it all the same.
 */
function scanWords(
  file: InboundFile,
  read: string,
  hints: MediaHints,
  kind: "scan" | "scannedPdf",
  cardSeen: boolean
): Exclude<PictureWords, { readonly unchecked: true }> {
  const mask = maskCardsInFile(read);
  const cardReferences = mask.verdict === "clean" ? [] : referencesIn(read);
  if (mask.verdict === "refuse") {
    return { refused: mask.reason, cardReferences };
  }
  const withheld = cardSeen || mask.verdict === "masked";
  const { text } = mask;
  const room = mediaLimits.document.maxDeliveredCharsPerMessage;
  const truncated = text.length > room;
  return {
    context: documentContext({
      kind,
      name: file.name,
      text: truncated ? text.slice(0, room) : text,
      truncated,
      whole: truncated ? text : undefined,
      dayFirst: hints.dayFirst,
      gstSlabsBp: hints.gstSlabsBp,
      cardMasked: mask.verdict === "masked",
      withheld,
      // The registry's words for a figure its reader may have misread (SXS2-C2-14).
      misread: kind === "scan" ? hints.misread?.photo : hints.misread?.page,
    }),
    withheld,
    cardDataRemoved: withheld,
    cardReferences,
    // Its sums are in the words' note already, redone in code, as a PDF's are (F35, CBN4).
    billChecked:
      billArithmetic(truncated ? text.slice(0, room) : text, {
        gstSlabsBp: hints.gstSlabsBp,
      })?.outcome === "checked",
  };
}

/**
 * A scanned PDF read by the page reader, page by page (F98): each page's own picture from the
 * media port, read as a photographed page is (`readPicture`), and the pages that read as a bill or
 * a statement kept, in page order, so a statement's rows across pages go to code. A page whose
 * read fails is a page the card guard could not check, so nothing of the file goes (KG1). The file
 * itself still goes beside the words, unless a card was seen on a page read: then only the masked
 * words go, or nothing and the person is told (FCG3).
 */
async function scannedPdfWords(
  file: InboundFile,
  bytes: Uint8Array,
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints
): Promise<PictureWords | undefined> {
  const { pageReader } = ports;
  const reading = hints.pictureReading;
  const most = reading?.scannedPdfPages ?? 0;
  if (!pageReader || !reading || most < 1 || !ports.media.pdfPages) {
    return undefined;
  }
  const drawn = await ports.media
    .pdfPages(
      {
        bytes,
        maxPages: most,
        maxPixels: mediaLimits.pdf.scanPagePixels,
        maxSide: mediaLimits.image.maxSidePx,
        maxMs: mediaLimits.pdf.checkMs * 3,
      },
      ctl
    )
    .catch(() => undefined);
  if (!drawn || drawn.pictures.length === 0) return undefined;
  const parts: string[] = [];
  const read: number[] = [];
  let carded = false;
  const seenCards: CardReference[] = [];
  // Once a page reads as no document, no more words are kept, but every page drawn is still read
  // for a card: a cover page that reads as no document must not let a card on the page after it
  // through in the file itself (F3Y1).
  let stopped = false;
  /* oxlint-disable eslint/no-await-in-loop -- One page after the other, as one reader reads. */
  for (const picture of drawn.pictures) {
    const seen = await readPictureAndPage(
      pageReader,
      { bytes: picture.bytes, mimeType: picture.mediaType },
      { ...reading, dayFirst: hints.dayFirst, signal: ctl.signal }
    ).catch(() => undefined);
    // A page the guard could not read could hold a card: the file goes no further (KG1).
    if (seen === undefined || seen.failed) return notChecked;
    // A card on any page read, however it reads, decides for the whole file (FCG3).
    const onPage =
      seen.page === undefined ? undefined : maskCardsInFile(seen.page);
    if (onPage?.verdict === "refuse") {
      return {
        refused: onPage.reason,
        cardReferences: referencesIn(seen.page ?? ""),
      };
    }
    if (onPage?.verdict === "masked") {
      if (!seen.reading) {
        return {
          refused: "unread",
          cardReferences: referencesIn(seen.page ?? ""),
        };
      }
      carded = true;
      seenCards.push(...referencesIn(seen.page ?? ""));
    }
    // A page with no document in it ends the reading: a statement's rows after a gap would read
    // as whole.
    if (!seen.reading) stopped = true;
    if (stopped || !seen.reading) continue;
    parts.push(seen.reading.text);
    read.push(picture.page);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // A card was seen on a page whose words were not kept: nothing of the file can go (F3Y1).
  if (carded && parts.length === 0) {
    return { refused: "unread", cardReferences: seenCards };
  }
  if (parts.length === 0) return undefined;
  const framed = scanWords(
    file,
    parts.join("\n\n"),
    hints,
    "scannedPdf",
    carded
  );
  if (framed.refused !== undefined || framed.context === undefined) {
    return framed;
  }
  // Only some of its pages read: said, so no total over it reads as the whole file's (CWS6).
  // A page with no scanned picture is words the file itself carries, so only a scanned page left
  // unread, or one past the pages drawn, makes the reading part of it.
  const whole = read.length === drawn.pictures.length && drawn.pages <= most;
  return whole
    ? framed
    : {
        ...framed,
        context: `${framed.context}\n${scannedPagesNote(read, drawn.pages)}`,
      };
}

/** Which of a scan's pages its words hold, where not all of them (F98, CWS6). */
function scannedPagesNote(read: readonly number[], pages: number) {
  const shown = read.map(String).join(", ");
  return `Only page${read.length === 1 ? "" : "s"} ${shown} of its ${String(pages)} were read into the words above; the rest are in the file alone. Any total over the words is over those pages only: say so, and never give it as the whole file's.`;
}

async function prepareImage(
  file: InboundFile,
  bytes: Uint8Array,
  format: Parameters<MediaPort["normalizeImage"]>[0]["format"],
  index: number,
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints = {}
): Promise<FileOutcome> {
  const { image: limits } = mediaLimits;
  if (bytes.length > limits.maxInputBytes) {
    return noted(
      imageNote(file, "The file was too large to open here."),
      "too_many_pixels"
    );
  }
  const maxPixels = format === "heic" ? limits.maxHeicPixels : limits.maxPixels;
  // Read from the header, before any decoder holds a single pixel.
  const declared = declaredImageSize(bytes, format);
  if (declared && declared.width * declared.height > maxPixels) {
    return noted(
      imageNote(
        file,
        "It has far more pixels than a photo should, so it was not opened."
      ),
      "too_many_pixels"
    );
  }
  try {
    const image = await ports.media.normalizeImage(
      {
        bytes,
        format,
        limits: {
          maxPixels,
          maxBytes: limits.maxBytes,
          maxSidePx: limits.maxSidePx,
          maxMs: limits.maxMs,
        },
      },
      ctl
    );
    const extension = image.mediaType === "image/png" ? "png" : "jpg";
    const delivered = {
      bytes: image.bytes,
      mediaType: image.mediaType,
      filename: `image-${String(index + 1)}.${extension}`,
    };
    // Read first, an animation's first frame too: a card seen in it keeps the picture back (FCG3).
    const words = await pictureWords(file, image, ports, ctl, hints);
    if (words?.refused !== undefined) {
      return cardRefused(
        "an image",
        file,
        words.refused,
        imageCardProblems,
        words.cardReferences
      );
    }
    if (words?.unchecked === true) {
      // Not opened, not kept: a card in it could not be ruled out (KG1).
      return {
        context: imageNote(file, uncheckedReason),
        partlyChecked: true,
        problems: ["image_unchecked"],
      };
    }
    if (words?.withheld === true) {
      // Its masked words alone: no `file` and no `picture`, so no album, reaction or card of next
      // steps gets the picture either, and `cardDataRemoved` keeps it from the originals.
      return {
        context: words.context,
        untrusted: true,
        cardDataRemoved: true,
        cardReferences: words.cardReferences,
        billChecked: words.billChecked,
        problems: [],
      };
    }
    if (image.droppedFrames > 0) {
      return {
        file: delivered,
        picture: true,
        context:
          "That image is an animation. You can see only its first frame, and the rest of its frames were not delivered to you.",
        untrusted: true,
        problems: [],
      };
    }
    return {
      file: delivered,
      picture: true,
      untrusted: true,
      problems: [],
      context: words?.context,
      cardReferences: words?.cardReferences,
      billChecked: words?.billChecked,
    };
  } catch (cause) {
    const code = failureCode(cause);
    if (code === mediaFailureCodes.tooLarge) {
      return noted(
        imageNote(file, "It is too large to open here."),
        "too_many_pixels"
      );
    }
    if (code === mediaFailureCodes.unreadable) {
      return noted(
        imageNote(file, "The file is damaged, or it is not really an image."),
        "image_failed"
      );
    }
    return noted(
      imageNote(file, "Something went wrong on our side while opening it."),
      "image_failed"
    );
  }
}

// PDFs ------------------------------------------------------------------------

/**
 * A model provider turns away a broken or locked PDF, and the framework sends a file on
 * every call of a session, so one bad file would break every later turn. So nothing goes
 * through unless a real parser opened it, and when one cannot say, nothing goes through.
 * The same parser reads its words first. Only our own words of it go on where it holds a card,
 * so every card number in them is shown by its last 4 digits and the file itself never goes
 * (FCG1, amending V29 and SD9): a statement, a bill or a receipt is read over every row. A security
 * code, an expiry beside a number, a card that may be in pieces, or masked words that do not scan
 * clean, and it is refused whole, and the person is told (`maskCardsInFile`).
 */
async function preparePdf(
  file: InboundFile,
  bytes: Uint8Array,
  index: number,
  /** How much more text this message can carry, across its PDFs. */
  pdfRoom: { remaining: number },
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints = {},
  order?: FileOrder
): Promise<FileOutcome> {
  const pdfNote = (reason: string, ask: string) =>
    undeliveredNote({ what: "a PDF", name: file.name, reason, ask });
  if (bytes.length > mediaLimits.pdf.maxBytes) {
    return noted(
      pdfNote(
        "It is over the 20 MB that can be read here.",
        "ask them for a smaller copy, or the pages that matter"
      ),
      "pdf_too_large"
    );
  }
  try {
    const checked = await ports.media.checkPdf(
      {
        bytes,
        maxMs: mediaLimits.pdf.checkMs,
        maxTextChars: mediaLimits.pdf.maxScannedChars,
      },
      ctl
    );
    const { pages, truncated } = checked;
    let { text } = checked;
    if (truncated) {
      return {
        ...noted(
          pdfNote(
            "It has too many words in it to check here.",
            "ask them for a shorter copy, or the pages that matter"
          ),
          "pdf_too_large"
        ),
        partlyChecked: true,
      };
    }
    // The room is spent in the files' order, so the same file is cut every time.
    await order?.turn(index);
    const mask = maskCardsInFile(text);
    const cardReferences = mask.verdict === "clean" ? [] : referencesIn(text);
    if (mask.verdict === "refuse") {
      return cardRefused(
        "a PDF",
        file,
        mask.reason,
        pdfCardProblems,
        cardReferences
      );
    }
    const cardMasked = mask.verdict === "masked";
    ({ text } = mask);
    // Its words, wherever it has enough of them, which were as accurate and a second faster, and
    // they weigh nothing on every call after this one (decision H10). A scan or a slide deck
    // has little to read, so the file itself goes, this once.
    if (hasWordsToGoOn(text, pages) && text.length <= pdfRoom.remaining) {
      pdfRoom.remaining -= text.length;
      return {
        context: documentContext({
          kind: "pdf",
          name: file.name,
          text,
          truncated: false,
          dayFirst: hints.dayFirst,
          gstSlabsBp: hints.gstSlabsBp,
          cardMasked,
        }),
        untrusted: true,
        cardDataRemoved: cardMasked,
        cardReferences,
        problems: [],
      };
    }
    // A card was in its words, so the file itself never goes, however few words it has or however
    // little room is left: what fits of its masked words, or a note (FCG1).
    if (cardMasked) {
      if (pdfRoom.remaining <= 0) {
        return {
          ...noted(
            pdfNote(
              "This message had more to read than fits in one go.",
              "ask them to send it again on its own"
            ),
            "pdf_too_large"
          ),
          cardDataRemoved: true,
          cardReferences,
        };
      }
      const cut = text.length > pdfRoom.remaining;
      const part = cut ? text.slice(0, pdfRoom.remaining) : text;
      pdfRoom.remaining -= part.length;
      return {
        context: documentContext({
          kind: "pdf",
          name: file.name,
          text: part,
          truncated: cut,
          whole: cut ? text : undefined,
          dayFirst: hints.dayFirst,
          gstSlabsBp: hints.gstSlabsBp,
          cardMasked,
        }),
        untrusted: true,
        cardDataRemoved: true,
        cardReferences,
        problems: cut ? ["pdf_too_large"] : [],
      };
    }
    // Too many pages to send whole: what fits of its words, or a note, never a cost bomb.
    if (pages > mediaLimits.pdf.maxFilePages) {
      if (hasWordsToGoOn(text, pages) && pdfRoom.remaining > 0) {
        const part = text.slice(0, pdfRoom.remaining);
        pdfRoom.remaining = 0;
        return {
          context: documentContext({
            kind: "pdf",
            name: file.name,
            text: part,
            truncated: true,
            whole: text,
            wholeCut: truncated,
            dayFirst: hints.dayFirst,
            gstSlabsBp: hints.gstSlabsBp,
          }),
          untrusted: true,
          cardReferences,
          problems: ["pdf_too_large"],
        };
      }
      return noted(
        pdfNote(
          `It has ${String(pages)} pages, more than can be looked at here in one go.`,
          "ask them for the pages that matter"
        ),
        "pdf_too_large"
      );
    }
    // The file itself goes, so a scan is told what a PDF's words are told (MM-BILL-ASKED), and
    // where this machine reads its pages, with what they say beside it for code (F98). A card
    // seen on a page keeps the file back: its masked words alone, or nothing (FCG3).
    const read = await scannedPdfWords(file, bytes, ports, ctl, hints);
    if (read?.refused !== undefined) {
      return cardRefused(
        "a PDF",
        file,
        read.refused,
        pdfCardProblems,
        read.cardReferences
      );
    }
    if (read?.unchecked === true) {
      return {
        context: pdfNote(uncheckedReason, "ask them to send it again"),
        partlyChecked: true,
        problems: ["pdf_unchecked"],
      };
    }
    if (read?.withheld === true) {
      return {
        context: read.context,
        untrusted: true,
        cardDataRemoved: true,
        cardReferences: read.cardReferences,
        problems: [],
      };
    }
    return {
      file: {
        bytes,
        mediaType: "application/pdf",
        filename: `document-${String(index + 1)}.pdf`,
      },
      context: read?.context ?? scannedPdfNote(file.name),
      untrusted: true,
      cardDataRemoved: read?.cardDataRemoved === true,
      cardReferences: read?.cardReferences ?? [],
      problems: [],
    };
  } catch (cause) {
    if (failureCode(cause) === mediaFailureCodes.encrypted) {
      // Kept for code, it opens with its password in a code job (HX45), so that is the one ask: a
      // bank's statement nearly always comes locked, and a copy without one is theirs to make (FIO3).
      const kept =
        hints.keepOriginals === true &&
        bytes.byteLength <= originalLimits.maxChatBytes;
      return noted(
        pdfNote(
          "It is protected by a password.",
          kept
            ? "ask them for its password in one line: a code job opens the copy kept here with it"
            : "ask them to send a copy that opens without one"
        ),
        "pdf_locked"
      );
    }
    return noted(
      pdfNote(
        "The file is damaged or incomplete, or could not be checked just now.",
        "ask them to send it again"
      ),
      "pdf_damaged"
    );
  }
}

/** Enough words that nobody needs the pages themselves, and few enough to carry them. */
function hasWordsToGoOn(text: string, pages: number) {
  return text.length >= pages * mediaLimits.pdf.minCharsPerPage;
}

// Voice -----------------------------------------------------------------------

function voiceNote(file: InboundFile, reason: string) {
  return undeliveredNote({
    what: "a voice note",
    name: file.name,
    reason,
    ask: "ask them to type it or send it again",
  });
}

async function transcode(
  bytes: Uint8Array,
  container: AudioContainer,
  ports: MediaPorts,
  ctl: Ctl
) {
  const { voice } = mediaLimits;
  return ports.media.transcodeAudio(
    {
      bytes,
      container,
      to: "m4a",
      profile: "speech",
      maxSeconds: voice.maxSeconds,
      maxMs: voice.transcodeMs,
    },
    withDeadline(ctl, voice.transcodeMs)
  );
}

async function hear(
  bytes: Uint8Array,
  container: AudioContainer,
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints
) {
  const { voice } = mediaLimits;
  // Through the transcoder every time, even in a container the transcriber would take as
  // it is, because that is what cuts it and says it was cut. A file's size says nothing
  // about its length: 25 MB of low-bitrate MP3 is hours.
  const converted = await transcode(bytes, container, ports, ctl);
  const transcript = await ports.voice.transcribe(
    { audio: converted, languageHints: hints.languages },
    withDeadline(ctl, voice.transcribeMs)
  );
  return {
    text: transcript.text,
    truncated: converted.truncated,
    unsure: transcript.unsure === true,
  };
}

async function prepareVoice(
  file: InboundFile,
  bytes: Uint8Array,
  container: AudioContainer,
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints
): Promise<FileOutcome> {
  if (bytes.length > mediaLimits.voice.maxInputBytes) {
    return noted(
      voiceNote(file, "It is too large to process here."),
      "voice_too_large"
    );
  }
  try {
    const heard = await hear(bytes, container, ports, ctl, hints);
    // Whatever comes back is someone's voice and a transcriber's guess, so it goes through
    // the one way in here, before it can be the message, the transcript or a stored line.
    const said = asSpokenWords(heard.text);
    if (said === "") {
      return noted(
        "They sent a voice note, and the transcriber heard no words in it. You have not heard the audio. Tell them you couldn't make out anything in it.",
        "nothing_said"
      );
    }
    const scan = scanForCards(said);
    return {
      context: transcriptContext(scan.scrubbed, heard.truncated, heard.unsure),
      spoken: scan.scrubbed,
      untrusted: true,
      cardDataRemoved: scan.verdict === "card",
      cardSpoken: scan.verdict === "card",
      problems: heard.unsure ? ["transcript_unsure"] : [],
    };
  } catch (cause) {
    const code = failureCode(cause);
    if (code === mediaFailureCodes.transcoderMissing) {
      return noted(
        voiceNote(file, "This server cannot convert that audio format."),
        "transcoder_missing"
      );
    }
    if (
      code === mediaFailureCodes.unreadable ||
      code === mediaFailureCodes.timedOut
    ) {
      return noted(
        voiceNote(file, "The audio is damaged or could not be converted."),
        "transcode_failed"
      );
    }
    return noted(
      voiceNote(file, "It could not be transcribed just now."),
      "transcribe_failed"
    );
  }
}

// Documents -------------------------------------------------------------------

function documentNote(file: InboundFile, reason: string, ask: string) {
  return undeliveredNote({ what: "a file", name: file.name, reason, ask });
}

/** The Office files a turn may change and send back as a copy (`edit_document`, 8G; decks, MOF3). */
const editableMediaTypes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

async function prepareDocument(
  file: InboundFile,
  bytes: Uint8Array,
  format: "zip" | "text" | "html",
  budget: { remaining: number },
  ports: MediaPorts,
  ctl: Ctl,
  index = 0,
  hints: MediaHints = {},
  order?: FileOrder
): Promise<FileOutcome> {
  const { document: limits } = mediaLimits;
  const pasteIt =
    "ask them to send a smaller one, or paste the part that matters";
  if (bytes.length > limits.maxInputBytes) {
    return noted(
      documentNote(
        file,
        "It is over the 20 MB that can be read here.",
        pasteIt
      ),
      "document_too_large"
    );
  }
  try {
    const extracted = await ports.media.extractText(
      {
        bytes,
        format,
        maxChars: limits.maxExtractedChars,
        maxInflatedBytes: limits.maxInflatedBytes,
        iwork: hints.office === true,
        maxMs: limits.maxMs,
      },
      ctl
    );
    const scan = scanForCards(extracted.text);
    const text = scan.scrubbed.trim();
    if (text === "") {
      return noted(
        documentNote(
          file,
          "It holds no text that could be read, and pictures in it cannot be read here.",
          "ask them what it says, or for a PDF or a photo of it"
        ),
        "document_empty"
      );
    }
    // The message's room is spent in the files' order, so the same file is cut every time.
    await order?.turn(index);
    const room = Math.min(limits.maxDeliveredChars, budget.remaining);
    if (room <= 0) {
      return noted(
        documentNote(
          file,
          "This message already has as much document text as can be read at once.",
          "ask them to send it on its own"
        ),
        "document_too_large"
      );
    }
    const delivered = text.slice(0, room);
    budget.remaining -= delivered.length;
    // A Word or Excel file goes on itself too, under a plain name of ours, so a change they ask
    // for can be made to the file and sent back as a copy. Its words are still read only as
    // data, and one that held a card number, or whose words were read only in part, goes no
    // further than its scrubbed words (F3Y4).
    const editable =
      format === "zip" &&
      scan.verdict !== "card" &&
      !extracted.truncated &&
      (extracted.kind === "docx" ||
        extracted.kind === "xlsx" ||
        (extracted.kind === "pptx" && hints.office === true))
        ? extracted.kind
        : undefined;
    const read: FileOutcome = {
      context: documentContext({
        kind: extracted.kind,
        name: file.name,
        text: delivered,
        truncated: extracted.truncated || delivered.length < text.length,
        // Code reads every row it holds, past what the model is given (MM-STATEMENT-READER).
        whole: text,
        wholeCut: extracted.truncated,
        dayFirst: hints.dayFirst,
        gstSlabsBp: hints.gstSlabsBp,
      }),
      untrusted: true,
      cardDataRemoved: scan.verdict === "card",
      cardReferences:
        scan.verdict === "card" ? referencesIn(extracted.text) : [],
      // Past what was extracted, nothing was read for a card (F3Y4).
      partlyChecked: extracted.truncated,
      problems: [],
    };
    if (editable === undefined) return read;
    return Object.assign({}, read, {
      file: {
        bytes,
        mediaType: editableMediaTypes[editable],
        filename: `document-${String(index + 1)}.${editable}`,
      },
    });
  } catch (cause) {
    const code = failureCode(cause);
    if (code === mediaFailureCodes.tooLarge) {
      return noted(
        documentNote(
          file,
          "It expands to far more than can be read here.",
          pasteIt
        ),
        "document_too_large"
      );
    }
    if (code === mediaFailureCodes.unsupported) {
      return noted(
        documentNote(
          file,
          "It is a kind of file that cannot be read here.",
          "ask them for a PDF, a Word file, a spreadsheet, a PowerPoint deck or a photo of it"
        ),
        "unsupported"
      );
    }
    if (code === mediaFailureCodes.encrypted) {
      return noted(
        documentNote(
          file,
          "It is protected by a password.",
          "ask them to send a copy that opens without one"
        ),
        "document_failed"
      );
    }
    return noted(
      documentNote(
        file,
        "It is damaged, or it took too long to read.",
        "ask them to send it again or paste the part that matters"
      ),
      "document_failed"
    );
  }
}

// One file --------------------------------------------------------------------

function videoNote(
  file: InboundFile,
  reason = "Videos cannot be watched here.",
  problem: MediaProblem = "video"
) {
  return noted(
    undeliveredNote({
      what: "a video",
      name: file.name,
      reason,
      ask: "ask them to say what is in it, or to send a photo",
    }),
    problem
  );
}

/**
 * A video as stills and its sound (decision AC3, VO-08). The stills go on as pictures, and what was
 * said in it as a transcript in the note, framed as a recording's words: it can be anyone's.
 */
async function prepareVideo(
  file: InboundFile,
  bytes: Uint8Array,
  container: VideoContainer,
  index: number,
  /** How many more stills this message can carry, across its videos. */
  frameRoom: { remaining: number },
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints
): Promise<FileOutcome> {
  const { video: limits } = mediaLimits;
  if (hints.video !== true || !ports.media.readVideo) return videoNote(file);
  if (bytes.length > limits.maxInputBytes) {
    return videoNote(file, "It is too large to open here.", "video_too_large");
  }
  // Reserved before the read, because a message's videos are read at once. An index's stills
  // go as one picture, so they take none of the message's room (MVQ1).
  const indexRules = hints.videoIndex;
  const maxFrames =
    indexRules !== undefined
      ? indexRules.mostStills
      : Math.max(0, Math.min(limits.maxFrames, frameRoom.remaining));
  if (indexRules === undefined) frameRoom.remaining -= maxFrames;
  let read: Awaited<ReturnType<NonNullable<MediaPort["readVideo"]>>>;
  try {
    read = await ports.media.readVideo(
      {
        bytes,
        container,
        maxFrames,
        maxSidePx: indexRules?.sidePx ?? limits.frameSidePx,
        maxSeconds: limits.maxSeconds,
        maxMs: limits.readMs,
        spread: indexRules?.spread,
        sound: indexRules === undefined ? undefined : "timed",
      },
      withDeadline(ctl, limits.readMs + 5000)
    );
  } catch (cause) {
    if (indexRules === undefined) frameRoom.remaining += maxFrames;
    const code = failureCode(cause);
    if (code === mediaFailureCodes.transcoderMissing) {
      return videoNote(file, "This server cannot open videos.", "video_failed");
    }
    if (code === mediaFailureCodes.timedOut) {
      return videoNote(file, "It took too long to open.", "video_failed");
    }
    return videoNote(
      file,
      "The video is damaged, or it could not be opened.",
      "video_failed"
    );
  }
  const frames = read.frames.slice(0, maxFrames);
  if (indexRules === undefined) {
    frameRoom.remaining += maxFrames - frames.length;
  }
  // One picture of every still where the adapter drew one: a call carries a few files only (S4).
  const sheet =
    read.sheet !== undefined &&
    frames.length === read.frames.length &&
    read.sheet.bytes.byteLength <= mediaLimits.image.maxBytes
      ? read.sheet
      : undefined;
  // Without its one picture, an index's stills are held to what the message has room for.
  const shownFrames =
    sheet !== undefined || indexRules === undefined
      ? frames
      : thinnedFrames(frames, Math.min(limits.maxFrames, frameRoom.remaining));
  if (sheet === undefined && indexRules !== undefined) {
    frameRoom.remaining -= shownFrames.length;
  }
  const pictures =
    sheet !== undefined
      ? [
          {
            bytes: sheet.bytes,
            mediaType: sheet.mediaType,
            filename: `video-${String(index + 1)}.jpg`,
          },
        ]
      : shownFrames.map((frame, at) => ({
          bytes: frame.bytes,
          mediaType: frame.mediaType,
          filename: `video-${String(index + 1)}-${String(at + 1)}.jpg`,
        }));
  // Every picture that would go is read here first, as a photo is: a card seen in one keeps them
  // all back, and the film from the originals (FCG3, decision MY1).
  const stillsCheck =
    ports.pageReader !== undefined && hints.pictureReading !== undefined
      ? await cardSeenInStills(ports.pageReader, pictures, ctl.signal)
      : "clean";
  // A still the guard could not read is held back as one with a card in it (KG1).
  const cardSeen = stillsCheck !== "clean";
  const delivered = cardSeen ? [] : pictures;
  let sound: "heard" | "silent" | "none" | "not_heard" =
    read.audio === undefined ? "none" : "not_heard";
  let transcript: string | undefined;
  let unsure = false;
  const cardDataRemoved = stillsCheck === "card";
  let cardSpoken = false;
  // Heard with its times first, on the sound with nothing taken out (MVQ3). A card number read
  // out sends it the untimed way below, whose words are scrubbed whole.
  let timed = false;
  /** With times, what was said without them, for the danger read and the voice choice. */
  let timedWords: string | undefined;
  const withTimes =
    indexRules !== undefined && read.timedAudio !== undefined
      ? await hearFilmTimed(
          read.timedAudio,
          ports.voice,
          hints.languages,
          indexRules.segments,
          withDeadline(ctl, mediaLimits.voice.transcribeMs)
        )
      : undefined;
  if (withTimes !== undefined) {
    const said = asSpokenWords(withTimes.plain);
    if (said === "") {
      sound = "silent";
    } else if (scanForCards(said).verdict !== "card") {
      transcript = withTimes.lines;
      timedWords = said;
      unsure = withTimes.unsure;
      sound = "heard";
      timed = true;
    }
  }
  if (read.audio !== undefined && !timed && sound !== "silent") {
    try {
      const heard = await ports.voice.transcribe(
        { audio: read.audio, languageHints: hints.languages },
        withDeadline(ctl, mediaLimits.voice.transcribeMs)
      );
      const said = asSpokenWords(heard.text);
      if (said === "") {
        sound = "silent";
      } else {
        const scan = scanForCards(said);
        transcript = scan.scrubbed;
        cardSpoken = scan.verdict === "card";
        unsure = heard.unsure === true;
        sound = "heard";
      }
    } catch {
      sound = "not_heard";
    }
  }
  const first = delivered[0]?.filename;
  const last = delivered.at(-1)?.filename;
  const outcome: FileOutcome = {
    files: delivered,
    context: videoContext({
      name: file.name,
      durationSeconds: read.durationSeconds,
      stillsAt: cardSeen ? [] : shownFrames.map(({ atSeconds }) => atSeconds),
      cardSeen: stillsCheck === "card",
      stillsUnchecked: stillsCheck === "unchecked",
      stillNames:
        first !== undefined && last !== undefined ? [first, last] : undefined,
      sheetColumns: sheet?.columns,
      transcript,
      sound,
      unsure,
      truncated: read.truncated,
      lookedAtSeconds: Math.min(read.durationSeconds, limits.maxSeconds),
      timed,
      scenesAt:
        indexRules === undefined || cardSeen
          ? undefined
          : shownFrames.flatMap((frame) =>
              frame.scene === true ? [frame.atSeconds] : []
            ),
    }),
    untrusted: true,
    cardDataRemoved: cardDataRemoved || cardSpoken,
    cardSpoken,
    // Not kept as an original either: a card in it could not be ruled out (KG1).
    partlyChecked: stillsCheck === "unchecked" ? true : undefined,
    problems: [
      ...(unsure ? (["transcript_unsure"] as const) : []),
      ...(stillsCheck === "unchecked" ? (["video_unchecked"] as const) : []),
    ],
  };
  // What was said in it is read for danger and kept on its row, as a voice note's is (F33, SFC1).
  return transcript === undefined
    ? outcome
    : { ...outcome, spoken: timedWords ?? transcript, spokenInVideo: true };
}

/** At most `most` stills, spread evenly over them, where an index's one picture could not go. */
function thinnedFrames<T>(frames: readonly T[], most: number): readonly T[] {
  if (frames.length <= most) return frames;
  if (most <= 0) return [];
  const step = frames.length / most;
  return Array.from(
    { length: most },
    (_, at) => frames[Math.floor(at * step + step / 2)] ?? frames[0]
  ).filter((frame) => frame !== undefined);
}

/** Which demuxer a film in an audio container needs. */
function videoContainerOf(container: AudioContainer): VideoContainer {
  if (container === "webm") return "matroska";
  if (container === "ogg") return "ogg";
  return "mp4";
}

function unknownNote(file: InboundFile) {
  return noted(
    documentNote(
      file,
      "It is a kind of file that cannot be read here.",
      "ask them for a PDF, a Word file, a spreadsheet, a PowerPoint deck or a photo of it"
    ),
    "unsupported"
  );
}

async function prepareOne(
  file: InboundFile,
  index: number,
  documentBudget: { remaining: number },
  pdfRoom: { remaining: number },
  frameRoom: { remaining: number },
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints,
  order?: FileOrder
): Promise<FileOutcome> {
  const { bytes } = file;
  if (bytes === undefined) {
    return noted(
      documentNote(
        file,
        "It could not be fetched from the messaging app.",
        "ask them to send it again"
      ),
      "not_fetched"
    );
  }
  const sniffed = sniffMedia(bytes);
  const video = (container: VideoContainer) =>
    prepareVideo(file, bytes, container, index, frameRoom, ports, ctl, hints);
  // What the bytes are decides, wherever the sender's app filed it.
  switch (sniffed.family) {
    case "image":
      return prepareImage(
        file,
        bytes,
        sniffed.format,
        index,
        ports,
        ctl,
        hints
      );
    case "svg":
      return noted(
        imageNote(
          file,
          "It is an SVG, which is a program as much as a picture, so it is not opened here."
        ),
        "svg"
      );
    case "pdf":
      return preparePdf(file, bytes, index, pdfRoom, ports, ctl, hints, order);
    case "audio":
      // A film in a container voice notes come in too: WebM, an Ogg or a phone's 3GP.
      return file.kind === "video"
        ? video(videoContainerOf(sniffed.container))
        : prepareVoice(file, bytes, sniffed.container, ports, ctl, hints);
    case "mp4":
      return file.kind === "voice" || file.kind === "audio"
        ? prepareVoice(file, bytes, "m4a", ports, ctl, hints)
        : video("mp4");
    case "video":
      return video(sniffed.container);
    case "zip":
      return prepareDocument(
        file,
        bytes,
        "zip",
        documentBudget,
        ports,
        ctl,
        index,
        hints,
        order
      );
    case "html":
      return prepareDocument(
        file,
        bytes,
        "html",
        documentBudget,
        ports,
        ctl,
        index,
        hints,
        order
      );
    case "text":
      return file.kind === "image"
        ? noted(
            imageNote(file, "It claims to be an image, and it is not one."),
            "not_an_image"
          )
        : file.kind === "voice" || file.kind === "audio"
          ? noted(
              voiceNote(file, "It claims to be audio, and it is not."),
              "not_audio"
            )
          : prepareDocument(
              file,
              bytes,
              "text",
              documentBudget,
              ports,
              ctl,
              index,
              hints,
              order
            );
    case "ole":
      return noted(
        documentNote(
          file,
          "It is an old Office file or a password-protected one, and neither can be read here.",
          "ask them for a PDF, or a newer Word or Excel file with no password"
        ),
        "unsupported"
      );
    default:
      if (file.kind === "image") {
        return noted(
          imageNote(
            file,
            "Its bytes are not an image in any format that can be read here."
          ),
          "not_an_image"
        );
      }
      if (file.kind === "voice" || file.kind === "audio") {
        return noted(
          voiceNote(
            file,
            "Its bytes are not audio in any format that can be read here."
          ),
          "not_audio"
        );
      }
      // A bank's or an old system's export in an 8-bit encoding is text all the same: read as
      // text, it decodes as it was written, where it was turned away as unknown (decision FIO2).
      if (looksLikeEightBitText(bytes)) {
        return prepareDocument(
          file,
          bytes,
          "text",
          documentBudget,
          ports,
          ctl,
          index,
          hints,
          order
        );
      }
      return unknownNote(file);
  }
}

// Everything in a message -----------------------------------------------------

/** A file that cannot be reached past this point gets a note, and nothing looks at it. */
function overflowNote(count: number) {
  return `They sent ${String(count)} more ${count === 1 ? "file" : "files"} in this message than can be opened at once. Their bytes were not delivered to you, so you know nothing about what is in them. Tell them, and ask them to send those again.`;
}

/**
 * Whether a file is kept as it came. Never one whose words held a card: the card guard decides
 * here as it does for the model, over what it read of the file, a photo's words read here
 * included (FCG3). A photo nothing read here stays inside the machine like its metadata. Nor one
 * whose words were read only in part, since a card past that point was never looked for (F3Y4).
 */
function keepsOriginal(file: InboundFile, outcome: FileOutcome) {
  return (
    file.bytes !== undefined &&
    file.bytes.byteLength > 0 &&
    file.bytes.byteLength <= originalLimits.maxChatBytes &&
    outcome.cardDataRemoved !== true &&
    outcome.cardFileRefused !== true &&
    outcome.partlyChecked !== true
  );
}

/** Kept files, and the notes of the ones the model could not read saying so. */
function withOriginals(
  accepted: readonly InboundFile[],
  outcomes: readonly FileOutcome[],
  keep: boolean
) {
  if (!keep) return { outcomes, originals: [] };
  const originals: HeldOriginal[] = [];
  const told = outcomes.map((outcome, index) => {
    const file = accepted[index];
    // A chat app hands a bot only so much of a file (Telegram, 20 MB), and one past it never
    // arrives: the upload link of ours takes it whole (decision HX19).
    if (file && !file.bytes && outcome.context !== undefined) {
      return {
        ...outcome,
        context: `${outcome.context} ${tooLargeForChatSentence}`,
      };
    }
    if (!file?.bytes || !keepsOriginal(file, outcome)) return outcome;
    originals.push({
      index,
      bytes: file.bytes,
      format: originalFormatOf(file.bytes, {
        name: file.name,
        kind: file.kind,
      }),
    });
    // Only a note that it was not delivered says to ask for it again. A file that reached the
    // model in any form says nothing of the kind.
    return outcome.untrusted !== true && outcome.context !== undefined
      ? { ...outcome, context: `${outcome.context} ${keptAnywaySentence}` }
      : outcome;
  });
  return { outcomes: told, originals };
}

/**
 * A message carrying more files than a call keeps (decision S4) lost its oldest photos, so six
 * sent at once reached a model as three (F91). Its photos go as one picture instead, each marked
 * with its number in the order they came, as a film's stills do (decision SFC5). An adapter that
 * cannot draw one, or a drawing that fails, leaves each photo to go on its own, as before.
 */
async function asAlbum(
  outcomes: readonly FileOutcome[],
  ports: MediaPorts,
  ctl: Ctl
): Promise<readonly FileOutcome[]> {
  const delivered = outcomes.reduce(
    (sum, outcome) =>
      sum + (outcome.file ? 1 : 0) + (outcome.files?.length ?? 0),
    0
  );
  const pictures = outcomes.flatMap((outcome, index) =>
    outcome.picture === true && outcome.file
      ? [{ index, file: outcome.file }]
      : []
  );
  const { media } = ports;
  if (
    delivered <= mediaLimits.filesKeptOnACall ||
    pictures.length < 2 ||
    !media.drawSheet
  ) {
    return outcomes;
  }
  const { album: limits } = mediaLimits;
  const sheet = await media
    .drawSheet(
      {
        pictures: pictures.map(({ file }) => ({ bytes: file.bytes })),
        labels: pictures.map((_, at) => String(at + 1)),
        maxSidePx: limits.maxSidePx,
        maxBytes: limits.maxBytes,
        maxMs: limits.maxMs,
      },
      withDeadline(ctl, limits.maxMs + 5000)
    )
    .catch(() => undefined);
  if (!sheet) return outcomes;
  const filename = "album-1.jpg";
  const first = pictures[0]?.index;
  const inAlbum = new Set(pictures.map(({ index }) => index));
  return outcomes.map((outcome, index) => {
    if (!inAlbum.has(index)) return outcome;
    const { file: _drawn, ...rest } = outcome;
    if (index !== first) return rest;
    const note = albumContext({
      count: pictures.length,
      columns: sheet.columns,
      filename,
    });
    return {
      ...rest,
      file: { bytes: sheet.bytes, mediaType: sheet.mediaType, filename },
      context: rest.context === undefined ? note : `${note}\n${rest.context}`,
    };
  });
}

export async function prepareInboundMedia(
  files: readonly InboundFile[],
  ports: MediaPorts,
  ctl: Ctl,
  hints: MediaHints = {}
): Promise<PreparedMedia> {
  const accepted = files.slice(0, mediaLimits.maxFilesPerMessage);
  const overflow = files.length - accepted.length;
  const documentBudget = {
    remaining: mediaLimits.document.maxDeliveredCharsPerMessage,
  };
  const pdfRoom = { remaining: mediaLimits.pdf.maxInlineChars };
  const frameRoom = hints.frameRoom ?? {
    remaining: mediaLimits.video.maxFramesPerMessage,
  };
  const order = inFileOrder(accepted.length);
  const prepared = await Promise.all(
    accepted.map((file, index) =>
      prepareOne(
        file,
        index,
        documentBudget,
        pdfRoom,
        frameRoom,
        ports,
        ctl,
        hints,
        order
      ).finally(() => {
        order.finished(index);
      })
    )
  );
  const { outcomes, originals } = withOriginals(
    accepted,
    await asAlbum(prepared, ports, ctl),
    hints.keepOriginals === true
  );
  // A video's words are its own, framed in its note: only a voice note's can be the message.
  const spoken = outcomes.flatMap((outcome) =>
    outcome.spoken === undefined || outcome.spokenInVideo === true
      ? []
      : [outcome.spoken]
  );
  const context = [
    ...outcomes.flatMap((outcome) =>
      outcome.context === undefined ? [] : [outcome.context]
    ),
    ...(overflow > 0 ? [overflowNote(overflow)] : []),
  ];
  return {
    files: outcomes.flatMap((outcome) => [
      ...(outcome.file ? [outcome.file] : []),
      ...(outcome.files ?? []),
    ]),
    context,
    notes: context.map((words) => pendingFromMedia(words)),
    spoken: spoken.length > 0 ? spoken.join("\n") : undefined,
    spokenByFile: new Map(
      outcomes.flatMap((outcome, index) =>
        outcome.spoken === undefined ? [] : [[index, outcome.spoken]]
      )
    ),
    heardInVideo: new Set(
      outcomes.flatMap((outcome, index) =>
        outcome.spokenInVideo === true ? [index] : []
      )
    ),
    untrusted: outcomes.some((outcome) => outcome.untrusted === true),
    cardDataRemoved: outcomes.some(
      (outcome) => outcome.cardDataRemoved === true
    ),
    cardFileRefused: outcomes.some(
      (outcome) => outcome.cardFileRefused === true
    ),
    cardSpoken: outcomes.some((outcome) => outcome.cardSpoken === true),
    cardReferences: outcomes.flatMap((outcome) => outcome.cardReferences ?? []),
    billChecked: outcomes.some((outcome) => outcome.billChecked === true),
    problems: [
      ...outcomes.flatMap((outcome) => outcome.problems),
      ...(overflow > 0 ? (["too_many_files"] as const) : []),
    ],
    originals,
  };
}

/**
 * What goes in the message itself. With no words of its own, a voice note's transcript
 * is what they said, and anything else still needs saying that something arrived.
 */
export function messageTextFor(
  text: string,
  prepared: Pick<PreparedMedia, "spoken" | "files" | "context">
) {
  if (text.trim() !== "") return text;
  if (prepared.spoken !== undefined) return prepared.spoken;
  return prepared.files.length > 0 || prepared.context.length > 0
    ? "(no message, only the attachment)"
    : "";
}
