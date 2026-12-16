/**
 * The live view for local Chromium: the page drawn on the person's phone over the debugging
 * protocol, and their taps and typing sent back into it, while the agent is held off by the port
 * (decision BW11). Only protocol sessions and fixed page programs run here, never a model's script.
 *
 * Ported from steel-browser (Apache-2.0), commit d86cc799:
 *   api/src/plugins/browser-socket/page-screencast.ts lines 6-9 (the 30 fps ack cap and the
 *   150 ms settle delay), 68-76 (a new viewer gets the last frame), 104-131 (device metrics, then
 *   start), 146-192 (ack pacing and the settle frame), 194-233 (latest frame wins);
 *   api/src/plugins/browser-socket/casting.handler.ts lines 307-337 (mouse and key events to
 *   Input.dispatchMouseEvent and Input.dispatchKeyEvent).
 * What changed: Puppeteer's CDPSession became Playwright's `context.newCDPSession(page)`; one
 * viewer per stream; frames go to an async iterable rather than a socket; quality and scale adapt
 * from the viewer's round trip; text goes in only through Input.insertText and keys are only
 * Backspace, Enter and Tab; Steel's session-id auth and viewer navigation are not taken. Copyright
 * the steel-browser authors. Modified. See THIRD_PARTY_NOTICES.md and licenses/apache-2.0.txt.
 */
import type { BrowserContext, CDPSession, Frame, Page } from "playwright-core";
import { z } from "zod";
import {
  focusProgram,
  isolatedProgram,
  markPersonField,
  readLiveSignals,
} from "@core/ports/browser-focus";
import {
  LatestValue,
  LiveInputPacer,
  focusKinds,
  LiveInputRefusedError,
  QueuedValues,
  liveFileLimits,
  liveInputLimits,
  liveKeys,
  paymentFrameHosts,
  personMayGo,
  pointInside,
  pressCommits,
  qualityFor,
  watchPass,
  watchStyle,
  watchStyleId,
  watchUnpass,
} from "@core/ports/browser-live";
import type {
  FocusState,
  LiveFrame,
  LiveKey,
  LiveNotice,
  LiveSignals,
  LiveStream,
  LiveViewRequest,
  PressedCommit,
} from "@core/ports/browser-live";
import { inPage, readTarget } from "@core/ports/browser-page";
import type { TargetReading } from "@core/ports/browser-page";
import { markForPicture } from "./frames";
import type { Hand } from "./hand";
import type { PersonTrail } from "./scrub";

const focusReadingSchema = z
  .object({
    kind: z.enum(focusKinds),
    inputMode: z.string(),
    autocomplete: z.string(),
    enterKeyHint: z.string(),
    rect: z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    }),
    offsetKnown: z.boolean(),
  })
  .nullable();
const watchPassSchema = z.object({ card: z.boolean() });
const signalsSchema = z.object({
  captcha: z.boolean(),
  login: z.boolean(),
  code: z.boolean(),
});

const minAckIntervalMs = 1000 / 30;
const settleDelayMs = 150;
const focusEveryMs = 120;
const signalsEveryMs = 500;
const worldName = "oi-live";

const keyCodes: Readonly<Record<LiveKey, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
};

/** An isolated world in one frame, on the session that frame lives in. */
interface World {
  readonly session: CDPSession;
  readonly frameId: string;
  readonly contextId: number;
}

interface FrameNode {
  readonly frame: { readonly id: string };
  readonly childFrames?: readonly FrameNode[];
}

function frameIds(node: FrameNode): string[] {
  return [node.frame.id, ...(node.childFrames ?? []).flatMap(frameIds)];
}

/**
 * Run on a page's file field: puts one file into it, built from base64, and says so as a person's
 * pick would, so the page's own handlers see it. Marked as theirs, like a field they typed into.
 */
const putFileDeclaration = `function(name, type, data) {
  if (!(this instanceof HTMLInputElement) || this.type !== "file") return false;
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], name, { type }));
  this.files = transfer.files;
  this.setAttribute("data-oi-person", "");
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;

/** Undo what a view set on its tab, and let its session go. */
async function detach(session: CDPSession | undefined) {
  if (!session) return;
  await session.send("Page.stopScreencast").catch(() => undefined);
  await session.send("Fetch.disable").catch(() => undefined);
  await session
    .send("Page.setInterceptFileChooserDialog", { enabled: false })
    .catch(() => undefined);
  await session
    .send("Emulation.setTouchEmulationEnabled", { enabled: false })
    .catch(() => undefined);
  await session
    .send("Emulation.clearDeviceMetricsOverride")
    .catch(() => undefined);
  await session.detach().catch(() => undefined);
}

async function mouse(
  session: CDPSession,
  type: "mousePressed" | "mouseReleased" | "mouseMoved",
  x: number,
  y: number
) {
  await session.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" ? "none" : "left",
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
}

/** Every input to a watch: it is for watching, and nothing from the phone reaches the page. */
function refuseWatching() {
  return Promise.reject(new LiveInputRefusedError("this view is for watching"));
}

/** Frames a watch sends at most, a second: enough to follow the agent, light on a phone's data. */
const watchFramesPerSecond = 5;
/** How often a watch marks what it paints over and looks for a card field or a payment frame. */
const watchPassMs = 700;

export interface LocalWatchInput {
  readonly context: BrowserContext;
  /** The tab being worked in now, which follows pop-ups as they open and close. */
  readonly page: () => Page;
  readonly request: LiveViewRequest;
  readonly hand: Pick<Hand, "trail" | "shown">;
}

/**
 * Watching the agent work (decision SW3, the founders' ruling N7): the page as the agent has it,
 * drawn on the person's phone, and nothing from the phone ever reaches it. No device metrics are
 * set, so nothing under the working agent is laid out again; no request is held, since the agent
 * goes where its own checks let it; every input is refused. Every frame waits for a pass that
 * marks what a picture masks (fields of a personal kind, and the person's details shown as text)
 * and paints it over with a style of ours, again after each navigation, so no frame shows a typed
 * value. A card field or a payment frame on the page stops the frames for good, as BW13 does for
 * the person's own view.
 */
export async function openLocalWatchView(
  input: LocalWatchInput
): Promise<LiveStream> {
  const { context, request } = input;
  const frames = new LatestValue<LiveFrame>();
  const focus = new LatestValue<FocusState | null>();
  const signals = new LatestValue<LiveSignals>();
  const notices = new QueuedValues<LiveNotice>();
  const scale = Math.min(request.dpr, 2);
  const maxWidth = Math.round(Math.min(1280, request.width * scale * 2));
  const maxHeight = Math.round(Math.min(1600, request.height * scale));
  const minAckGapMs = 1000 / watchFramesPerSecond;

  let page = input.page();
  let cdp: CDPSession | undefined;
  let seq = 0;
  let nextAckAt = 0;
  let rtt = 0;
  let tier = qualityFor(0);
  /** The page in front has had its pass since it last loaded, so its frames may go. */
  let painted = false;
  let stopped = false;
  let closed = false;
  let switching: Promise<void> = Promise.resolve();

  const params = () => ({
    format: "jpeg" as const,
    quality: tier.quality,
    maxWidth,
    maxHeight,
    everyNthFrame: 1,
  });

  const pass = async () => {
    if (closed || stopped || page.isClosed()) return;
    const ran = await markForPicture(page, input.hand);
    const raw: unknown = await page
      .evaluate(
        inPage(watchPass, {
          styleId: watchStyleId,
          css: watchStyle,
          paymentHosts: [...paymentFrameHosts],
        })
      )
      .catch(() => undefined);
    const reading = watchPassSchema.safeParse(raw);
    if (!ran || !reading.success) {
      // Nothing could be marked or painted: no frame goes until a pass does.
      painted = false;
      return;
    }
    if (reading.data.card) {
      stopped = true;
      painted = false;
      notices.push("card_field");
      void cdp?.send("Page.stopScreencast").catch(() => undefined);
      return;
    }
    painted = true;
  };

  const onFrame = (
    session: CDPSession,
    event: { data: string; sessionId: number }
  ) => {
    if (session !== cdp || closed) return;
    if (painted && !stopped) {
      seq += 1;
      frames.push({
        seq,
        width: maxWidth,
        height: maxHeight,
        jpeg: new Uint8Array(Buffer.from(event.data, "base64")),
      });
    }
    const at = Date.now();
    const ackAt = Math.max(at, nextAckAt);
    nextAckAt = ackAt + minAckGapMs;
    setTimeout(
      () => {
        if (session === cdp && !closed) {
          void session
            .send("Page.screencastFrameAck", { sessionId: event.sessionId })
            .catch(() => undefined);
        }
      },
      Math.max(0, ackAt - at)
    );
  };

  const attach = async (target: Page) => {
    const session = await context.newCDPSession(target);
    await session.send("Page.enable");
    const tree = await session.send("Page.getFrameTree");
    const mainFrameId = tree.frameTree.frame.id;
    session.on("Page.screencastFrame", (event) => {
      onFrame(session, event);
    });
    // A new document in the main frame has had no pass: its frames wait for one.
    session.on("Page.frameNavigated", (event) => {
      if (event.frame.id !== mainFrameId || session !== cdp) return;
      painted = false;
      void pass();
    });
    cdp = session;
    page = target;
    painted = false;
    nextAckAt = 0;
    await pass();
    if (!stopped) await session.send("Page.startScreencast", params());
  };

  /** The stream follows whichever tab is worked in now, as the person's own view does. */
  const follow = () => {
    switching = switching.then(async () => {
      if (closed) return undefined;
      const current = input.page();
      if (current === page || current.isClosed()) return undefined;
      const old = cdp;
      cdp = undefined;
      await old?.send("Page.stopScreencast").catch(() => undefined);
      await old?.detach().catch(() => undefined);
      await attach(current).catch(() => undefined);
      return undefined;
    });
  };
  const onNewPage = (opened: Page) => {
    setTimeout(follow, 0);
    opened.once("close", () => {
      setTimeout(follow, 0);
    });
  };

  await attach(page);
  context.on("page", onNewPage);
  const passTimer = setInterval(() => {
    void pass();
  }, watchPassMs);
  // The browser closing ends the watch, so whoever reads its frames is not left waiting.
  const onClose = () => {
    void stream.close();
  };
  context.once("close", onClose);

  const stream: LiveStream = {
    frames: () => frames,
    focus: () => focus,
    signals: () => signals,
    notices: () => notices,
    tap: refuseWatching,
    touch: refuseWatching,
    insertText: refuseWatching,
    key: refuseWatching,
    scroll: refuseWatching,
    blur: refuseWatching,
    back: refuseWatching,
    ack: (_seq, rttMs) => {
      if (!Number.isFinite(rttMs) || rttMs < 0) return;
      rtt = rtt === 0 ? rttMs : rtt * 0.7 + rttMs * 0.3;
      const next = qualityFor(rtt);
      if (next.quality === tier.quality) return;
      tier = next;
      const session = cdp;
      if (!session || stopped) return;
      void session
        .send("Page.stopScreencast")
        .then(async () => {
          await session.send("Page.startScreencast", params());
          return undefined;
        })
        .catch(() => undefined);
    },
    pressedCommit: () => null,
    personFilled: () => 0,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(passTimer);
      context.off("page", onNewPage);
      context.off("close", onClose);
      await switching.catch(() => undefined);
      const session = cdp;
      cdp = undefined;
      await session?.send("Page.stopScreencast").catch(() => undefined);
      await session?.detach().catch(() => undefined);
      if (!page.isClosed()) {
        await page
          .evaluate(inPage(watchUnpass, watchStyleId))
          .catch(() => undefined);
      }
      frames.close();
      focus.close();
      signals.close();
      notices.close();
    },
  };
  return stream;
}

export interface LocalLiveInput {
  readonly context: BrowserContext;
  /** The tab being worked in now, which follows pop-ups as they open and close. */
  readonly page: () => Page;
  readonly request: LiveViewRequest;
  readonly trail: PersonTrail;
  readonly now: () => number;
  /** The viewport to go back to at hand-back. */
  readonly restoreViewport: { readonly width: number; readonly height: number };
}

export interface LocalLiveStream extends LiveStream {
  /** When the first frame was drawn, for the first-frame measure. */
  firstFrameAt(): number | undefined;
}

export async function openLocalLiveView(
  input: LocalLiveInput
): Promise<LocalLiveStream> {
  const { context, request, trail, now } = input;
  const viewport = { width: request.width, height: request.height };
  const frames = new LatestValue<LiveFrame>();
  const focus = new LatestValue<FocusState | null>();
  const signals = new LatestValue<LiveSignals>();
  const notices = new QueuedValues<LiveNotice>();
  const pacer = new LiveInputPacer(now);
  const runUrl = input.page().url();

  let page = input.page();
  let cdp: CDPSession | undefined;
  let mainFrameId = "";
  let worlds = new Map<string, World>();
  let oopif = new Map<Frame, CDPSession>();
  let seq = 0;
  let firstFrameAt: number | undefined;
  let nextAckAt = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let rtt = 0;
  let tier = qualityFor(0);
  let focusSeq = 0;
  let lastFocus: FocusState | null = null;
  let lastSignals = "";
  let cardLocked = false;
  let lastCommit: PressedCommit | null = null;
  let closed = false;
  let switching: Promise<void> = Promise.resolve();

  const screencastParams = () => {
    const scale = Math.min(request.dpr, tier.maxDpr);
    return {
      format: "jpeg" as const,
      quality: tier.quality,
      maxWidth: Math.round(request.width * scale),
      maxHeight: Math.round(request.height * scale),
      everyNthFrame: 1,
    };
  };

  const scheduleSettle = (session: CDPSession) => {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      if (session !== cdp || closed) return;
      void session
        .send("Page.stopScreencast")
        .then(async () => {
          if (session === cdp && !closed) {
            await session.send("Page.startScreencast", screencastParams());
          }
          return undefined;
        })
        .catch(() => undefined);
    }, settleDelayMs);
  };

  const onFrame = (
    session: CDPSession,
    event: { data: string; sessionId: number }
  ) => {
    if (session !== cdp || closed) return;
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
    // A card field has focus: nothing more is drawn until it does not (decision BW13).
    if (!cardLocked) {
      seq += 1;
      firstFrameAt ??= now();
      const scale = Math.min(request.dpr, tier.maxDpr);
      frames.push({
        seq,
        width: Math.round(request.width * scale),
        height: Math.round(request.height * scale),
        jpeg: new Uint8Array(Buffer.from(event.data, "base64")),
      });
    }
    const at = Date.now();
    const ackAt = Math.max(at, nextAckAt);
    nextAckAt = ackAt + minAckIntervalMs;
    const ack = () => {
      if (session === cdp) {
        void session
          .send("Page.screencastFrameAck", { sessionId: event.sessionId })
          .catch(() => undefined);
      }
    };
    if (ackAt === at) {
      ack();
      return;
    }
    setTimeout(() => {
      ack();
      scheduleSettle(session);
    }, ackAt - at);
  };

  /**
   * The page opened its file chooser while they hold it: the dialog never shows on our machine,
   * and their phone offers its own picker instead. The field waits for what they pick (FN4).
   */
  let chooser:
    | { readonly session: CDPSession; readonly backendNodeId: number }
    | undefined;
  const fileWanted = (
    session: CDPSession,
    event: { backendNodeId?: number; mode: string }
  ) => {
    if (event.backendNodeId === undefined) {
      notices.push("file_refused");
      return;
    }
    chooser = { session, backendNodeId: event.backendNodeId };
    notices.push("file_wanted");
  };

  /** Only the run's site and sign-in providers, as top-level documents, while they hold it. */
  const onPaused = (
    session: CDPSession,
    event: {
      requestId: string;
      request: { url: string };
      frameId: string;
      resourceType: string;
    }
  ) => {
    const topLevel = event.frameId === mainFrameId;
    if (!topLevel || personMayGo(runUrl, event.request.url)) {
      void session
        .send("Fetch.continueRequest", { requestId: event.requestId })
        .catch(() => undefined);
      return;
    }
    notices.push("other_site");
    // A 204 to a navigation leaves the page as it was. Failing it would draw an error page.
    void session
      .send("Fetch.fulfillRequest", {
        requestId: event.requestId,
        responseCode: 204,
        responseHeaders: [],
        body: "",
      })
      .catch(() => undefined);
  };

  const attach = async (target: Page) => {
    const session = await context.newCDPSession(target);
    const scale = Math.min(request.dpr, 2);
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: request.width,
      height: request.height,
      screenWidth: request.width,
      screenHeight: request.height,
      deviceScaleFactor: scale,
      mobile: request.mobile,
    });
    await session.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: liveInputLimits.maxTouchPoints,
    });
    await session.send("Page.enable");
    const tree = await session.send("Page.getFrameTree");
    mainFrameId = tree.frameTree.frame.id;
    await session.send("Page.setInterceptFileChooserDialog", {
      enabled: true,
    });
    session.on("Page.fileChooserOpened", (event) => {
      fileWanted(session, event);
    });
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", resourceType: "Document" }],
    });
    session.on("Fetch.requestPaused", (event) => {
      onPaused(session, event);
    });
    session.on("Page.screencastFrame", (event) => {
      onFrame(session, event);
    });
    // A navigation drops the worlds in it, so they are made again on the next poll.
    session.on("Page.frameNavigated", () => {
      worlds = new Map(
        [...worlds].filter(([, world]) => world.session !== session)
      );
    });
    cdp = session;
    page = target;
    nextAckAt = 0;
    await session.send("Page.startScreencast", screencastParams());
  };

  /** Move the stream to whichever tab is worked in now: a pop-up, or back from one. */
  const follow = () => {
    switching = switching.then(async () => {
      if (closed) return undefined;
      const current = input.page();
      if (current === page || current.isClosed()) return undefined;
      const old = cdp;
      const goingBack = page.isClosed();
      cdp = undefined;
      worlds = new Map();
      for (const session of oopif.values()) {
        void session.detach().catch(() => undefined);
      }
      oopif = new Map();
      if (!goingBack) await detach(old);
      await attach(current).catch(() => undefined);
      // A pop-up that opened somewhere else first is closed: it was not theirs to open.
      if (
        !goingBack &&
        !personMayGo(runUrl, current.url()) &&
        current.url() !== "about:blank"
      ) {
        notices.push("other_site");
        await current.close().catch(() => undefined);
        return undefined;
      }
      notices.push(goingBack ? "popup_closed" : "popup_opened");
      return undefined;
    });
  };
  const onNewPage = (opened: Page) => {
    // The tab bookkeeping moves the work first; the stream follows it.
    setTimeout(follow, 0);
    opened.once("close", () => {
      setTimeout(follow, 0);
    });
  };

  /** Every frame's isolated world, made once per frame and again after it navigates. */
  const everyWorld = async (): Promise<World[]> => {
    const session = cdp;
    if (!session) return [];
    // Only a frame in a process of its own has a session of its own. The rest are in the tree.
    const fresh = page
      .frames()
      .filter((frame) => frame !== page.mainFrame() && !oopif.has(frame));
    const opened = await Promise.all(
      fresh.map(async (frame) => ({
        frame,
        own: await context.newCDPSession(frame).catch(() => undefined),
      }))
    );
    for (const { frame, own } of opened) {
      if (!own) continue;
      oopif.set(frame, own);
      own.on("Page.frameNavigated", () => {
        worlds = new Map(
          [...worlds].filter(([, world]) => world.session !== own)
        );
      });
    }
    const sessions: CDPSession[] = [session];
    for (const [frame, own] of oopif) {
      if (frame.isDetached()) {
        oopif.delete(frame);
        void own.detach().catch(() => undefined);
      } else {
        sessions.push(own);
      }
    }
    const trees = await Promise.all(
      sessions.map(async (each) => ({
        each,
        tree: await each.send("Page.getFrameTree").catch(() => undefined),
      }))
    );
    const wanted = trees.flatMap(({ each, tree }) =>
      tree ? frameIds(tree.frameTree).map((frameId) => ({ each, frameId })) : []
    );
    const found = await Promise.all(
      wanted.map(async ({ each, frameId }) => {
        const known = worlds.get(frameId);
        if (known) return known;
        const made = await each
          .send("Page.createIsolatedWorld", { frameId, worldName })
          .catch(() => undefined);
        if (!made) return undefined;
        const world: World = {
          session: each,
          frameId,
          contextId: made.executionContextId,
        };
        worlds.set(frameId, world);
        return world;
      })
    );
    return found.filter((world) => world !== undefined);
  };

  const run = async <T>(
    world: World,
    expression: string,
    schema: z.ZodType<T>
  ): Promise<T | undefined> => {
    const answer = await world.session
      .send("Runtime.evaluate", {
        expression,
        contextId: world.contextId,
        returnByValue: true,
      })
      .catch(() => undefined);
    if (!answer || answer.exceptionDetails) {
      worlds.delete(world.frameId);
      return undefined;
    }
    const parsed = schema.safeParse(answer.result.value);
    return parsed.success ? parsed.data : undefined;
  };

  /** Where a frame's box sits on the top frame, for a frame whose program could not tell. */
  const ownerOffset = async (world: World) => {
    const session = cdp;
    if (!session) return { x: 0, y: 0 };
    const owner = await session
      .send("DOM.getFrameOwner", { frameId: world.frameId })
      .catch(() => undefined);
    if (!owner) return { x: 0, y: 0 };
    const box = await session
      .send("DOM.getBoxModel", { backendNodeId: owner.backendNodeId })
      .catch(() => undefined);
    const quad = box?.model.content;
    return quad ? { x: quad[0] ?? 0, y: quad[1] ?? 0 } : { x: 0, y: 0 };
  };

  const program = focusProgram({ paymentHosts: [...paymentFrameHosts] });
  const pollFocus = async () => {
    const readings = await Promise.all(
      (await everyWorld()).map(async (world) => ({
        world,
        reading: await run(world, program, focusReadingSchema),
      }))
    );
    const hit = readings.find(
      ({ reading }) => reading !== undefined && reading !== null
    );
    let next: FocusState | null = null;
    if (hit?.reading) {
      const { world, reading } = hit;
      const offset =
        reading.offsetKnown || world.frameId === mainFrameId
          ? { x: 0, y: 0 }
          : await ownerOffset(world);
      next = {
        kind: reading.kind,
        inputMode: reading.inputMode,
        autocomplete: reading.autocomplete,
        enterKeyHint: reading.enterKeyHint,
        rect: {
          ...reading.rect,
          x: reading.rect.x + offset.x,
          y: reading.rect.y + offset.y,
        },
        seq: focusSeq,
      };
    }
    if (next?.kind === "card" && !cardLocked) {
      cardLocked = true;
      notices.push("card_field");
    }
    if (JSON.stringify(next) !== JSON.stringify(lastFocus)) {
      lastFocus = next;
      focus.push(next);
    }
  };

  const pollSignals = async () => {
    const top = (await everyWorld()).find(
      (world) => world.frameId === mainFrameId
    );
    if (!top) return;
    const reading = await run(
      top,
      isolatedProgram(readLiveSignals),
      signalsSchema
    );
    if (!reading) return;
    const key = JSON.stringify(reading);
    if (key === lastSignals) return;
    lastSignals = key;
    signals.push(reading);
  };

  let polling = false;
  const poll = async () => {
    if (polling || closed) return;
    polling = true;
    try {
      await pollFocus();
    } finally {
      polling = false;
    }
  };
  const focusTimer = setInterval(() => {
    void poll();
  }, focusEveryMs);
  const signalsTimer = setInterval(() => {
    void pollSignals();
  }, signalsEveryMs);

  /** Each input is held to the limits, refused on a card field, and given no reply but done. */
  const send = async (work: (session: CDPSession) => Promise<void>) => {
    if (closed) throw new LiveInputRefusedError("the view is closed");
    if (cardLocked) {
      throw new LiveInputRefusedError("card details go on your own device");
    }
    pacer.begin();
    try {
      await switching;
      const session = cdp;
      if (!session) throw new LiveInputRefusedError("the page is changing");
      await work(session);
    } finally {
      pacer.done();
    }
  };

  const targetAt = async (point: {
    readonly x: number;
    readonly y: number;
  }): Promise<TargetReading | null> => {
    try {
      const found: TargetReading | null = await page.evaluate(
        inPage(readTarget, { pointer: point, maxText: 600 })
      );
      return found;
    } catch {
      return null;
    }
  };

  const recordPress = (found: TargetReading | null, label?: string) => {
    if (!found) return;
    const name = label ?? found.name;
    if (pressCommits({ role: found.role, name })) {
      lastCommit = { label: name.slice(0, 120), origin: found.origin };
    }
  };

  await attach(page);
  context.on("page", onNewPage);
  void pollSignals();

  const stream: LocalLiveStream = {
    frames: () => frames,
    focus: () => focus,
    signals: () => signals,
    notices: () => notices,
    firstFrameAt: () => firstFrameAt,

    tap: (x, y) =>
      send(async (session) => {
        const point = pointInside(x, y, viewport);
        if (!point) throw new LiveInputRefusedError("outside the screen");
        // What is under their finger, by its label, so a press that commits is known (plan 3.10).
        const found = await targetAt(point);
        recordPress(found);
        focusSeq += 1;
        await mouse(session, "mouseMoved", point.x, point.y);
        await mouse(session, "mousePressed", point.x, point.y);
        await mouse(session, "mouseReleased", point.x, point.y);
        void poll();
      }),

    touch: (phase, points) =>
      send(async (session) => {
        if (points.length > liveInputLimits.maxTouchPoints) {
          throw new LiveInputRefusedError("too many fingers");
        }
        const inside = points.map((point) =>
          pointInside(point.x, point.y, viewport)
        );
        if (inside.some((point) => point === null)) {
          throw new LiveInputRefusedError("outside the screen");
        }
        if (phase === "start") focusSeq += 1;
        await session.send("Input.dispatchTouchEvent", {
          type:
            phase === "start"
              ? "touchStart"
              : phase === "move"
                ? "touchMove"
                : phase === "end"
                  ? "touchEnd"
                  : "touchCancel",
          touchPoints:
            phase === "end" || phase === "cancel"
              ? []
              : inside.flatMap((point) =>
                  point ? [{ x: point.x, y: point.y }] : []
                ),
        });
      }),

    insertText: (text) =>
      send(async (session) => {
        if (text.length === 0) return;
        if (text.length > liveInputLimits.maxTextChars) {
          throw new LiveInputRefusedError("too much text at once");
        }
        // The field is theirs from the first character, so no later read can show it.
        // Whichever frame has focus now, which a poll may not have seen yet after a tap.
        const marking = isolatedProgram(markPersonField);
        const everywhere = await everyWorld();
        const marks = await Promise.all(
          everywhere.map((world) => run(world, marking, z.boolean()))
        );
        if (!marks.includes(true)) {
          throw new LiveInputRefusedError("nothing takes text there");
        }
        trail.typed(focusSeq, text);
        await session.send("Input.insertText", { text });
      }),

    key: (key) =>
      send(async (session) => {
        if (!liveKeys.includes(key))
          throw new LiveInputRefusedError("that key");
        if (key === "Backspace") trail.erased(focusSeq);
        if (key === "Enter" && lastFocus) {
          // Enter in a form presses its button: read which, by label, before it goes.
          const { rect } = lastFocus;
          const found = await targetAt({
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
          });
          if (found?.submits) recordPress(found, found.submits);
        }
        const code = keyCodes[key];
        // Enter and Tab carry the character a field takes from them. Backspace carries none.
        const text = key === "Enter" ? "\r" : key === "Tab" ? "\t" : undefined;
        await session.send("Input.dispatchKeyEvent", {
          type: text === undefined ? "rawKeyDown" : "keyDown",
          key,
          code: key,
          windowsVirtualKeyCode: code,
          nativeVirtualKeyCode: code,
          text,
        });
        await session.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code: key,
          windowsVirtualKeyCode: code,
          nativeVirtualKeyCode: code,
        });
        void poll();
      }),

    scroll: (dy) =>
      send(async (session) => {
        if (!Number.isFinite(dy) || Math.abs(dy) > liveInputLimits.maxScroll) {
          throw new LiveInputRefusedError("too far");
        }
        await session.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: Math.round(viewport.width / 2),
          y: Math.round(viewport.height / 2),
          deltaX: 0,
          deltaY: dy,
        });
      }),

    blur: (blurred) =>
      send(async () => {
        if (blurred !== focusSeq) return;
        await page
          .evaluate(() => {
            const active = document.activeElement;
            if (active instanceof HTMLElement) active.blur();
          })
          .catch(() => undefined);
        void poll();
      }),

    ack: (_seq, rttMs) => {
      if (!Number.isFinite(rttMs) || rttMs < 0) return;
      rtt = rtt === 0 ? rttMs : rtt * 0.7 + rttMs * 0.3;
      const next = qualityFor(rtt);
      if (next.quality === tier.quality && next.maxDpr === tier.maxDpr) return;
      tier = next;
      const session = cdp;
      if (!session) return;
      void session
        .send("Page.stopScreencast")
        .then(async () => {
          await session.send("Page.startScreencast", screencastParams());
          return undefined;
        })
        .catch(() => undefined);
    },

    back: () =>
      send(async () => {
        await page.goBack({ timeout: 15_000 }).catch(() => undefined);
      }),

    // What they picked on their phone goes into the field whose chooser opened, as a File the page
    // builds from the bytes, never a file on our disk, and the field is marked theirs (FN4).
    chooseFile: (file) =>
      send(async () => {
        const open = chooser;
        if (!open || open.session !== cdp) {
          throw new LiveInputRefusedError("no file chooser is open");
        }
        if (file.bytes.byteLength > liveFileLimits.maxBytes) {
          throw new LiveInputRefusedError("that file is too big");
        }
        chooser = undefined;
        const { object } = await open.session.send("DOM.resolveNode", {
          backendNodeId: open.backendNodeId,
        });
        if (object.objectId === undefined) {
          throw new LiveInputRefusedError("the field has gone");
        }
        try {
          await open.session.send("Runtime.callFunctionOn", {
            objectId: object.objectId,
            functionDeclaration: putFileDeclaration,
            arguments: [
              { value: file.name.slice(0, 200) },
              { value: file.mediaType.slice(0, 200) },
              { value: Buffer.from(file.bytes).toString("base64") },
            ],
            awaitPromise: false,
            returnByValue: true,
          });
        } finally {
          await open.session
            .send("Runtime.releaseObject", { objectId: object.objectId })
            .catch(() => undefined);
        }
        // The file's name is theirs too, so no reading the agent takes later shows it.
        trail.typed(focusSeq, file.name);
      }),

    pressedCommit: () => lastCommit,
    personFilled: () => trail.filled,

    async close() {
      if (closed) return;
      closed = true;
      clearInterval(focusTimer);
      clearInterval(signalsTimer);
      if (settleTimer) clearTimeout(settleTimer);
      context.off("page", onNewPage);
      await switching.catch(() => undefined);
      const session = cdp;
      cdp = undefined;
      await Promise.all(
        [...oopif.values()].map((own) => own.detach().catch(() => undefined))
      );
      oopif = new Map();
      await detach(session);
      if (!page.isClosed()) {
        await page
          .setViewportSize(input.restoreViewport)
          .catch(() => undefined);
      }
      frames.close();
      focus.close();
      signals.close();
      notices.close();
    },
  };
  return stream;
}
