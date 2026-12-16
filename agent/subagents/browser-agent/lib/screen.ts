/**
 * The browser's own screen in the chat (decision SW4, GAP-03, a still changed in place):
 * one picture a job, sent once and then changed in place while its browser works, where the
 * channel swaps a picture (`editMedia`, Telegram), in a direct chat, and where the market has
 * `liveScreen` (the founders' at `internal` by FD1).
 *
 * - **Frames.** Each step the worker takes on a page (a read, an act) asks for a frame, and one
 *   more look follows a moment later unless the browser has moved on. A frame is a phone-shaped
 *   capture of the page at its own layout (SW5), masked by the adapter as every capture is (SW6),
 *   and goes at most every 3.5 s. One that looks the same as the last, by an 8×8 grid of its colours,
 *   is skipped. A milestone's own picture (VS1) is a frame, so nothing is captured twice.
 * - **Words.** The caption is code's own: the job's label and time so far, where the browser is
 *   (the milestone's line, or the site), what was found so far, and that nothing is confirmed.
 * - **Buttons.** [Watch live] and [Take over] (a watch link, once the job has shown a milestone and
 *   run 20 s, where the market lets them watch: SW3), [Stop] (the job's own stop key, LM9), and
 *   [Open page], or [Open the store] on a page of their session, such as a cart.
 * - **Stops.** At the payment step, or wherever a card can be typed, the screen stops changing for
 *   good; when the job ends it settles on its last milestone, with only its link under it.
 *
 * It is the job's card where it shows (LM5's card is not sent beside it), so the work is one
 * message that changes, and its results still go as new messages, which notify. Its row is a
 * `living_messages` row of kind `screen` (LM6), held by a lease, so two replicas never change it at
 * once. iMessage keeps the milestone pictures as they were, beside the job's card (6B), which is
 * its one edited status line.
 */
import { shortJob } from "@config/settings";
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { milestoneCaption } from "@core/browser/milestone";
import type { PageMilestone } from "@core/browser/milestone";
import { cardLimits } from "@core/cards/limits";
import { shownLink } from "@core/cards/caption";
import { channelIdSchema } from "@core/control-plane/types";
import { elapsedClock } from "@core/living/job";
import { stopKey } from "@core/living/keys";
import { buttonIsValid } from "@core/ports/channel";
import type {
  Button,
  ButtonRows,
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { markMadeFileSent } from "@db/services/files";
import { groupOfConversation } from "@db/services/groups";
import {
  claimLiving,
  ensureLiving,
  markLivingGone,
  outboundByKey,
  readLiving,
  recordSentInstead,
  releaseLiving,
  saveLivingShown,
  setOutboundBody,
} from "@db/services/living";
import type { LivingRow } from "@db/services/living";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { takeOverAllowed, watchLinkFor } from "@agent/lib/live/watch";
import type { WatchLink } from "@agent/lib/live/watch";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { oneReplyIn } from "@agent/lib/messaging/one-reply";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { jobViewOf } from "@agent/lib/orchestration/status";
import { pictureGoesNow } from "./live-view";
import type { PageView } from "./reading";

/** The least time between two frames of one screen: Telegram allows an edit every 3 s. */
const frameGapMs = 3500;
/** One more look after a step, once its page has had a moment to finish drawing. */
const settleLookMs = 1800;
/** Never offered for a job that ends sooner than this, and only once it has shown a milestone. */
const watchAfterMs = 20_000;
/** How often a screen looks whether its job has ended, to settle on its last milestone. */
const endCheckMs = 10_000;
/** Cells of the 8×8 grid that have to change for a frame to count as one. */
const changedCells = 2;
/** Long enough for one capture and one send or edit. Past it, another may try. */
const leaseMs = 20_000;

type Plane = Awaited<
  ReturnType<typeof productionComposition.source.effective>
>["plane"];

/** What the page in front is, from the worker's own last reading of it. */
interface PageNow {
  readonly sessionId: string;
  readonly url: string;
  readonly at: number;
  readonly milestone?: PageMilestone | undefined;
  /** A card can be typed here, or this is the payment step: the screen stops here. */
  readonly payment: boolean;
  /** The page told the browser no, or broke: it is said so, never named as where it got to. */
  readonly refused: boolean;
}

/** A picture already taken for this page: a milestone's, kept with the job (BR8). */
interface Taken {
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg" | "image/png";
  readonly keptId?: string | undefined;
}

/** A frame it showed, kept on this process to settle on. */
interface Shot {
  readonly page: PageNow;
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg" | "image/png";
}

/** One job's screen, on this process: what to draw next and when. Its truth is its row. */
interface Screen {
  readonly rootId: string;
  readonly taskId: string;
  readonly market: string;
  next:
    | { readonly page: PageNow; readonly taken?: Taken | undefined }
    | undefined;
  last: PageNow | undefined;
  /** The newest milestone it showed, with its picture, to settle on when the job ends. */
  milestone: Shot | undefined;
  /** The newest frame it showed, to settle on where the job showed no milestone. */
  lastFrame: Shot | undefined;
  drawing: Promise<void>;
  lastDrawAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  look: ReturnType<typeof setTimeout> | undefined;
  ender: ReturnType<typeof setInterval> | undefined;
  watch: WatchLink | undefined;
  paused: boolean;
  ended: boolean;
  /** LM5's text card for the job is quieted, or had gone out before the screen did. */
  cardQuiet: boolean;
  /** Where it shows, looked up at most every `whereKeepMs`; a kill reaches it within that. */
  where: { readonly at: number; readonly found: Where | undefined } | undefined;
}

/** How long where a screen shows is kept before it is looked up again. */
const whereKeepMs = 15_000;

/** Each job's screen on this process. Scheduling only: what shows is in `living_messages`. */
const screens = new Map<string, Screen>();

interface Where {
  readonly root: TaskRow;
  readonly conversation: ConversationRef;
  readonly capabilities: ConversationCapabilities;
  readonly plane: Plane;
}

/** Where this job's screen goes, or nothing where it does not show (SW4). */
async function whereOf(rootId: string): Promise<Where | undefined> {
  const root = await readTask(db, rootId);
  if (!root) return undefined;
  const { plane } = await productionComposition.source.effective();
  if (plane.markets[root.market]?.features.liveScreen !== true) {
    return undefined;
  }
  // A group sees nothing of one person's browsing (GR1 to GR3).
  if (await groupOfConversation(db, root.conversationId)) return undefined;
  const row = await readConversationForProactive(db, root.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(root.market)
    .channel.capabilities(conversation, {
      market: root.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: root.subjectHash,
    })
    .catch(() => undefined);
  if (capabilities?.editMedia !== "native") return undefined;
  return { root, conversation, capabilities, plane };
}

/**
 * An 8×8 grid of a picture's colours, each cell's red, green and blue at 16 levels, as 192 hex
 * characters: what "looks the same" is judged by. Colour, not only brightness, so a block that
 * turns from red to green is a change, and a digit that ticks over inside a line of text is not.
 */
function shadeOf(rgba: Uint8Array | undefined, width: number, height: number) {
  if (!rgba || width === 0 || height === 0) return undefined;
  let hex = "";
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const sum = [0, 0, 0];
      let count = 0;
      const fromY = Math.floor((y * height) / 8);
      const toY = Math.max(fromY + 1, Math.floor(((y + 1) * height) / 8));
      const fromX = Math.floor((x * width) / 8);
      const toX = Math.max(fromX + 1, Math.floor(((x + 1) * width) / 8));
      for (let sy = fromY; sy < Math.min(toY, height); sy += 1) {
        for (let sx = fromX; sx < Math.min(toX, width); sx += 1) {
          const at = (sy * width + sx) * 4;
          sum[0] = (sum[0] ?? 0) + (rgba[at] ?? 0);
          sum[1] = (sum[1] ?? 0) + (rgba[at + 1] ?? 0);
          sum[2] = (sum[2] ?? 0) + (rgba[at + 2] ?? 0);
          count += 1;
        }
      }
      for (const channel of sum) {
        hex += Math.min(
          15,
          Math.floor(channel / Math.max(1, count) / 16)
        ).toString(16);
      }
    }
  }
  return hex;
}

/** How many of the 64 cells moved by two levels or more in any colour. */
function cellsApart(left: string, right: string) {
  if (left.length !== right.length) return 64;
  let apart = 0;
  for (let cell = 0; cell < left.length; cell += 3) {
    for (let channel = 0; channel < 3; channel += 1) {
      const was = Number.parseInt(left[cell + channel] ?? "0", 16);
      const now = Number.parseInt(right[cell + channel] ?? "0", 16);
      if (Math.abs(was - now) >= 2) {
        apart += 1;
        break;
      }
    }
  }
  return apart;
}

/** A phone-sized JPEG of a capture, with its shade, or the PNG as it came. */
async function framed(market: string, subjectHash: string, taken: Taken) {
  try {
    const image = await productionComposition
      .stackFor(market)
      .media.normalizeImage(
        {
          bytes: taken.bytes,
          format: taken.mediaType === "image/jpeg" ? "jpeg" : "png",
          limits: {
            maxPixels: cardLimits.photo.maxPixels,
            maxBytes: cardLimits.photo.maxBytes,
            maxSidePx: cardLimits.photo.maxSidePx,
            maxMs: cardLimits.photo.normalizeMs,
          },
          sample: 16,
        },
        {
          market,
          signal: AbortSignal.timeout(10_000),
          correlationHash: subjectHash,
        }
      );
    return {
      bytes: image.bytes,
      mediaType: image.mediaType,
      shade: shadeOf(
        image.sample?.rgba,
        image.sample?.width ?? 0,
        image.sample?.height ?? 0
      ),
    };
  } catch {
    return { bytes: taken.bytes, mediaType: taken.mediaType, shade: undefined };
  }
}

/** A page of their session, such as a cart: its own address opens nobody else's (B-05). */
function sessionPage(page: PageNow) {
  const kind = page.milestone?.kind;
  if (kind === "cart" || kind === "checkout" || kind === "payment") return true;
  return /\/(?:cart|basket|bag|checkout|payment|pay|order|account|my)(?:\/|$|\?)/iu.test(
    URL.parse(page.url)?.pathname ?? ""
  );
}

/** [Open page] on the page's own address, or [Open the store] on a page of their session. */
function openButton(plane: Plane, page: PageNow): Button | undefined {
  const words = plane.copy.liveView.screen;
  if (sessionPage(page)) {
    const host = hostOfAddress(page.url);
    const button: Button = {
      kind: "url",
      label: words.openStore,
      value: host === undefined ? "" : `https://${host}/`,
    };
    return buttonIsValid(button) ? button : undefined;
  }
  const link = page.milestone?.link ?? shownLink(page.url);
  if (link === undefined) return undefined;
  const button: Button = { kind: "url", label: words.openPage, value: link };
  return buttonIsValid(button) ? button : undefined;
}

function buttonsOf(
  where: Where,
  page: PageNow,
  options: { readonly watch: WatchLink | undefined; readonly ended: boolean }
): ButtonRows | undefined {
  const { plane, capabilities, root } = where;
  const words = plane.copy.liveView.screen;
  const rows: Button[][] = [];
  if (!options.ended && options.watch && capabilities.buttons.app !== "none") {
    const watching: Button[] = [
      { kind: "app", label: words.watch, value: options.watch.url },
    ];
    if (takeOverAllowed(plane, root.market, page.url)) {
      watching.push({
        kind: "app",
        label: words.takeOver,
        value: options.watch.takeUrl,
      });
    }
    rows.push(watching.filter(buttonIsValid));
  }
  const last: Button[] = [];
  if (!options.ended && capabilities.buttons.callback !== "none") {
    last.push({ kind: "callback", label: words.stop, value: stopKey(root.id) });
  }
  const open = openButton(plane, page);
  if (open && capabilities.buttons.url !== "none") last.push(open);
  rows.push(last.filter(buttonIsValid));
  const kept = rows.filter((row) => row.length > 0);
  return kept.length === 0 ? undefined : kept;
}

/** Where the browser is, in our own words, never the page's: no step it reached is claimed. */
function whereLine(plane: Plane, page: PageNow) {
  const site = siteOf(hostOfAddress(page.url) ?? "");
  if (page.milestone && !page.refused) return page.milestone.line;
  return plane.copy.liveView.screen.on.replaceAll(
    "{{site}}",
    site || "the site"
  );
}

async function captionOf(
  where: Where,
  page: PageNow,
  options: { readonly ended: boolean; readonly paused: boolean }
) {
  const { plane, root } = where;
  const words = plane.copy.liveView.screen;
  const fresh = (await readTask(db, root.id)) ?? root;
  const view = await jobViewOf(fresh, plane).catch(() => undefined);
  const until = fresh.finishedAt?.getTime() ?? Date.now();
  const clock = words.clock
    .replaceAll("{{label}}", fresh.label)
    .replaceAll("{{elapsed}}", elapsedClock(until - fresh.createdAt.getTime()));
  const found =
    view?.found === undefined
      ? undefined
      : plane.copy.tasks.cardFound.replaceAll("{{found}}", view.found);
  const lines = (time: string | undefined) =>
    fillName(
      plane,
      [
        options.ended ? words.ended : time,
        page.milestone && !page.refused && options.ended
          ? milestoneCaption(page.milestone, true)
          : whereLine(plane, page),
        found,
        options.paused ? words.paused : undefined,
        page.milestone?.kind === "payment" ? words.notPaid : words.notConfirmed,
      ]
        .filter((line): line is string => line !== undefined && line !== "")
        .join("\n")
    ).slice(0, 1000);
  // What it says without its clock: only a change here, or in the picture, is news (C-10).
  return { text: lines(clock), content: lines(undefined) };
}

/** The key the screen's first message goes under, so it is sent once. */
function sendKey(rootId: string, moves: number) {
  return moves === 0
    ? `living:screen:${rootId}`
    : `living:screen:${rootId}:${String(moves)}`;
}

/**
 * LM5's text card is not sent beside the screen: the screen is the job's card where it shows. Says
 * whether that is settled: the card quieted, or already gone out before the screen did, when it is
 * left as it is. A card someone else holds just now is tried again with the next frame.
 */
async function quietJobCard(where: Where) {
  const subject = {
    conversationId: where.root.conversationId,
    kind: "job" as const,
    subjectId: where.root.id,
  };
  await ensureLiving(db, { ...subject, channel: where.root.channel });
  const row = await claimLiving(db, { ...subject, now: Date.now(), leaseMs });
  if (!row) {
    const held = await readLiving(db, subject);
    return held?.status !== "live";
  }
  if (row.providerMessageId !== null) {
    await releaseLiving(db, row.id, Date.now());
    return true;
  }
  await saveLivingShown(db, row.id, {
    now: Date.now(),
    contentHash: "screen",
    renderHash: "screen",
    changed: false,
    settled: true,
    quiet: true,
  });
  return true;
}

type Shown = "sent" | "edited" | "unchanged" | "waiting" | "refused";

/** One frame onto the job's screen: the first send, or a change in place. */
async function show(
  where: Where,
  input: {
    readonly picture: {
      readonly bytes: Uint8Array;
      readonly mediaType: "image/jpeg" | "image/png";
      readonly shade?: string | undefined;
    };
    readonly caption: { readonly text: string; readonly content: string };
    readonly buttons: ButtonRows | undefined;
    readonly settled: boolean;
  }
): Promise<Shown> {
  const { root, conversation, capabilities } = where;
  const subject = {
    conversationId: root.conversationId,
    kind: "screen" as const,
    subjectId: root.id,
  };
  const now = Date.now();
  await ensureLiving(db, { ...subject, channel: root.channel });
  const row = await claimLiving(db, { ...subject, now, leaseMs });
  if (!row) return "waiting";
  // A job done sooner than the text card's own wait needs no screen either (FRS2): its first line
  // and its answer say it all. Its first frame waits; a later one shows the page it is on then.
  if (
    row.providerMessageId === null &&
    (now - root.createdAt.getTime() < shortJob.screenAfterMs ||
      oneReplyIn(root.market))
  ) {
    await releaseLiving(db, row.id, now);
    return "waiting";
  }
  const contentHash = `${input.picture.shade ?? "none"}:${input.caption.content}`;
  const caption = input.caption.text;
  try {
    const name =
      input.picture.mediaType === "image/jpeg" ? "screen.jpg" : "screen.png";
    if (row.providerMessageId === null) {
      const key = sendKey(root.id, row.moves);
      const sent = await sendOwed({
        conversationId: root.conversationId,
        conversation,
        market: root.market,
        subjectHash: root.subjectHash,
        key,
        body: `[screen] ${caption}`,
        bubbles: [],
        threadTo: root.originMessageId ?? undefined,
        file: {
          name,
          mediaType: input.picture.mediaType,
          bytes: input.picture.bytes,
          caption,
          buttons: input.buttons,
        },
      });
      const landed = await outboundByKey(db, {
        conversationId: root.conversationId,
        key,
      });
      if (
        sent !== "landed" ||
        landed?.providerMessageId === null ||
        landed === undefined
      ) {
        await releaseLiving(db, row.id, now);
        return sent === "landed" ? "waiting" : "refused";
      }
      await saveLivingShown(db, row.id, {
        now,
        contentHash,
        renderHash: contentHash,
        newMessage: {
          providerMessageId: landed.providerMessageId,
          outboundId: landed.id,
          moved: false,
        },
        changed: true,
        settled: input.settled,
      });
      traceMetric("living.sent", 1, {
        kind: "screen",
        channel: conversation.channel,
        outcome: "sent",
      });
      return "sent";
    }
    if (!input.settled && sameFrame(row, contentHash)) {
      await releaseLiving(db, row.id, now);
      return "unchanged";
    }
    const lastShown = (row.lastEditAt ?? row.sentAt)?.getTime() ?? 0;
    if (
      now - lastShown <
      Math.max(frameGapMs, capabilities.edit.minGapMs ?? 0) - 250
    ) {
      await releaseLiving(db, row.id, now);
      return "waiting";
    }
    const channel = productionComposition.stackFor(root.market).channel;
    if (!channel.editMedia) {
      await markLivingGone(db, row.id, now);
      return "refused";
    }
    const outcome = await channel.editMedia(
      { conversation, messageId: row.providerMessageId },
      { name, mediaType: input.picture.mediaType, bytes: input.picture.bytes },
      { caption, buttons: input.buttons },
      {
        market: root.market,
        signal: AbortSignal.timeout(20_000),
        correlationHash: root.subjectHash,
      }
    );
    if (outcome.mode === "blocked" && outcome.reason === "rate") {
      await releaseLiving(db, row.id, now);
      return "waiting";
    }
    if (outcome.mode === "blocked" || outcome.mode === "skipped") {
      await markLivingGone(db, row.id, now);
      return "refused";
    }
    if (
      outcome.mode === "degraded" &&
      outcome.id !== undefined &&
      outcome.id !== row.providerMessageId
    ) {
      // Sent as a new picture in place of a refused swap: that one is the screen from here.
      const outboundId = await recordSentInstead(db, {
        conversationId: root.conversationId,
        channel: conversation.channel,
        key: sendKey(root.id, row.moves + 1),
        body: `[screen] ${caption}`,
        providerMessageId: outcome.id,
      });
      await saveLivingShown(db, row.id, {
        now,
        contentHash,
        renderHash: contentHash,
        newMessage: { providerMessageId: outcome.id, outboundId, moved: true },
        changed: true,
        settled: input.settled,
      });
      return "sent";
    }
    await saveLivingShown(db, row.id, {
      now,
      contentHash,
      renderHash: contentHash,
      changed: true,
      settled: input.settled,
    });
    if (row.outboundId !== null) {
      await setOutboundBody(db, row.outboundId, `[screen] ${caption}`);
    }
    traceMetric("living.edited", 1, {
      kind: "screen",
      channel: conversation.channel,
      outcome: "changed",
    });
    return "edited";
  } catch (cause) {
    logFailure("browser screen", cause);
    await releaseLiving(db, row.id, now).catch(() => undefined);
    return "waiting";
  }
}

/** The same picture, by its shade, under the same words: nothing to change. */
function sameFrame(row: LivingRow, contentHash: string) {
  const was = row.contentHash;
  if (was === null) return false;
  const [wasShade, ...wasWords] = was.split(":");
  const [nowShade, ...nowWords] = contentHash.split(":");
  if (wasWords.join(":") !== nowWords.join(":")) return false;
  if (wasShade === undefined || nowShade === undefined) return false;
  if (wasShade === "none" || nowShade === "none") return wasShade === nowShade;
  return cellsApart(wasShade, nowShade) < changedCells;
}

/** The job's watch link, once it has shown a milestone and run long enough (SW3). */
async function watchOf(screen: Screen, where: Where, page: PageNow) {
  if (screen.watch !== undefined || screen.paused) return screen.watch;
  if (screen.milestone === undefined && page.milestone === undefined) {
    return undefined;
  }
  if (Date.now() - where.root.createdAt.getTime() < watchAfterMs) {
    return undefined;
  }
  const task = await readTask(db, screen.taskId);
  if (!task) return undefined;
  screen.watch = await watchLinkFor({
    task,
    browserSessionId: page.sessionId,
    pageUrl: page.url,
  }).catch((cause: unknown) => {
    logFailure("watch link", cause);
    return undefined;
  });
  return screen.watch;
}

/** Draws whatever is newest on this job's screen, once its gap allows. */
async function draw(screen: Screen) {
  const wait = screen.lastDrawAt + frameGapMs - Date.now();
  if (wait > 0) {
    schedule(screen, wait);
    return;
  }
  const next = screen.next;
  screen.next = undefined;
  if (next === undefined || screen.ended) return;
  const where = await whereNow(screen);
  if (!where) return;
  if (where.root.finishedAt !== null) {
    await settle(screen);
    return;
  }
  const { page } = next;
  if (screen.paused) return;
  const port = productionComposition.stackFor(screen.market).browser;
  let taken = next.taken;
  if (taken === undefined) {
    const bytes = await port
      .capture(
        page.sessionId,
        { kind: "viewport", frame: "phone" },
        {
          market: screen.market,
          signal: AbortSignal.timeout(10_000),
          correlationHash: where.root.subjectHash,
        }
      )
      .catch(() => undefined);
    // The person holds it, or it closed: nothing of it is drawn.
    if (bytes === undefined) return;
    taken = { bytes, mediaType: "image/png" };
  }
  const picture = await framed(screen.market, where.root.subjectHash, taken);
  const shot = { page, bytes: picture.bytes, mediaType: picture.mediaType };
  if (page.milestone && !page.refused) screen.milestone = shot;
  if (page.payment) screen.paused = true;
  const watch = await watchOf(screen, where, page);
  const shown = await show(where, {
    picture,
    caption: await captionOf(where, page, {
      ended: false,
      paused: screen.paused,
    }),
    buttons: buttonsOf(where, page, {
      watch: screen.paused ? undefined : watch,
      ended: false,
    }),
    settled: false,
  });
  screen.lastDrawAt = Date.now();
  screen.last = page;
  if (shown === "sent" || shown === "edited") {
    screen.lastFrame = shot;
    if (taken.keptId !== undefined) {
      await markMadeFileSent(db, taken.keptId, new Date()).catch(
        () => undefined
      );
    }
    if (!screen.cardQuiet) {
      screen.cardQuiet = await quietJobCard(where).catch(() => false);
    }
    screen.ender ??= setInterval(() => {
      void ended(screen);
    }, endCheckMs);
    screen.ender.unref();
  }
  if (shown === "waiting") {
    screen.next ??= next;
    schedule(screen, frameGapMs);
  }
}

function schedule(screen: Screen, afterMs: number) {
  if (screen.timer !== undefined) return;
  screen.timer = setTimeout(
    () => {
      screen.timer = undefined;
      run(screen);
    },
    Math.max(0, afterMs)
  );
  screen.timer.unref();
}

function run(screen: Screen) {
  screen.drawing = screen.drawing
    .then(() => draw(screen))
    .catch((cause: unknown) => {
      logFailure("browser screen", cause);
    });
}

async function ended(screen: Screen) {
  const root = await readTask(db, screen.rootId).catch(() => undefined);
  if (root?.finishedAt === null || root === undefined) return;
  // In turn with its frames, so a frame still going out never takes the settling's place.
  screen.drawing = screen.drawing
    .then(() => settle(screen))
    .catch((cause: unknown) => {
      logFailure("browser screen", cause);
    });
}

/**
 * The job has ended: its screen settles on its last milestone, with that milestone's words and
 * only its link under it, and takes no more changes. Nothing new is sent: the result says the rest.
 */
async function settle(screen: Screen) {
  if (screen.ended) return;
  screen.ended = true;
  clearTimeout(screen.timer);
  clearTimeout(screen.look);
  clearInterval(screen.ender);
  screens.delete(screen.rootId);
  const where = await whereOf(screen.rootId).catch(() => undefined);
  const row = where
    ? await readLiving(db, {
        conversationId: where.root.conversationId,
        kind: "screen",
        subjectId: where.root.id,
      })
    : undefined;
  if (!where || row?.status !== "live" || row.providerMessageId === null) {
    return;
  }
  // Its last milestone, or where none was shown, the last frame it showed.
  const last = screen.milestone ?? screen.lastFrame;
  const page = last?.page;
  if (!last || !page) {
    await markLivingGone(db, row.id, Date.now());
    return;
  }
  const caption = await captionOf(where, page, {
    ended: true,
    paused: screen.paused,
  });
  // It waits out its gap, and a lease another copy holds, a few times at most.
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the one before it. */
  for (let tries = 0; tries < 4; tries += 1) {
    const latest = await readLiving(db, {
      conversationId: where.root.conversationId,
      kind: "screen",
      subjectId: where.root.id,
    });
    if (latest?.status !== "live") return;
    const shownAt = (latest.lastEditAt ?? latest.sentAt)?.getTime() ?? 0;
    const gap = shownAt + frameGapMs - Date.now();
    await new Promise((resolve) => {
      setTimeout(resolve, Math.max(gap, tries === 0 ? 0 : frameGapMs)).unref();
    });
    const shown = await show(where, {
      picture: { bytes: last.bytes, mediaType: last.mediaType },
      caption,
      buttons: buttonsOf(where, page, { watch: undefined, ended: true }),
      settled: true,
    });
    if (shown !== "waiting") return;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Whether a reading shows the payment step or a field a card goes into: the screen stops here. */
function paymentShown(view: PageView, milestone: PageMilestone | undefined) {
  return milestone?.kind === "payment" || view.cardField;
}

function screenOf(rootId: string, taskId: string, market: string) {
  const found = screens.get(rootId);
  if (found) return found;
  const fresh: Screen = {
    rootId,
    taskId,
    market,
    next: undefined,
    last: undefined,
    milestone: undefined,
    lastFrame: undefined,
    drawing: Promise.resolve(),
    lastDrawAt: 0,
    timer: undefined,
    look: undefined,
    ender: undefined,
    watch: undefined,
    paused: false,
    ended: false,
    cardQuiet: false,
    where: undefined,
  };
  screens.set(rootId, fresh);
  return fresh;
}

/** Where this job's screen shows, from what was looked up a moment ago where it was. */
async function whereNow(screen: Screen) {
  const kept = screen.where;
  if (kept !== undefined && Date.now() - kept.at < whereKeepMs) {
    return kept.found;
  }
  const found = await whereOf(screen.rootId).catch(() => undefined);
  screen.where = { at: Date.now(), found };
  return found;
}

/**
 * A step of the worker's on a page: the screen draws it, the page's own milestone picture where it
 * has one (`taken`), otherwise a capture of its own. Says whether the job's screen shows in its
 * chat, in which case a milestone picture is a frame of it and is not sent again by itself.
 */
export async function noteScreen(
  context: Pick<SessionContext, "session">,
  sessionId: string,
  view: PageView,
  options: {
    readonly milestone?: PageMilestone | undefined;
    readonly taken?: Taken | undefined;
  } = {}
): Promise<boolean> {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return false;
  try {
    const screen = screenOf(worker.rootId, worker.taskId, worker.market);
    if (screen.ended) return false;
    if ((await whereNow(screen)) === undefined) {
      if (screen.last === undefined) screens.delete(worker.rootId);
      return false;
    }
    // The screen is a picture of where the browser is, so it goes by the same rule as every other
    // while the job works (decision PCM5, PCM16): only in a booking flow as code holds it, or at a
    // cart, which is a step of one. On Telegram at `internal` every page a choose question read
    // was a frame captioned "Nothing is confirmed yet.", whatever the job. No frame, no message.
    if (
      options.milestone?.group !== "cart" &&
      !(await pictureGoesNow(context, sessionId, view.stage?.stage))
    ) {
      if (screen.last === undefined && screen.next === undefined) {
        screens.delete(worker.rootId);
      }
      return false;
    }
    // Code's own facts of the page's view (SCV-PV7): none of the page's words is on the screen.
    const page: PageNow = {
      sessionId,
      url: view.url,
      at: Date.now(),
      milestone: options.milestone,
      payment: paymentShown(view, options.milestone),
      refused: view.kind.verdict !== "ok",
    };
    // The newest page wins; a milestone's own picture is never dropped for a later plain look.
    if (screen.next?.taken === undefined || options.taken !== undefined) {
      screen.next = { page, taken: options.taken };
    }
    clearTimeout(screen.look);
    run(screen);
    // A page read while it was still drawing gets one more look once it has had a moment, unless
    // the worker has read something newer by then.
    if (options.taken === undefined && view.stillLoading) {
      screen.look = setTimeout(() => {
        if (screen.last?.at === page.at && screen.next === undefined) {
          screen.next = { page: { ...page, at: Date.now() } };
          run(screen);
        }
      }, frameGapMs + settleLookMs);
      screen.look.unref();
    }
    return true;
  } catch (cause) {
    logFailure("browser screen", cause);
    return false;
  }
}
