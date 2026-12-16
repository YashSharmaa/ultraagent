/**
 * Where a photo or a card goes (wave 3d, T). A coordinator's goes to them now, through the one
 * delivery path, with its caption and its links (CD5): a button each on a channel with buttons,
 * the bare address after it on one without. A worker cannot reach anyone, so its picture is kept
 * as a file made for them, its links beside it, and goes with the job's result, and only if
 * something it found stood (`agent/lib/documents/results.ts`). Either way, nothing is ever
 * hot-linked: these are bytes we fetched and drew again.
 */
import type { SessionContext } from "eve/context";
import type { FileLink } from "@core/ports/channel";
import type { FailurePlace } from "@core/telemetry/failure-places";
import { db } from "@db";
import { planKindsOfJob } from "@db/services/errands";
import { readTask } from "@db/services/tasks";
import { keepMadeFile } from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { turnStack } from "@agent/lib/turn-stack";

type Context = Pick<SessionContext, "session"> & {
  readonly callId?: string;
  readonly abortSignal?: AbortSignal;
};

export interface CardPicture {
  /**
   * `card` is our link card (CD1); `photo` is a store's photo as it is, where no card could be
   * drawn; `options` a card of options; `proof` a screenshot framed as proof (CD3).
   */
  readonly kind: "photo" | "card" | "options" | "proof";
  readonly bytes: Uint8Array;
  readonly mediaType: "image/png" | "image/jpeg";
  /** The words under it on the phone, ours, made from what was read. Empty for a link card. */
  readonly caption: string;
  /** What it shows, in words, for the record and the judge. The caption where left out. */
  readonly words?: string | undefined;
  /** Where what it shows opens: a button each, or the bare address after it (CD5). */
  readonly links?: readonly FileLink[] | undefined;
  /** A card's rows that draw their own page's photo, by link (CBK9): it shows those photos. */
  readonly shows?: readonly string[] | undefined;
  /**
   * A card of options: the id of the `options` record it was drawn from (OFC1), kept on its file so
   * the offer that goes with it numbers the same set. A card kept without one goes only where the
   * job has no set of options, or its own rows open the last set's links one for one (OFC2).
   */
  readonly drawnFrom?: string | undefined;
}

/**
 * Whether a job's worker is one part of a plan (SXS2-P3b-1): its pictures are kept for the plan's
 * one answer, never sent while the other parts still work, and its browser's card of options is
 * kept there even where no record backs it. Unknown is no.
 */
export async function inPlan(auth: Context["session"]["auth"]) {
  const worker = taskWorkerIdentity(auth);
  return worker !== undefined && (await planPartOf(worker)) !== undefined;
}

/** `sent` now, `kept` for the result, or `not_sent` when neither happened. */
export type Delivered = "sent" | "kept" | "not_sent";

/** Where a card that failed is counted, from the closed list of failure places (F9). */
const cardFailure: Readonly<Record<CardPicture["kind"], FailurePlace>> = {
  photo: "photo card",
  card: "link card",
  options: "options card",
  proof: "proof card",
};

/**
 * A kept picture's name says what it is, which sets its place among a result's (SC4, CD3). A plan's
 * part names its card for itself, `options.<part>.png`, so every part's last card goes with the
 * plan's one answer and none replaces another's (SXS2-P3b-1).
 */
function pictureName(
  picture: Pick<CardPicture, "kind" | "mediaType">,
  part?: string
) {
  const extension = picture.mediaType === "image/png" ? "png" : "jpg";
  return part === undefined || picture.kind !== "options"
    ? `${picture.kind}.${extension}`
    : `${picture.kind}.${part}.${extension}`;
}

/**
 * The part of a plan a worker is (SXS2-P3b-1), as the first eight of its own id, or undefined for a
 * worker that is no plan's part. A root that cannot be read is no plan's.
 */
async function planPartOf(worker: {
  readonly taskId: string;
  readonly rootId: string;
}) {
  if (worker.taskId === worker.rootId) return undefined;
  const kinds = await planKindsOfJob(db, worker.rootId).catch(() => undefined);
  return kinds === undefined
    ? undefined
    : worker.taskId.replaceAll("-", "").slice(0, 8);
}

/** What a picture shows, for the transcript and a kept file's title. */
export function wordsOf(picture: Pick<CardPicture, "caption" | "words">) {
  return picture.words ?? picture.caption;
}

/**
 * The links kept beside a picture, as a page's sources, for when it goes with the result, and a
 * card of options' record (OFC1), which is kept even where it has no links.
 */
function linksAsSources(
  links: readonly FileLink[] | undefined,
  shows: readonly string[] = [],
  drawnFrom?: string
) {
  if ((links === undefined || links.length === 0) && drawnFrom === undefined) {
    return undefined;
  }
  return {
    checkedAt: Date.now(),
    sources: (links ?? []).map((link) => ({
      title: link.label,
      url: link.url,
      // Its row draws this option's own photo (CBK9).
      pictured: shows.includes(link.url) || undefined,
    })),
    // Left out of the stored facts where undefined: JSON keeps no undefined key.
    drawnFrom,
  };
}

/** The `cards.sent` kind (CT8): a link card is `link`, the rest are what they are. */
function metricKind(picture: CardPicture) {
  return picture.kind === "card" ? "link" : picture.kind;
}

/**
 * A worker's picture kept as a file made for them, to go with the job's result: its row's id, or
 * undefined where it could not be kept. Throws as the store or the database does.
 */
async function keptForJob(
  context: Context,
  worker: NonNullable<ReturnType<typeof taskWorkerIdentity>>,
  picture: CardPicture,
  { stack, ctl }: Pick<Awaited<ReturnType<typeof turnStack>>, "stack" | "ctl">
) {
  const task = await readTask(db, worker.taskId);
  if (!task) return undefined;
  const part = await planPartOf(worker);
  const kept = await keepMadeFile({
    stack,
    ctl: ctl(context.abortSignal),
    conversationId: task.conversationId,
    userId: task.userId,
    market: task.market,
    taskId: worker.rootId,
    kind: "image",
    file: {
      name: pictureName(picture, part),
      mediaType: picture.mediaType,
      bytes: picture.bytes,
      format: picture.mediaType === "image/png" ? "png" : "jpeg",
    },
    title: wordsOf(picture),
    page: linksAsSources(picture.links, picture.shows, picture.drawnFrom),
  });
  return kept?.row.id;
}

/**
 * A coordinator's picture sent now; a worker's, the browser's card of options included on every
 * path (PCM25), kept for its job's result and never sent as it is drawn.
 */
export async function deliverPicture(
  context: Context,
  picture: CardPicture
): Promise<Delivered> {
  const auth = context.session.auth;
  const stacked = await turnStack(context);
  const { routing } = stacked;
  const counted = (outcome: Delivered) => {
    traceMetric("cards.sent", 1, {
      market: routing.market,
      kind: metricKind(picture),
      outcome,
    });
    return outcome;
  };
  const worker = taskWorkerIdentity(auth);
  const words = wordsOf(picture);
  try {
    if (worker) {
      const kept = await keptForJob(context, worker, picture, stacked);
      return counted(kept === undefined ? "not_sent" : "kept");
    }
    const turn = turnAttributes(auth);
    if (!turn) return counted("not_sent");
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:${picture.kind}:${context.callId ?? "card"}`,
      turnKey: turn.turnKey,
      inboundId: turn.inboundId,
      body: `[${picture.kind === "options" ? "options card" : picture.kind === "card" ? "link card" : "photo"}] ${words}`,
      bubbles: [],
      file: {
        name: pictureName(picture),
        mediaType: picture.mediaType,
        bytes: picture.bytes,
        caption: picture.caption === "" ? undefined : picture.caption,
        links: picture.links,
      },
    });
    return counted(sent === "landed" ? "sent" : "not_sent");
  } catch (cause) {
    logFailure(cardFailure[picture.kind], cause);
    return counted("not_sent");
  }
}
