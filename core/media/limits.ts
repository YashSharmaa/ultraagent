/**
 * What this deployment will touch and what the model can take. The framework passes a
 * file's bytes on only for PNG, JPEG, GIF and WebP up to 3 MiB and 8000 px a side, and
 * PDF up to 20 MiB. Everything else arrives as a label, and a label makes a model lie.
 */
const mib = 1024 * 1024;

export const mediaLimits = {
  /** Over this per message, the rest get a note and are not looked at. */
  maxFilesPerMessage: 10,
  /**
   * How many of a session's files still go with a model call (decision S4): the framework sends
   * every one every time, and each photo past the first cost about 75 ms to first text and 270 KB
   * of upload on every later message. `core/ports/llm-route/model.ts` holds a call to this.
   */
  filesKeptOnACall: 3,
  /** Read from a provider for one burst, however many files that takes. */
  maxBytesPerBurst: 64 * mib,

  image: {
    /** What a phone can produce. Past this nobody is sending a photo. */
    maxInputBytes: 64 * mib,
    /** A little under the framework's limit, which the output has to clear. */
    maxBytes: 3 * mib - 64 * 1024,
    /** Enough for a receipt or a screenshot, and far less to send on every model call. */
    maxSidePx: 2560,
    /** A 200 MP phone camera fits, and a decompression bomb does not. */
    maxPixels: 220_000_000,
    /** A HEIC decoder holds every pixel in memory. A 48 MP phone photo fits. */
    maxHeicPixels: 64_000_000,
    maxMs: 15_000,
    /** Enough to react to a picture, and quick: Decisions took 193 to 299 ms at this size. */
    glanceSidePx: 512,
    glanceBytes: 200 * 1024,
    /** A reaction that takes longer than this has missed its moment. */
    glanceMs: 3000,
  },

  pdf: {
    maxBytes: 20 * mib,
    checkMs: 10_000,
    /**
     * A scanned page's picture past this many pixels is not decoded for the page reader (F98): a
     * 600 dpi A4 scan is 35 million, and its decoded pixels have to fit a worker's 256 MB heap.
     */
    scanPagePixels: 36_000_000,
    /** Every word goes through the card guard first, so past this it cannot be vouched for. */
    maxScannedChars: 2_000_000,
    /** A page of mostly pictures reads below this, and then the pages themselves have to go. */
    minCharsPerPage: 400,
    /**
     * About 15,000 tokens, across a message's PDFs. It stays in the session, so it has to fit
     * under compaction. Past it the file itself goes, on the one call it came with.
     */
    maxInlineChars: 60_000,
    /**
     * The most pages a PDF goes to a model as the file itself. Each page is read as a picture as
     * well as words, about a thousand tokens or more, so a 2,000-page scan would cost dollars on
     * one call. Past it, the words go cut to fit, or a note asks for the pages that matter (AB6).
     */
    maxFilePages: 30,
  },

  voice: {
    /** The transcriber's own limit is 25 MB, on what comes out of a transcode. */
    maxInputBytes: 64 * mib,
    /** The transcriber's limit on what it is sent. */
    maxUploadBytes: 25 * 1000 * 1000,
    /** A voice note longer than this is cut, and the model is told. */
    maxSeconds: 20 * 60,
    transcodeMs: 30_000,
    /** Past this, a person is better off hearing that it did not work. */
    transcribeMs: 45_000,
  },

  /**
   * A video is looked at as stills and listened to as a voice note is (decision AC3). Telegram hands
   * a bot at most 20 MB of a file, and a phone's minute of video is about that.
   */
  /**
   * A message's photos, once it carries more files than a call keeps, go as one picture with each
   * marked by its number (F91, SFC5), so the oldest are not the ones a model never sees.
   */
  album: {
    /** As large as a photo is held to here, and under the framework's byte limit. */
    maxSidePx: 2560,
    maxBytes: 3 * mib - 64 * 1024,
    maxMs: 15_000,
  },

  video: {
    maxInputBytes: 64 * mib,
    /** Stills from one video: one every two and a half seconds of a short one, eight at most. */
    maxFrames: 8,
    /** Across every video in one message, so two films cost no more than one look should. */
    maxFramesPerMessage: 12,
    /** Enough to read a sign or a caption on a phone's video, and a few hundred tokens each. */
    frameSidePx: 1024,
    /** What is looked at and listened to. Past it, the model is told the end was not. */
    maxSeconds: 10 * 60,
    /** Stills and sound, before a person is better off hearing it did not work. */
    readMs: 45_000,
  },

  document: {
    maxInputBytes: 20 * mib,
    /** What a compressed office file may expand to, in total. */
    maxInflatedBytes: 64 * mib,
    /** Read this far into a document. The model gets far less. */
    maxExtractedChars: 400_000,
    /** What the model is given of one document. It stays in the transcript. */
    maxDeliveredChars: 16_000,
    /** Across every document in one message. */
    maxDeliveredCharsPerMessage: 32_000,
    maxMs: 10_000,
  },
} as const;
