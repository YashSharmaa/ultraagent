/**
 * A small copy of a picture, for the reaction step and nothing else. Only a real decoder gets
 * to say it is a picture, and whatever comes out holds pixels and nothing from the original
 * file. Nothing here throws: a picture nobody could read just gets no reaction.
 */
import type { Ctl } from "../ports/common";
import type { LlmContentPart } from "../ports/llm";
import type { MediaPort } from "../ports/media";
import { mediaLimits } from "./limits";
import { declaredImageSize, sniffMedia } from "./sniff";

export async function glanceAt(
  bytes: Uint8Array,
  media: Pick<MediaPort, "normalizeImage">,
  ctl: Ctl
): Promise<Extract<LlmContentPart, { type: "image" }> | undefined> {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family !== "image") return undefined;
  const { image: limits } = mediaLimits;
  const maxPixels =
    sniffed.format === "heic" ? limits.maxHeicPixels : limits.maxPixels;
  const declared = declaredImageSize(bytes, sniffed.format);
  if (
    bytes.length > limits.maxInputBytes ||
    (declared && declared.width * declared.height > maxPixels)
  ) {
    return undefined;
  }
  try {
    const small = await media.normalizeImage(
      {
        bytes,
        format: sniffed.format,
        limits: {
          maxPixels,
          maxBytes: limits.glanceBytes,
          maxSidePx: limits.glanceSidePx,
          maxMs: limits.glanceMs,
        },
      },
      ctl
    );
    return { type: "image", mediaType: small.mediaType, bytes: small.bytes };
  } catch {
    return undefined;
  }
}
