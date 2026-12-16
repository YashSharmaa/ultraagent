/**
 * What a person sees while a browser works for them: a short line now and then, and a picture of
 * the page at a milestone. Both are said by this code in its own words, never by the model, so a
 * page cannot put a sentence in front of them, and neither claims a step was reached: a picture
 * says where the browser is, and the picture is the proof. Nothing here is waited on by the
 * worker. Lines and pictures share the task's own allowance and a gap per channel, so a slow
 * channel or a busy worker never turns into a stream of messages, and nothing is said once the
 * task has ended.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { cadenceLimits } from "@core/errands/cadence";
import type { FileLink } from "@core/ports/channel";
import { refusalPictureName } from "@core/cards/proof";
import { sniffMedia } from "@core/media/sniff";
import { db } from "@db";
import { markMadeFileSent } from "@db/services/files";
import {
  finishOutboundMessage,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { claimStatusLine, readTask } from "@db/services/tasks";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { mostStatusLines } from "@agent/lib/orchestration/status";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { keepMadeFile } from "@agent/lib/documents/files";
import { turnStack } from "@agent/lib/turn-stack";
import { logFailure, traceMetric, withTrace } from "@agent/lib/messaging/trace";

type SessionAuth = SessionContext["session"]["auth"];

/** The least time between two things said on one channel about one task. */
const gapByChannel: Readonly<Partial<Record<ChannelId, number>>> = {
  whatsapp: 12_000,
  imessage: 8000,
  telegram: 6000,
};
const defaultGapMs = 8000;
/**
 * Pictures are few and each is proof of a step, so they keep a gap only as wide as the channel
 * needs, and a review never loses its place to the result that follows it a second later.
 */
const pictureGapByChannel: Readonly<Partial<Record<ChannelId, number>>> = {
  whatsapp: 6000,
};
const defaultPictureGapMs = 1000;
/**
 * A milestone the browser sends by itself (VS1) waits a few seconds after the last thing said, so
 * a fast job's milestones do not arrive as a burst. A picture the worker asked for keeps the
 * narrow gap above: waiting longer, the result picture of a quick booking lost its place when the
 * job ended first (`pnpm test:e2e-browser`, the five-step table booking).
 */
const milestoneGapMs = 3000;
const mostPictures = 4;

/**
 * Who to tell, while the task is open. A picture still goes while it waits on their answer,
 * because the page it is asking about is what they want to see. A line does not. While they hold
 * the browser (a `takeover` question), nothing goes at all: the page is theirs, and a picture of
 * it could show what they are typing (plan 3.5).
 */
async function addressee(auth: SessionAuth, kind: "line" | "picture") {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return undefined;
  const task = await readTask(db, identity.taskId);
  if (task?.question?.kind === "takeover") return undefined;
  const open =
    task?.status === "running" ||
    (kind === "picture" && task?.status === "waiting_approval");
  if (task?.finishedAt !== null || !open) return undefined;
  const row = await readConversationForProactive(db, task.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  return { identity, task, row, channel: channel.data };
}

type Said = "line" | "picture" | "milestone";

function gapOf(channel: ChannelId, kind: Said) {
  if (kind === "line") return gapByChannel[channel] ?? defaultGapMs;
  const picture = pictureGapByChannel[channel] ?? defaultPictureGapMs;
  return kind === "milestone" ? Math.max(picture, milestoneGapMs) : picture;
}

async function claim(auth: SessionAuth, kind: Said, takenAt?: number) {
  const found = await addressee(auth, kind === "line" ? "line" : "picture");
  if (!found || found.task.statusLines >= mostStatusLines + mostPictures) {
    return undefined;
  }
  // A milestone overtaken while it waited shows a page the browser has left, and would land
  // after the picture or line that overtook it: the live view's order comes first, so it goes.
  const last = found.task.lastStatusAt?.getTime();
  if (takenAt !== undefined && last !== undefined && last > takenAt) {
    return "overtaken" as const;
  }
  const now = Date.now();
  const claimed = await claimStatusLine(db, {
    taskId: found.task.id,
    before: new Date(now - gapOf(found.channel, kind)),
    now,
    // A line is progress, held to one a person every 2 minutes across their errands, decided
    // here under a lock so two replicas never both say one (BD2, XB1). A picture is proof.
    personBefore:
      kind === "line" ? new Date(now - cadenceLimits.perPersonMs) : undefined,
  });
  return claimed ? found : undefined;
}

/**
 * A picture is proof, so it waits out the gap rather than being dropped, twice at most. A
 * milestone is where the browser was when it was taken, so one that something newer overtook
 * while it waited is dropped instead: in the e2e table booking, a checkout milestone held back by
 * a status line went after the review picture, and the result picture behind it lost its place
 * when the job ended.
 */
async function claimPicture(auth: SessionAuth, kind: "picture" | "milestone") {
  const takenAt = kind === "milestone" ? Date.now() : undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the one before it. */
  for (const wait of [0, 1, 1]) {
    const found = await addressee(auth, "picture");
    if (!found) return undefined;
    if (wait > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, gapOf(found.channel, kind)).unref();
      });
    }
    const claimed = await claim(auth, kind, takenAt);
    if (claimed === "overtaken") return undefined;
    if (claimed) return claimed;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return undefined;
}

/** One line, if the gap allows, said in the background. */
export function sayStatus(auth: SessionAuth, line: string, key: string) {
  void (async () => {
    const found = await claim(auth, "line");
    if (!found || found === "overtaken") return;
    const { task, row, channel } = found;
    await withTrace({ traceId: task.traceId }, () =>
      sendOwed({
        conversationId: task.conversationId,
        conversation: {
          channel,
          conversationId: row.providerConversationId,
          deliveryHint: row.deliveryHint ?? undefined,
        },
        market: task.market,
        subjectHash: task.subjectHash,
        key: `task:${task.id}:browser:${key}`,
        body: line,
        bubbles: [line],
        threadTo: task.originMessageId ?? undefined,
      })
    );
  })().catch((cause: unknown) => {
    logFailure("browser status", cause);
  });
}

/**
 * A picture of what a site showed the browser instead of its page, kept with the job as a file made
 * for its result, its link beside it, and never sent as it is taken (decision SXS2-P3b-3, amending
 * RR1): the result sends it only where the job found nothing (`agent/lib/orchestration/fan-in.ts`).
 * Only a job keeps one.
 */
export async function keepPictureForResult(
  context: Pick<SessionContext, "session">,
  picture: {
    readonly bytes: Uint8Array;
    readonly caption: string;
    readonly links?: readonly FileLink[] | undefined;
  }
) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return;
  const task = await readTask(db, worker.taskId);
  if (!task) return;
  const { stack, ctl } = await turnStack(context);
  const sniffed = sniffMedia(picture.bytes);
  const jpeg = sniffed.family === "image" && sniffed.format === "jpeg";
  const mediaType = jpeg ? "image/jpeg" : "image/png";
  await keepMadeFile({
    stack,
    ctl: ctl(),
    conversationId: task.conversationId,
    userId: task.userId,
    market: task.market,
    taskId: worker.rootId,
    kind: "image",
    file: {
      name: refusalPictureName(mediaType),
      mediaType,
      bytes: picture.bytes,
      format: jpeg ? "jpeg" : "png",
    },
    title: picture.caption,
    page:
      picture.links === undefined || picture.links.length === 0
        ? undefined
        : {
            checkedAt: Date.now(),
            sources: picture.links.map((link) => ({
              title: link.label,
              url: link.url,
            })),
          },
  });
}

/** A picture of the page, masked by the adapter, said in the background with a line of ours. */
export function sendPicture(
  auth: SessionAuth,
  picture: {
    readonly bytes: Uint8Array;
    readonly caption: string;
    readonly mediaType?: "image/png" | "image/jpeg" | undefined;
    /** Where what it shows opens, as buttons beside it (CD5). */
    readonly links?: readonly FileLink[] | undefined;
  },
  key: string,
  /** A milestone's picture (decision VS1), counted on `cards.sent` as kind `milestone`. */
  milestone?: string,
  /** The made file it is also kept as (BR8): marked sent once this send is under way. */
  keptId?: string
) {
  const count = (outcome: "sent" | "not_sent") => {
    if (milestone === undefined) return;
    traceMetric("cards.sent", 1, { kind: "milestone", outcome });
  };
  void (async () => {
    const found = await claimPicture(
      auth,
      milestone === undefined ? "picture" : "milestone"
    );
    if (!found) {
      count("not_sent");
      return;
    }
    // Going now, so the copy kept with the job does not go again with its result (BR8).
    if (keptId !== undefined) await markMadeFileSent(db, keptId, new Date());
    const { task, row, channel } = found;
    const idempotencyKey = `task:${task.id}:picture:${key}`;
    const reserved = await reserveOutboundMessage(db, {
      conversationId: task.conversationId,
      channel,
      idempotencyKey,
      body: picture.caption,
    });
    if (reserved === undefined) return;
    const stack = productionComposition.stackFor(task.market);
    const outcome = await withTrace({ traceId: task.traceId }, () =>
      stack.channel.sendFile(
        {
          channel,
          conversationId: row.providerConversationId,
          deliveryHint: row.deliveryHint ?? undefined,
        },
        {
          name: picture.mediaType === "image/jpeg" ? "page.jpg" : "page.png",
          mediaType: picture.mediaType ?? "image/png",
          bytes: picture.bytes,
        },
        { idempotencyKey, caption: picture.caption, links: picture.links },
        {
          market: task.market,
          signal: new AbortController().signal,
          correlationHash: task.subjectHash,
        }
      )
    );
    const landed = outcome.mode === "native" || outcome.mode === "degraded";
    count(landed ? "sent" : "not_sent");
    await finishOutboundMessage(
      db,
      reserved,
      landed ? "sent" : "failed",
      landed && outcome.id ? [outcome.id] : []
    );
  })().catch((cause: unknown) => {
    logFailure("browser picture", cause);
  });
}
