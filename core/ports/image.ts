/**
 * Making a picture from words. Off unless a market turns `imageGeneration` on, because it costs
 * far more than a reply, and some regimes ask for every generated picture to be marked. What an
 * adapter hands back is marked by us before anyone sees it (`compose/gated-ports/marking.ts`, on the port itself).
 */
import type { Ctl } from "./common";

export type ImageAspect = "square" | "portrait" | "landscape";

export interface GenerateImageRequest {
  /** What to draw. Never a person's name, number or anything else that says who they are. */
  readonly prompt: string;
  readonly aspect: ImageAspect;
  /** `draft` is quicker and cheaper, for an illustration on a page. */
  readonly quality: "draft" | "standard";
}

export interface GeneratedImage {
  /** Always PNG, so the marking has one format to go in. */
  readonly bytes: Uint8Array;
  readonly mediaType: "image/png";
  readonly width: number;
  readonly height: number;
}

/**
 * A photo they sent, changed as they asked (decision FI9): "make it look like a watercolour". The
 * photo is theirs, and only it and the words go: no name, no number and nothing about who asked.
 */
export interface EditImageRequest {
  readonly image: {
    readonly bytes: Uint8Array;
    readonly mediaType: "image/png" | "image/jpeg" | "image/webp";
  };
  /** What to change. Never a person's name, number or anything else that says who they are. */
  readonly prompt: string;
  readonly quality: "draft" | "standard";
}

export interface ImagePort {
  /** Throws a `PortError` with an `image.*` code, `image.refused` for what a vendor would not draw. */
  generate(request: GenerateImageRequest, ctl: Ctl): Promise<GeneratedImage>;
  /** The same for an edit. An adapter that cannot edit has no such method. */
  edit?(request: EditImageRequest, ctl: Ctl): Promise<GeneratedImage>;
}
