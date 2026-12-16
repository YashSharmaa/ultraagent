/**
 * Every image is decoded and encoded again, however good it looks. What comes out holds
 * pixels and nothing else: no location, no camera details, no text chunks, nothing
 * appended after the end of the file. A real decoder reading it is also what proves it
 * was an image at all.
 */
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  NormalizedImage,
  NormalizeImageRequest,
  RasterizeRequest,
} from "@core/ports/media";
import type { HeicDecoder } from "./heic";

/** Tried in order until the file fits. Most photos fit the first time. */
const qualityLadder = [
  { scale: 1, quality: 85 },
  { scale: 1, quality: 72 },
  { scale: 0.7, quality: 72 },
  { scale: 0.5, quality: 65 },
  { scale: 0.35, quality: 60 },
  { scale: 0.2, quality: 55 },
] as const;

async function loadSharp() {
  try {
    const loaded = await import("sharp");
    return loaded.default;
  } catch (cause) {
    throw new PortError(
      mediaFailureCodes.decoderMissing,
      "The image library would not load on this host.",
      { retryable: true, cause }
    );
  }
}

function decodeFailure(cause: unknown) {
  if (cause instanceof PortError) return cause;
  const message = cause instanceof Error ? cause.message : "";
  if (/pixel limit/iu.test(message)) {
    return new PortError(
      mediaFailureCodes.tooLarge,
      "This image has more pixels than can be decoded here.",
      { cause }
    );
  }
  if (/timeout/iu.test(message)) {
    return new PortError(
      mediaFailureCodes.timedOut,
      "Decoding this image took too long.",
      { cause }
    );
  }
  return new PortError(
    mediaFailureCodes.unreadable,
    "This image could not be decoded.",
    { cause }
  );
}

function remainingSeconds(deadline: number, now: () => number) {
  const left = Math.ceil((deadline - now()) / 1000);
  if (left <= 0) {
    throw new PortError(
      mediaFailureCodes.timedOut,
      "Decoding this image took too long."
    );
  }
  return left;
}

export async function normalizeImageBytes(
  request: NormalizeImageRequest,
  decodeHeic: HeicDecoder,
  now: () => number,
  ctl: Ctl
): Promise<NormalizedImage> {
  const { limits, format } = request;
  const deadline = now() + limits.maxMs;
  const source =
    format === "heic"
      ? await decodeHeic(request.bytes, limits.maxMs, ctl)
      : request.bytes;
  const sharp = await loadSharp();
  const open = () =>
    sharp(source, {
      failOn: "error",
      limitInputPixels: limits.maxPixels,
      // An animation is a stack of images. Only the first is opened.
      animated: false,
    }).timeout({ seconds: remainingSeconds(deadline, now) });

  const metadata = await Promise.resolve()
    .then(() => open().metadata())
    .catch((cause: unknown) => {
      throw decodeFailure(cause);
    });
  const droppedFrames = Math.max(0, (metadata.pages ?? 1) - 1);
  // A screenshot stays sharp as a PNG, and only shrinks to a JPEG if it has to.
  const keepsLossless = format === "png" || format === "gif";

  const fitted = (scale: number) =>
    open()
      // Upright first, because that fact is about to go with the rest of the metadata.
      .rotate()
      .resize({
        width: Math.round(limits.maxSidePx * scale),
        height: Math.round(limits.maxSidePx * scale),
        fit: "inside",
        withoutEnlargement: true,
      });

  // A few pixels a side of the picture as drawn, for a card's colours (CD2). Never a failure.
  const sample =
    request.sample === undefined
      ? undefined
      : await Promise.resolve(
          Math.min(64, Math.max(2, Math.round(request.sample)))
        )
          .then((side) =>
            open()
              .rotate()
              .resize({ width: side, height: side, fit: "fill" })
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true })
          )
          .then(({ data, info }) => ({
            width: info.width,
            height: info.height,
            rgba: new Uint8Array(data),
          }))
          .catch(() => undefined);

  /* oxlint-disable eslint/no-await-in-loop -- Each try only runs if the one before came out too big. */
  try {
    if (keepsLossless) {
      const { data, info } = await fitted(1)
        .png({ compressionLevel: 6 })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= limits.maxBytes) {
        return {
          bytes: new Uint8Array(data),
          mediaType: "image/png",
          width: info.width,
          height: info.height,
          droppedFrames,
          sample,
        };
      }
    }
    for (const { scale, quality } of qualityLadder) {
      ctl.signal.throwIfAborted();
      const { data, info } = await fitted(scale)
        // A JPEG has no transparency. White is what a page behind it would be.
        .flatten({ background: "#ffffff" })
        .jpeg({ quality })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= limits.maxBytes) {
        return {
          bytes: new Uint8Array(data),
          mediaType: "image/jpeg",
          width: info.width,
          height: info.height,
          droppedFrames,
          sample,
        };
      }
    }
  } catch (cause) {
    if (cause instanceof PortError || ctl.signal.aborted) throw cause;
    throw decodeFailure(cause);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new PortError(
    mediaFailureCodes.tooLarge,
    "This image would not fit even at its smallest."
  );
}

/**
 * A picture we drew, as a PNG. It is our own markup, and anything in it that would reach outside
 * is refused before the library sees it, so a name a vendor gave can never make it fetch.
 */
export async function rasterizeOwnSvg(
  request: RasterizeRequest,
  ctl: Ctl
): Promise<NormalizedImage> {
  if (
    /<(?:image|use|script|foreignObject)\b|href\s*=|url\(/iu.test(request.svg)
  ) {
    throw new PortError(
      mediaFailureCodes.unreadable,
      "That drawing reaches outside itself."
    );
  }
  // The drawing comes from core, which names no host, so the SVG namespace is added here.
  const svg = /^<svg\b(?![^>]*\bxmlns=)/u.test(request.svg)
    ? request.svg.replace(/^<svg\b/u, '<svg xmlns="http://www.w3.org/2000/svg"')
    : request.svg;
  const sharp = await loadSharp();
  try {
    const drawn = sharp(Buffer.from(svg, "utf8"), {
      density: 144,
      limitInputPixels: 4_000_000,
    }).timeout({ seconds: Math.max(1, Math.ceil(request.maxMs / 1000)) });
    const sized =
      request.maxSide === undefined
        ? drawn
        : drawn.resize({
            width: request.maxSide,
            height: request.maxSide,
            fit: "inside",
            withoutEnlargement: true,
          });
    const jpeg = request.format === "jpeg";
    const { data, info } = await (
      jpeg
        ? sized.flatten({ background: "#ffffff" }).jpeg({ quality: 82 })
        : sized.png({ compressionLevel: 9 })
    ).toBuffer({ resolveWithObject: true });
    if (ctl.signal.aborted)
      throw new PortError(mediaFailureCodes.timedOut, "Stopped.");
    return {
      bytes: new Uint8Array(data),
      mediaType: jpeg ? "image/jpeg" : "image/png",
      width: info.width,
      height: info.height,
      droppedFrames: 0,
    };
  } catch (cause) {
    throw decodeFailure(cause);
  }
}
