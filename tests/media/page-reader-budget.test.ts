/**
 * The page reader's budgets on one message (F98, decision CWS6): each read has `readBudgetMs` of
 * its own, so a scanned statement's pages are each read in full rather than the second cut by the
 * first's time; a read that runs past it marks the host stuck, and every later read on that
 * message fails at once, so a stuck host still costs one budget, not one a page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { localOcrConfig } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type { OcrCall, OcrPort } from "@core/ports/ocr";
import { pictureReaderFor } from "@agent/lib/media/scans";

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        const internal = { ...plane.markets.in, status: "internal" };
        return {
          plane: { ...plane, markets: { ...plane.markets, in: internal } },
        };
      },
    },
  },
}));

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const image = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff]),
  mimeType: "image/jpeg",
} as const;

/**
 * A host that answers each read after `ms`, or never where `ms` is undefined, until the read or
 * the reader it was made for is called off, as the gated reader joins the two.
 */
function host(timings: (number | undefined)[]) {
  const calls: number[] = [];
  const reader = (made: Ctl): Promise<OcrPort> =>
    Promise.resolve({
      model: "stand-in",
      read(_image, _mode, call?: OcrCall) {
        const ms = timings[calls.length];
        calls.push(Date.now());
        const signal = call?.signal
          ? AbortSignal.any([made.signal, call.signal])
          : made.signal;
        return new Promise((resolve, reject) => {
          const done =
            ms === undefined
              ? undefined
              : setTimeout(() => {
                  resolve({ text: "read", ms, model: "stand-in" });
                }, ms);
          signal.addEventListener("abort", () => {
            if (done) clearTimeout(done);
            reject(new Error("aborted"));
          });
        });
      },
    });
  return { stack: { ocr: { reader } }, calls };
}

/** `AbortSignal.timeout` on the fake clock, which it does not follow by itself. */
function fakeClock() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort(new DOMException("timed out", "TimeoutError"));
    }, ms);
    return controller.signal;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the page reader's budgets on one message (CWS6)", () => {
  it("gives every read its own budget, so two slow pages both read", async () => {
    fakeClock();
    const slow = localOcrConfig.readBudgetMs - 5_000;
    const { stack } = host([slow, slow]);
    const reader = await pictureReaderFor(stack, ctl);
    expect(reader).toBeDefined();
    const first = reader?.ocr.read(image, "text");
    await vi.advanceTimersByTimeAsync(slow);
    await expect(first).resolves.toMatchObject({ text: "read" });
    const second = reader?.ocr.read(image, "text");
    await vi.advanceTimersByTimeAsync(slow);
    // Together past one budget, each within its own.
    await expect(second).resolves.toMatchObject({ text: "read" });
    expect(localOcrConfig.messageBudgetMs).toBeGreaterThanOrEqual(
      localOcrConfig.scannedPdfPages * 27_000
    );
  });

  it("takes a read past its budget as a stuck host: every later read fails at once", async () => {
    fakeClock();
    const { stack, calls } = host([undefined, 10, 10]);
    const reader = await pictureReaderFor(stack, ctl);
    const first = reader?.ocr.read(image, "text");
    // Caught now, so the fake clock can run past the budget before it is read.
    const failed = first?.then(
      () => undefined,
      (cause: unknown) => cause
    );
    await vi.advanceTimersByTimeAsync(localOcrConfig.readBudgetMs + 1);
    expect(await failed).toBeInstanceOf(Error);
    await expect(reader?.ocr.read(image, "table")).rejects.toThrow(
      "The page reader ran past its budget on this message."
    );
    // The host was asked once: the later read never reached it.
    expect(calls).toHaveLength(1);
  });
});
