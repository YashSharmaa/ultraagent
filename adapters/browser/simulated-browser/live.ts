/**
 * A fake live stream, for the dev market and for building the handoff against with no browser.
 * It draws a fixed picture, starts on a CAPTCHA, and clears it at the first tap, so a test can walk
 * a whole handoff: open, a frame, a tap, the check gone, typing, and hand-back. It holds no page and
 * keeps nothing it was sent beyond a count of the fields typed into.
 */
import {
  LatestValue,
  LiveInputPacer,
  QueuedValues,
  LiveInputRefusedError,
  liveInputLimits,
  liveKeys,
  pointInside,
} from "@core/ports/browser-live";
import type {
  FocusState,
  LiveFrame,
  LiveNotice,
  LiveSignals,
  LiveStream,
  LiveViewRequest,
} from "@core/ports/browser-live";

export function createSimulatedLiveStream(
  request: LiveViewRequest,
  now: () => number
): LiveStream {
  const viewport = { width: request.width, height: request.height };
  // The smallest JPEG there is: start and end of image, with nothing between.
  const blankJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const frames = new LatestValue<LiveFrame>();
  const focus = new LatestValue<FocusState | null>();
  const signals = new LatestValue<LiveSignals>();
  const notices = new QueuedValues<LiveNotice>();
  const pacer = new LiveInputPacer(now);
  let seq = 0;
  let focusSeq = 0;
  const typedInto = new Set<number>();
  let closed = false;
  const draw = () => {
    seq += 1;
    frames.push({
      seq,
      width: Math.round(request.width * Math.min(request.dpr, 2)),
      height: Math.round(request.height * Math.min(request.dpr, 2)),
      jpeg: blankJpeg,
    });
  };
  const input = async (work: () => void) => {
    if (closed) throw new LiveInputRefusedError("the view is closed");
    pacer.begin();
    try {
      work();
      draw();
      await Promise.resolve();
    } finally {
      pacer.done();
    }
  };
  draw();
  focus.push(null);
  signals.push({ captcha: true, login: false, code: false });
  return {
    frames: () => frames,
    focus: () => focus,
    signals: () => signals,
    notices: () => notices,
    tap: (x, y) =>
      input(() => {
        if (!pointInside(x, y, viewport)) {
          throw new LiveInputRefusedError("outside the screen");
        }
        focusSeq += 1;
        signals.push({ captcha: false, login: false, code: false });
        focus.push({
          kind: "text",
          inputMode: "",
          autocomplete: "",
          enterKeyHint: "",
          rect: { x: 16, y: 100, width: viewport.width - 32, height: 44 },
          seq: focusSeq,
        });
      }),
    touch: (_phase, points) =>
      input(() => {
        if (
          points.length > liveInputLimits.maxTouchPoints ||
          points.some((point) => !pointInside(point.x, point.y, viewport))
        ) {
          throw new LiveInputRefusedError("outside the screen");
        }
      }),
    insertText: (text) =>
      input(() => {
        if (text.length > liveInputLimits.maxTextChars) {
          throw new LiveInputRefusedError("too much text at once");
        }
        if (focusSeq > 0) typedInto.add(focusSeq);
      }),
    key: (key) =>
      input(() => {
        if (!liveKeys.includes(key)) {
          throw new LiveInputRefusedError("that key");
        }
      }),
    scroll: (dy) =>
      input(() => {
        if (!Number.isFinite(dy) || Math.abs(dy) > liveInputLimits.maxScroll) {
          throw new LiveInputRefusedError("too far");
        }
      }),
    blur: (blurred) =>
      input(() => {
        if (blurred === focusSeq) focus.push(null);
      }),
    ack: () => undefined,
    back: () => input(() => undefined),
    pressedCommit: () => null,
    personFilled: () => typedInto.size,
    close: () => {
      closed = true;
      frames.close();
      focus.close();
      signals.close();
      notices.close();
      return Promise.resolve();
    },
  };
}
