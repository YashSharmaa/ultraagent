/**
 * What a card or a photo may take (wave 3d, T). A picture a page named is fetched on our server
 * under these limits, read for what it really is, and drawn again before anyone sees it, so what
 * reaches a phone is never the site's own file and the site never sees the phone.
 */
const kib = 1024;
const mib = 1024 * kib;

export const cardLimits = {
  photo: {
    /** A product photo larger than this is not one a store means anyone to download. */
    maxFetchBytes: 8 * mib,
    fetchMs: 6000,
    /** What goes out: a phone's screen, sharp, and well under every channel's photo limit. */
    maxSidePx: 1600,
    maxBytes: 1536 * kib,
    maxPixels: 60_000_000,
    normalizeMs: 6000,
    /** Pictures tried for one page, best first, before giving up on a photo. */
    tries: 3,
  },
  logo: {
    maxFetchBytes: 256 * kib,
    fetchMs: 2500,
    maxSidePx: 96,
    maxBytes: 48 * kib,
    maxPixels: 4_000_000,
    normalizeMs: 2500,
  },
  /**
   * The store's photo on a link card (CD1): sharp across the card's plate at twice its size, and
   * small enough that the card's page stays inside what the browser service takes in one call.
   */
  cardPhoto: {
    maxFetchBytes: 8 * mib,
    fetchMs: 6000,
    maxSidePx: 1200,
    maxBytes: 420 * kib,
    maxPixels: 60_000_000,
    normalizeMs: 6000,
  },
  /** A screenshot framed as proof (CD3): the page as captured, as a JPEG that fits one call. */
  proofShot: {
    maxSidePx: 1600,
    maxBytes: 600 * kib,
    maxPixels: 60_000_000,
    normalizeMs: 6000,
  },
  /** The grid of a picture's pixels a card's colours are read from (CD2). */
  sampleSidePx: 32,
  card: {
    widthPx: 720,
    maxHeightPx: 2400,
    scale: 2,
    renderMs: 6000,
    maxRows: 6,
  },
  /**
   * A plan's parts' cards drawn again as its one picture (decision SXS2-P3b-8): together no more than
   * this, read again as pictures of ours, so their page stays inside what the browser service takes
   * in one call (1,000,000 bytes, a third more as `data:` addresses).
   */
  planCard: {
    maxBytes: 700 * kib,
  },
  /** Telegram's caption limit, the tighter of the two channels. */
  maxCaptionChars: 1000,
} as const;

/** The formats a fetched picture may turn out to be, read from its bytes. SVG never is. */
export const fetchablePictureFormats = [
  "jpeg",
  "png",
  "webp",
  "gif",
  "avif",
] as const;
