/**
 * Proof of where the browser got to (the cards round, CD3): a cart, a checkout or a product's
 * page as the browser captured it, masked as every capture is (VS1), cropped to the part that
 * matters where the page's own reading found it, framed on a neutral ground under a line naming
 * the site and the step, and kept for the job's result. When a job ends with two or more, they go
 * as one album under one caption: a Telegram album of up to ten, or one iMessage holding them all,
 * which iMessage shows as a stack. A channel with no albums gets them one at a time.
 */
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import { visualMark } from "@core/brand/mark";
import { cardLimits } from "@core/cards/limits";
import { toneOfName, toneOfPhoto } from "@core/cards/palette";
import {
  albumCaption,
  proofFrameHtml,
  proofName,
  proofWidthPx,
  stageOfName,
} from "@core/cards/proof";
import type { ProofStage } from "@core/cards/proof";
import { sniffMedia } from "@core/media/sniff";
import type { ConversationRef, OutFile, Outcome } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { PageFocus } from "@core/ports/page-media";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { keepMadeFile, sendMadeAlbum } from "@agent/lib/documents/files";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { turnStack } from "@agent/lib/turn-stack";
import { asDataUri, fetchPicture } from "./pictures";
import type { PictureStack } from "./pictures";

/** What framing a proof needs of the stack: a picture's fetch, and our own renderer. */
type FrameStack = PictureStack & {
  readonly browser: Pick<
    Awaited<ReturnType<typeof turnStack>>["stack"]["browser"],
    "renderCard"
  >;
};

/** A capture to keep as proof, with what code read about the page when it was taken. */
export interface ProofCapture {
  /** The browser's own capture, masked as every capture is. */
  readonly bytes: Uint8Array;
  /** The site, as one registrant: `decathlon.in`. */
  readonly site: string;
  readonly stage: ProofStage;
  /** Our line for it, kept as its title: "On decathlon.in, the cart. Nothing is confirmed yet." */
  readonly line: string;
  /** The part that matters, from the page's own reading, where it found one. */
  readonly focus?: PageFocus | undefined;
  /** The site's own icon, as the page links it, fetched on our server for the frame. */
  readonly icon?: string | undefined;
}

const frameRenderMs = 6000;

/** The capture as a JPEG or PNG of ours, small enough to go into a frame's page. */
async function shotOf(stack: FrameStack, ctl: Ctl, bytes: Uint8Array) {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family !== "image") return undefined;
  return stack.media
    .normalizeImage(
      {
        bytes,
        format: sniffed.format,
        limits: {
          maxPixels: cardLimits.proofShot.maxPixels,
          maxBytes: cardLimits.proofShot.maxBytes,
          maxSidePx: cardLimits.proofShot.maxSidePx,
          maxMs: cardLimits.proofShot.normalizeMs,
        },
      },
      ctl
    )
    .catch(() => undefined);
}

/**
 * The capture framed (CD3): cropped to its focus, under the site and the step, with our mark. Where
 * no frame can be drawn here, the capture as it came, drawn again as a phone-sized picture.
 */
export async function framedProof(
  stack: FrameStack,
  ctl: Ctl,
  capture: ProofCapture
): Promise<
  | {
      readonly bytes: Uint8Array;
      readonly mediaType: "image/png" | "image/jpeg";
    }
  | undefined
> {
  const shot = await shotOf(stack, ctl, capture.bytes);
  if (shot === undefined) return undefined;
  try {
    const icon =
      capture.icon === undefined
        ? undefined
        : await fetchPicture(stack, ctl, capture.icon, "logo");
    const html = proofFrameHtml(
      {
        picture: asDataUri(shot),
        width: shot.width,
        height: shot.height,
        focus: capture.focus,
      },
      {
        site: capture.site,
        stage: capture.stage,
        favicon: icon === undefined ? undefined : asDataUri(icon),
      },
      icon?.sample === undefined
        ? toneOfName(capture.site)
        : toneOfPhoto(icon.sample),
      visualMark(controlPlane)
    );
    if (html === undefined) return shot;
    const drawn = await stack.browser.renderCard(
      {
        html,
        width: proofWidthPx,
        maxHeight: cardLimits.card.maxHeightPx,
        scale: cardLimits.card.scale,
        maxMs: frameRenderMs,
      },
      ctl
    );
    // Drawn again as every picture that goes out is: a phone's size, and a JPEG if it is large.
    const sized = await stack.media
      .normalizeImage(
        {
          bytes: drawn.bytes,
          format: "png",
          limits: {
            maxPixels: cardLimits.photo.maxPixels,
            maxBytes: cardLimits.photo.maxBytes,
            maxSidePx: cardLimits.photo.maxSidePx,
            maxMs: cardLimits.photo.normalizeMs,
          },
        },
        ctl
      )
      .catch(() => undefined);
    return sized ?? { bytes: drawn.bytes, mediaType: drawn.mediaType };
  } catch (cause) {
    logFailure("proof frame", cause);
    return shot;
  }
}

/** `cards.sent` for a proof (CT8): kept for the result, or not. */
function counted(kept: boolean) {
  traceMetric("cards.sent", 1, {
    kind: "proof",
    outcome: kept ? "kept" : "not_sent",
  });
  return kept;
}

/**
 * Keep a capture as proof with the job's result, framed. Only a job keeps one; nothing goes to
 * anyone from here. False when nothing was kept, and the caller is no worse off than before.
 */
export async function keepProof(
  context: Pick<SessionContext, "session"> & {
    readonly abortSignal?: AbortSignal | undefined;
  },
  capture: ProofCapture
): Promise<boolean> {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return false;
  try {
    const task = await readTask(db, worker.taskId);
    if (!task) return counted(false);
    const { stack, ctl } = await turnStack(context);
    const picture = await framedProof(stack, ctl(context.abortSignal), capture);
    if (picture === undefined) return counted(false);
    const kept = await keepMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversationId: task.conversationId,
      userId: task.userId,
      market: task.market,
      taskId: worker.rootId,
      kind: "image",
      file: {
        name: proofName(capture.stage, picture.mediaType),
        mediaType: picture.mediaType,
        bytes: picture.bytes,
        format: picture.mediaType === "image/png" ? "png" : "jpeg",
      },
      title: capture.line,
    });
    return counted(kept !== undefined);
  } catch (cause) {
    logFailure("proof", cause);
    return counted(false);
  }
}

/** A kept picture that is proof of a step: ours (`proof-cart.jpg`), or a product page's (SC8). */
export function isProof(name: string) {
  return stageOfName(name) !== undefined;
}

/**
 * A job's proof as one album under one caption (CD3), through the one path for files made for
 * them. `unsupported` where the channel has no albums, so the caller sends them one at a time as
 * before.
 */
export async function sendProofAlbum(input: {
  readonly stack: Parameters<typeof sendMadeAlbum>[0]["stack"];
  readonly ctl: Ctl;
  readonly conversation: ConversationRef;
  readonly proofs: readonly (OutFile & { readonly title: string })[];
  readonly idempotencyKey: string;
  /** The made files the proofs are, each noted with every message the album went as (FGT14). */
  readonly of?: Parameters<typeof sendMadeAlbum>[0]["of"];
}): Promise<Outcome | "unsupported"> {
  const caption = albumCaption(
    input.proofs.map((proof) => ({
      stage: stageOfName(proof.name) ?? "page",
      line: proof.title,
    }))
  );
  const outcome = await sendMadeAlbum({
    stack: input.stack,
    ctl: input.ctl,
    conversation: input.conversation,
    files: input.proofs.map(({ name, mediaType, bytes }) => ({
      name,
      mediaType,
      bytes,
    })),
    caption,
    idempotencyKey: input.idempotencyKey,
    of: input.of,
  });
  if (outcome !== "unsupported") {
    traceMetric("cards.sent", 1, {
      kind: "album",
      outcome:
        outcome.mode === "native" || outcome.mode === "degraded"
          ? "sent"
          : "not_sent",
    });
  }
  return outcome;
}
